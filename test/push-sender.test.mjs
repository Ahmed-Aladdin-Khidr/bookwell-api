import test from "node:test";
import assert from "node:assert/strict";
import { generateVAPIDKeys } from "web-push";
import { generateKeyPairSync } from "node:crypto";
import { jwtVerify, importJWK } from "jose";
import { createPushSender } from "../src/features/push/sender.mjs";
function vapid() {
  return {
    ...generateVAPIDKeys(),
    subject: "mailto:notifications@example.invalid",
  };
}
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
function account() {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    clientEmail:
      "bookwell-notifications@bookwell-77703.iam.gserviceaccount.com",
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
    publicKey: pair.publicKey,
  };
}
test("web delivery uses standard encrypted payload and verified VAPID authorization without cookies or redirects", async () => {
  const keys = vapid(),
    input = await subscription();
  let call;
  const sender = createPushSender({
    vapid: keys,
    fetcher: async (url, options) => {
      call = { url, options };
      return new Response(null, { status: 201 });
    },
  });
  assert.deepEqual(await sender.web(input, "ar"), { accepted: true });
  assert.equal(call.url, input.endpoint);
  assert.equal(call.options.redirect, "error");
  assert.equal(call.options.credentials, "omit");
  assert.equal(call.options.headers["Content-Encoding"], "aes128gcm");
  assert.ok(!Buffer.from(call.options.body).toString().includes("Bookwell"));
  const token = /t=([^,]+)/.exec(call.options.headers.Authorization)[1],
    bytes = Buffer.from(keys.publicKey, "base64url");
  const publicKey = await importJWK(
    {
      kty: "EC",
      crv: "P-256",
      x: bytes.subarray(1, 33).toString("base64url"),
      y: bytes.subarray(33).toString("base64url"),
    },
    "ES256",
  );
  const verified = await jwtVerify(token, publicKey, {
    audience: "https://fcm.googleapis.com",
  });
  assert.equal(verified.payload.sub, keys.subject);
});
test("expired web subscriptions invalidate only that target and rate-limit backoff is bounded", async () => {
  const input = await subscription();
  for (const status of [404, 410]) {
    const sender = createPushSender({
      vapid: vapid(),
      fetcher: async () => new Response(null, { status }),
    });
    await assert.rejects(
      sender.web(input, "en"),
      (error) =>
        error.invalidSubscription === true &&
        error.code === "push_invalid_subscription",
    );
  }
  const sender = createPushSender({
    vapid: vapid(),
    fetcher: async () =>
      new Response(null, { status: 429, headers: { "Retry-After": "99999" } }),
  });
  await assert.rejects(
    sender.web(input, "en"),
    (error) =>
      error.code === "push_rate_limited" && error.retryAfterSeconds === 3600,
  );
});
test("FCM signs a short-lived least-scope service assertion and reuses its bearer for generic notifications", async () => {
  const service = account(),
    calls = [];
  const sender = createPushSender({
    serviceAccount: service,
    fetcher: async (url, options) => {
      calls.push({ url, options });
      return url.includes("oauth2")
        ? Response.json({
            access_token: "synthetic-provider-token",
            expires_in: 3600,
          })
        : Response.json({ name: "synthetic-message" });
    },
  });
  await sender.android("synthetic-device-token-" + "a".repeat(32), "en");
  await sender.android("synthetic-device-token-" + "b".repeat(32), "ar");
  assert.equal(calls.filter((call) => call.url.includes("oauth2")).length, 1);
  const assertion = new URLSearchParams(calls[0].options.body).get("assertion"),
    verified = await jwtVerify(assertion, service.publicKey, {
      audience: "https://oauth2.googleapis.com/token",
    });
  assert.equal(verified.payload.iss, service.clientEmail);
  assert.equal(
    verified.payload.scope,
    "https://www.googleapis.com/auth/firebase.messaging",
  );
  assert.equal(verified.payload.exp - verified.payload.iat, 3600);
  for (const call of calls.slice(1)) {
    assert.equal(
      call.url,
      "https://fcm.googleapis.com/v1/projects/bookwell-77703/messages:send",
    );
    const body = JSON.parse(call.options.body);
    assert.deepEqual(body.message.data, { screen: "notifications" });
    assert.equal(body.message.android.notification.visibility, "PRIVATE");
    assert.equal(call.options.redirect, "error");
  }
});
test("provider errors never expose token material and only explicit unregistration disables Android endpoints", async () => {
  const service = account(),
    sender = createPushSender({
      serviceAccount: service,
      fetcher: async (url) =>
        url.includes("oauth2")
          ? Response.json({
              access_token: "synthetic-provider-token",
              expires_in: 3600,
            })
          : Response.json(
              {
                error: {
                  details: [
                    {
                      "@type":
                        "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                      errorCode: "UNREGISTERED",
                    },
                  ],
                },
              },
              { status: 404 },
            ),
    });
  await assert.rejects(
    sender.android("synthetic-private-device-token-" + "a".repeat(32), "en"),
    (error) =>
      error.invalidSubscription === true &&
      !error.message.includes("synthetic-private"),
  );
});
test("missing or mismatched provider keys disable the specific transport without network requests", async () => {
  const keys = vapid(),
    other = vapid(),
    sender = createPushSender({
      vapid: { ...keys, privateKey: other.privateKey },
      fetcher: async () => {
        throw Error("must_not_request");
      },
    });
  assert.equal(sender.webAvailable, false);
  assert.equal(sender.androidAvailable, false);
  assert.equal(sender.vapidPublicKey, null);
  await assert.rejects(sender.web(await subscription(), "en"), {
    code: "push_not_configured",
  });
});
