import test from "node:test";
import assert from "node:assert/strict";
import {
  safePushEndpoint,
  checkedWebSubscription,
  checkedAndroidToken,
  genericPushPayload,
} from "../src/features/push/policy.mjs";
import {
  sealPushDelivery,
  openPushDelivery,
} from "../src/features/push/encryption.mjs";
const context = {
    accountId: 7,
    installationId: "11111111-1111-4111-8111-111111111111",
    transport: "webpush",
    version: 1,
  },
  secret = "a".repeat(64);
async function subscription() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  return {
    endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-token",
    keys: {
      p256dh: Buffer.from(
        await crypto.subtle.exportKey("raw", pair.publicKey),
      ).toString("base64url"),
      auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString(
        "base64url",
      ),
    },
  };
}
test("only known HTTPS push providers/paths are allowed and credentials cannot redirect requests", () => {
  for (const url of [
    "https://fcm.googleapis.com/fcm/send/token",
    "https://updates.push.services.mozilla.com/wpush/v2/token",
    "https://web.push.apple.com/token",
  ])
    assert.equal(safePushEndpoint(url), url);
  for (const url of [
    "http://fcm.googleapis.com/fcm/send/token",
    "https://127.0.0.1/x",
    "https://fcm.googleapis.com.evil.invalid/fcm/send/token",
    "https://user:pass@fcm.googleapis.com/fcm/send/token",
    "https://fcm.googleapis.com:8443/fcm/send/token",
    "https://fcm.googleapis.com/fcm/send/token?url=x",
    "https://fcm.googleapis.com/fcm/send/token#x",
    "https://fcm.googleapis.com/fcm/send/../private",
  ])
    assert.throws(() => safePushEndpoint(url), {
      code: "invalid_push_subscription",
    });
});
test("subscription keys must decode canonically and contain a real P256 public point", async () => {
  const value = await subscription();
  assert.deepEqual(await checkedWebSubscription(value), value);
  for (const invalid of [
    { ...value, keys: { ...value.keys, auth: "short" } },
    { ...value, keys: { ...value.keys, p256dh: "B" + "a".repeat(86) } },
    { ...value, privateKey: "unexpected" },
  ])
    await assert.rejects(checkedWebSubscription(invalid), {
      code: "invalid_push_subscription",
    });
  assert.throws(() => checkedAndroidToken("short"));
});
test("stored delivery material is randomized and bound to account, installation, transport and version", async () => {
  const value = await subscription(),
    first = await sealPushDelivery(secret, context, value),
    second = await sealPushDelivery(secret, context, value);
  assert.notEqual(first, second);
  assert.ok(!first.includes("synthetic-token"));
  assert.deepEqual(await openPushDelivery(secret, context, first), value);
  for (const modified of [
    { ...context, accountId: 8 },
    { ...context, version: 2 },
    { ...context, transport: "fcm" },
    { ...context, installationId: "22222222-2222-4222-8222-222222222222" },
  ])
    await assert.rejects(
      openPushDelivery(secret, modified, first),
      /push_delivery_security_failed/,
    );
  await assert.rejects(
    openPushDelivery("b".repeat(64), context, first),
    /push_delivery_security_failed/,
  );
});
test("tampering and oversized encrypted records fail without returning values", async () => {
  const sealed = JSON.parse(
    await sealPushDelivery(secret, context, {
      token: "synthetic-private-capability",
    }),
  );
  sealed.ciphertext =
    (sealed.ciphertext[0] === "a" ? "b" : "a") + sealed.ciphertext.slice(1);
  await assert.rejects(
    openPushDelivery(secret, context, JSON.stringify(sealed)),
    /push_delivery_security_failed/,
  );
  await assert.rejects(
    openPushDelivery(secret, context, "a".repeat(20001)),
    /push_delivery_security_failed/,
  );
  await assert.rejects(
    sealPushDelivery(secret, context, { token: "a".repeat(13000) }),
    /push_delivery_security_failed/,
  );
});
test("lock-screen payloads are fixed EN/AR categories with no record or contact identifiers", () => {
  for (const language of ["en", "ar"]) {
    const value = genericPushPayload(language);
    assert.deepEqual(Object.keys(value).sort(), [
      "body",
      "tag",
      "title",
      "url",
    ]);
    assert.equal(value.url, "https://app.bookwell.aladdinpop.com/app/");
    assert.equal(value.title, "Bookwell");
    assert.ok(!JSON.stringify(value).includes("clinicId"));
  }
  assert.throws(() => genericPushPayload("private-id"));
});
