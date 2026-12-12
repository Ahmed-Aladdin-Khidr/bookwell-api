import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
const who = (uid = "one") => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
  name: "Synthetic member",
});
function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
  ]);
  t.after(db.close);
  return { ...db, accounts: d1Accounts(db.database) };
}
test("sessions register verified UIDs idempotently without merging matching emails", async (t) => {
  const { accounts, sqlite } = fixture(t);
  const first = await accounts.createSession(who());
  const replay = await accounts.createSession(who());
  assert.equal(first.user.id, replay.user.id);
  const second = await accounts.createSession({
    ...who("two"),
    email: who().email,
  });
  assert.notEqual(second.user.id, first.user.id);
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) AS count FROM accounts").get().count,
    2,
  );
  assert.equal("firebase_uid" in first.user, false);
});
test("profile persists Arabic and does not change other users or accept privileged fields", async (t) => {
  const { accounts } = fixture(t);
  await accounts.createSession(who());
  await accounts.createSession(who("two"));
  const profile = {
    name: " مستخدم تجريبي ",
    phone: " +20 100 000 0000 ",
    language: "ar",
  };
  const updated = await accounts.updateProfile(who(), profile);
  assert.equal(updated.name, "مستخدم تجريبي");
  assert.equal((await accounts.getAccount(who())).user.language, "ar");
  assert.equal(
    (await accounts.getAccount(who("two"))).user.name,
    "Synthetic member",
  );
  for (const extra of [
    { role: "owner" },
    { uid: "two" },
    { email: "other@example.invalid" },
    { name: "   " },
  ])
    await assert.rejects(
      () => accounts.updateProfile(who(), { ...profile, ...extra }),
      (error) => error.code === "invalid_profile",
    );
});
test("repeat sign-in preserves edited profile and syncs only verified Firebase email", async (t) => {
  const { accounts } = fixture(t);
  await accounts.createSession(who());
  await accounts.updateProfile(who(), {
    name: "Edited name",
    phone: "1234",
    language: "ar",
  });
  const result = await accounts.createSession({
    ...who(),
    email: "updated@example.invalid",
    name: "Old provider name",
  });
  assert.equal(result.user.name, "Edited name");
  assert.equal(result.user.phone, "1234");
  assert.equal(result.user.email, "updated@example.invalid");
});
test("deleted identity marker blocks stale-token registration and profile access", async (t) => {
  const { accounts, sqlite } = fixture(t);
  await accounts.createSession(who());
  sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash) VALUES (?)")
    .run(await identityHash("one"));
  for (const operation of [
    () => accounts.createSession(who()),
    () => accounts.getAccount(who()),
    () =>
      accounts.updateProfile(who(), {
        name: "Changed",
        phone: "",
        language: "en",
      }),
  ])
    await assert.rejects(
      operation,
      (error) => error.code === "identity_revoked",
    );
});
test("real route validation isolates identities and rejects oversized profile input", async (t) => {
  const { accounts } = fixture(t);
  const handle = createApp({
    accounts,
    verifyIdentity: async (token) => who(token),
  });
  const send = (path, method, body, token = "one") =>
    handle(
      new Request("https://api.example.invalid/v1/" + path, {
        method,
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
  assert.equal((await send("session", "POST")).status, 200);
  const changed = await send("me", "PATCH", {
    name: "مستخدم",
    phone: "",
    language: "ar",
  });
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).language, "ar");
  assert.equal(changed.headers.get("cache-control"), "no-store");
  assert.equal((await send("me", "GET", undefined, "two")).status, 404);
  assert.equal(
    (
      await send("me", "PATCH", {
        name: "x".repeat(9000),
        phone: "",
        language: "en",
      })
    ).status,
    413,
  );
});
