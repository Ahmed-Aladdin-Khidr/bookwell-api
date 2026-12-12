import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
const identity = (uid = "one") => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
});
const input = {
  name: "عيادة تجريبية",
  timezone: "Africa/Cairo",
  requestId: "synthetic-request-0001",
};
async function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
  ]);
  t.after(db.close);
  const accounts = d1Accounts(db.database);
  await accounts.createSession(identity());
  await accounts.createSession(identity("two"));
  return { ...db, accounts };
}
test("clinic and owner are created atomically, private by default, with server-owned practitioner role", async (t) => {
  const { accounts, sqlite } = await fixture(t);
  const clinic = await accounts.createClinic(identity(), input);
  assert.equal(clinic.role, "practitioner");
  assert.equal(clinic.isOwner, true);
  assert.equal(clinic.name, input.name);
  assert.equal(
    sqlite.prepare("SELECT directory_visible FROM clinics").get()
      .directory_visible,
    0,
  );
  assert.deepEqual((await accounts.getAccount(identity())).clinics, [clinic]);
  assert.deepEqual((await accounts.getAccount(identity("two"))).clinics, []);
});
test("concurrent retries produce one clinic and membership; changed payload conflicts without overwriting", async (t) => {
  const { accounts, sqlite } = await fixture(t);
  const [first, second] = await Promise.all([
    accounts.createClinic(identity(), input),
    accounts.createClinic(identity(), input),
  ]);
  assert.equal(first.clinicId, second.clinicId);
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM clinics").get().n, 1);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM clinic_memberships").get().n,
    1,
  );
  await assert.rejects(
    () =>
      accounts.createClinic(identity(), { ...input, name: "Different clinic" }),
    (error) => error.code === "idempotency_conflict",
  );
  assert.equal(
    (await accounts.getAccount(identity())).clinics[0].name,
    input.name,
  );
  const other = await accounts.createClinic(identity("two"), input);
  assert.notEqual(other.clinicId, first.clinicId);
});
test("invalid timezone, whitespace name and client-selected roles/owner IDs cannot create workspaces", async (t) => {
  const { accounts, sqlite } = await fixture(t);
  for (const extra of [
    { timezone: "not/a-zone" },
    { timezone: "x".repeat(100) },
    { name: "  " },
    { role: "receptionist" },
    { creator_id: 2 },
    { isOwner: true },
  ])
    await assert.rejects(
      () => accounts.createClinic(identity(), { ...input, ...extra }),
      (error) => ["invalid_timezone", "invalid_clinic"].includes(error.code),
    );
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM clinics").get().n, 0);
});
test("membership failure rolls back the clinic instead of leaving an orphaned workspace", async (t) => {
  const { accounts, sqlite } = await fixture(t);
  sqlite.exec(
    "CREATE TRIGGER reject_membership BEFORE INSERT ON clinic_memberships BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;",
  );
  await assert.rejects(() => accounts.createClinic(identity(), input));
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM clinics").get().n, 0);
});
test("revoked identities cannot create clinics or list memberships", async (t) => {
  const { accounts, sqlite } = await fixture(t);
  sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash) VALUES (?)")
    .run(await identityHash("one"));
  for (const action of [
    () => accounts.createClinic(identity(), input),
    () => accounts.getAccount(identity()),
  ])
    await assert.rejects(action, (error) => error.code === "identity_revoked");
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM clinics").get().n, 0);
});
test("authenticated clinic route uses the verified UID, ignores privilege headers, and rejects unknown body fields", async (t) => {
  const { accounts } = await fixture(t);
  const handle = createApp({
    accounts,
    verifyIdentity: async () => identity(),
  });
  const send = (body) =>
    handle(
      new Request("https://api.example.invalid/v1/clinics", {
        method: "POST",
        headers: {
          authorization: "Bearer synthetic",
          "content-type": "application/json",
          "x-user-id": "two",
          "x-role": "admin",
        },
        body: JSON.stringify(body),
      }),
    );
  const result = await send(input);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).role, "practitioner");
  assert.equal((await send({ ...input, accountId: 2 })).status, 400);
  assert.equal((await accounts.getAccount(identity("two"))).clinics.length, 0);
});
