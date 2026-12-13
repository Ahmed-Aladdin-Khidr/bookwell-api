import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { d1PushInstallations } from "../src/features/push/d1-installations.mjs";
const who = (uid) => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
});
const device = "12345678-1234-4234-8234-123456789abc";
const request = "11111111-1111-4111-8111-111111111111";
async function fixture(t) {
  const files = fs
    .readdirSync("migrations")
    .filter((x) => /^\d{4}_.*\.sql$/.test(x))
    .sort();
  const db = sqliteD1(files.map((x) => "migrations/" + x));
  t.after(db.close);
  const accounts = d1Accounts(db.database);
  for (const uid of ["owner", "other"]) await accounts.createSession(who(uid));
  const assertActive = async (identity) => {
    const h = await identityHash(identity.uid);
    if (
      db.sqlite
        .prepare("SELECT 1 FROM deleted_identities WHERE identity_hash=?")
        .get(h)
    )
      throw Object.assign(Error(), { code: "identity_revoked" });
    return h;
  };
  const readUser = async (identity) => {
    await assertActive(identity);
    return db.sqlite
      .prepare("SELECT id FROM accounts WHERE firebase_uid=?")
      .get(identity.uid);
  };
  const push = d1PushInstallations(db.database, {
    readUser,
    assertActive,
    secret: "a".repeat(64),
    sender: {
      webAvailable: true,
      androidAvailable: true,
      vapidPublicKey: "synthetic",
    },
    now: () => 1800000000000,
  });
  const input = (extra = {}) => ({
    installationId: device,
    requestId: request,
    expectedVersion: 0,
    confirmPermission: true,
    language: "en",
    token: "synthetic-private-device-token-" + "a".repeat(32),
    ...extra,
  });
  return { ...db, push, input };
}
test("registration encrypts capabilities and exposes only the account-scoped public status", async (t) => {
  const f = await fixture(t),
    body = f.input();
  const saved = await f.push.registerMyAndroidPush(who("owner"), body);
  assert.equal(saved.enabled, true);
  assert.equal(saved.version, 1);
  assert.equal(JSON.stringify(saved).includes(body.token), false);
  const stored = f.sqlite.prepare("SELECT * FROM push_installations").get();
  assert.equal(JSON.stringify(stored).includes(body.token), false);
  assert.ok(stored.sealed_credentials);
  assert.equal(
    (await f.push.getMyPushInstallation(who("other"), device)).version,
    0,
  );
  await assert.rejects(
    f.push.registerMyAndroidPush(who("other"), body),
    (e) => e.code === "push_installation_changed",
  );
});
test("request replay is idempotent; changed commands and stale mutations cannot overwrite a device", async (t) => {
  const f = await fixture(t),
    body = f.input();
  const first = await f.push.registerMyAndroidPush(who("owner"), body);
  assert.deepEqual(
    await f.push.registerMyAndroidPush(who("owner"), body),
    first,
  );
  await assert.rejects(
    f.push.registerMyAndroidPush(who("owner"), { ...body, language: "ar" }),
    (e) => e.code === "push_installation_changed",
  );
  await assert.rejects(
    f.push.disableMyPushInstallation(who("owner"), device, {
      requestId: crypto.randomUUID(),
      expectedVersion: 0,
      confirmDisable: true,
    }),
    (e) => e.code === "push_installation_changed",
  );
  const disabled = await f.push.disableMyPushInstallation(
    who("owner"),
    device,
    {
      requestId: crypto.randomUUID(),
      expectedVersion: 1,
      confirmDisable: true,
    },
  );
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.version, 2);
  const stored = f.sqlite.prepare("SELECT * FROM push_installations").get();
  assert.equal(stored.sealed_credentials, null);
  assert.equal(stored.endpoint_hash, null);
});
test("logout tombstone wins against delayed first registration and revoked identities erase delivery secrets", async (t) => {
  const f = await fixture(t);
  await f.push.disableMyPushInstallation(who("owner"), device, {
    requestId: crypto.randomUUID(),
    expectedVersion: 0,
    confirmDisable: true,
  });
  await assert.rejects(
    f.push.registerMyAndroidPush(who("owner"), f.input()),
    (e) => e.code === "push_installation_changed",
  );
  await f.push.registerMyAndroidPush(
    who("owner"),
    f.input({ requestId: crypto.randomUUID(), expectedVersion: 1 }),
  );
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
    .run(await identityHash("owner"));
  const stored = f.sqlite.prepare("SELECT * FROM push_installations").get();
  assert.equal(stored.enabled, 0);
  assert.equal(stored.sealed_credentials, null);
  await assert.rejects(
    f.push.getMyPushInstallation(who("owner"), device),
    (e) => e.code === "identity_revoked",
  );
});
test("a delivery endpoint cannot be bound to two accounts, and opt-out releases its capability", async (t) => {
  const f = await fixture(t),
    body = f.input();
  await f.push.registerMyAndroidPush(who("owner"), body);
  const other = {
    ...body,
    installationId: crypto.randomUUID(),
    requestId: crypto.randomUUID(),
  };
  await assert.rejects(
    f.push.registerMyAndroidPush(who("other"), other),
    (e) => e.code === "push_installation_changed",
  );
  await f.push.disableMyPushInstallation(who("owner"), device, {
    requestId: crypto.randomUUID(),
    expectedVersion: 1,
    confirmDisable: true,
  });
  assert.equal(
    (await f.push.registerMyAndroidPush(who("other"), other)).enabled,
    true,
  );
});
