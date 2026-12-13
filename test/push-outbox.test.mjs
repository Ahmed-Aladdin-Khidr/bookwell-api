import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture, who } from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
import { d1PushInstallations } from "../src/features/push/d1-installations.mjs";
import { dispatchPush } from "../src/features/push/d1-delivery.mjs";
import { PushDeliveryError } from "../src/features/push/sender.mjs";
const secret = "a".repeat(64),
  device = "12345678-1234-4234-8234-123456789abc";
async function setup(t, uid = "patient") {
  const f = await fixture(t);
  f.sqlite.exec(
    fs.readFileSync("migrations/0018_push_installations.sql", "utf8"),
  );
  const calls = [],
    sender = {
      webAvailable: false,
      androidAvailable: true,
      vapidPublicKey: null,
      android: async (...args) => {
        calls.push(args);
        return { accepted: true };
      },
    };
  const assertActive = async (identity) => {
    const hash = await identityHash(identity.uid);
    if (
      f.sqlite
        .prepare("SELECT 1 FROM deleted_identities WHERE identity_hash=?")
        .get(hash)
    )
      throw Object.assign(Error(), { code: "identity_revoked" });
    return hash;
  };
  const push = d1PushInstallations(f.database, {
    readUser: async (identity) => f.users[identity.uid],
    assertActive,
    secret,
    sender,
    now: f.now,
  });
  await push.registerMyAndroidPush(who(uid), {
    installationId: device,
    requestId: crypto.randomUUID(),
    expectedVersion: 0,
    confirmPermission: true,
    language: "ar",
    token: "synthetic-private-token-" + "a".repeat(40),
  });
  return {
    ...f,
    push,
    sender,
    calls,
    dispatch: () =>
      dispatchPush(f.database, { secret, sender, now: f.now, limit: 5 }),
  };
}
test("new booking creates one reference per opted-in installation; delivery does not replay old inbox history", async (t) => {
  const f = await setup(t),
    slot = await f.slot();
  await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM push_outbox").get().n,
    1,
  );
  assert.deepEqual(await f.dispatch(), { accepted: 1, discarded: 0, retry: 0 });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][1], "ar");
  assert.deepEqual(await f.dispatch(), { accepted: 0, discarded: 0, retry: 0 });
  assert.equal(
    (await f.accounts.getMyNotifications(who("patient"))).unreadCount,
    1,
  );
});
test("offboarded staff and revoked patient identities cannot receive pending notifications", async (t) => {
  const f = await setup(t, "doc"),
    slot = await f.slot();
  await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  f.sqlite
    .prepare("DELETE FROM clinic_memberships WHERE account_id=?")
    .run(f.users.doc.id);
  assert.equal((await f.dispatch()).discarded, 1);
  assert.equal(f.calls.length, 0);
});
test("self-test is idempotent and bounded; disabled installations never deliver queued tests", async (t) => {
  const f = await setup(t),
    body = { requestId: crypto.randomUUID(), confirmTest: true };
  assert.deepEqual(
    await f.push.testMyPushInstallation(who("patient"), device, body),
    { queued: true },
  );
  assert.deepEqual(
    await f.push.testMyPushInstallation(who("patient"), device, body),
    { queued: true },
  );
  await assert.rejects(
    f.push.testMyPushInstallation(who("patient"), device, {
      ...body,
      requestId: crypto.randomUUID(),
    }),
    (e) => e.code === "push_rate_limited",
  );
  await f.push.disableMyPushInstallation(who("patient"), device, {
    requestId: crypto.randomUUID(),
    expectedVersion: 1,
    confirmDisable: true,
  });
  await f.dispatch();
  assert.equal(f.calls.length, 0);
  assert.equal(
    f.sqlite.prepare("SELECT state FROM push_outbox").get().state,
    "discarded",
  );
});
test("provider rejection disables only the expired installation; transient failures retry with a bounded lease", async (t) => {
  const f = await setup(t);
  await f.push.testMyPushInstallation(who("patient"), device, {
    requestId: crypto.randomUUID(),
    confirmTest: true,
  });
  f.sender.android = async () => {
    throw new PushDeliveryError("push_rate_limited", { retryAfterSeconds: 30 });
  };
  assert.equal((await f.dispatch()).retry, 1);
  assert.equal((await f.dispatch()).retry, 0);
  f.setNow(f.now() + 31000);
  f.sender.android = async () => {
    throw new PushDeliveryError("push_invalid_subscription", {
      invalidSubscription: true,
    });
  };
  assert.equal((await f.dispatch()).discarded, 1);
  assert.equal(
    (await f.push.getMyPushInstallation(who("patient"), device)).enabled,
    false,
  );
  assert.equal(
    f.sqlite.prepare("SELECT sealed_credentials FROM push_installations").get()
      .sealed_credentials,
    null,
  );
});
