import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { createFirebaseVerifier } from "../src/features/auth/firebase-identity.mjs";
import { createLiveFirebaseVerifier } from "../src/features/auth/firebase-liveness.mjs";
import { createApp } from "../src/app.mjs";
const { privateKey, publicKey } = await generateKeyPair("RS256"),
  now = 1800000000;
const apiKey = "AIza" + "a".repeat(35);
const claims = {
  sub: "synthetic",
  iat: now - 10,
  exp: now + 3500,
  auth_time: now - 20,
  aud: "bookwell-77703",
  iss: "https://securetoken.google.com/bookwell-77703",
  email: "staff@example.invalid",
  email_verified: true,
  firebase: { sign_in_provider: "google.com" },
};
const token = (changes = {}) =>
  new SignJWT({ ...claims, ...changes })
    .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
    .sign(privateKey);
const user = {
  localId: "synthetic",
  email: "staff@example.invalid",
  emailVerified: true,
  validSince: String(now - 100),
};
function fixture({
  payload = { users: [user] },
  status = 200,
  fetchFailure = false,
  raw = false,
  key = apiKey,
} = {}) {
  const calls = [];
  const verify = createLiveFirebaseVerifier({
    apiKey: key,
    verifyToken: createFirebaseVerifier({
      keys: publicKey,
      now: () => now * 1000,
    }),
    fetchApi: async (url, options) => {
      calls.push({ url, options });
      if (fetchFailure) throw Error("private provider detail");
      return new Response(raw ? "{" : JSON.stringify(payload), { status });
    },
  });
  return { calls, verify };
}
test("live Firebase lookup is bound to the verified identity and fixed provider, with no token in its URL", async () => {
  const { calls, verify } = fixture();
  const credential = await token();
  const identity = await verify(credential);
  assert.equal(identity.uid, "synthetic");
  assert.equal(identity.emailVerified, true);
  const { url, options } = calls[0];
  assert.equal(new URL(url).origin, "https://identitytoolkit.googleapis.com");
  assert.equal(new URL(url).pathname, "/v1/accounts:lookup");
  assert.equal(new URL(url).searchParams.get("key"), apiKey);
  assert.equal(url.includes(credential), false);
  assert.deepEqual(JSON.parse(options.body), { idToken: credential });
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.ok(options.signal instanceof AbortSignal);
  await verify(credential);
  assert.equal(calls.length, 2, "positive liveness must not be cached");
});
test("bad signatures, wrong-project tokens and unconfigured keys never trigger provider lookup", async () => {
  const { calls, verify } = fixture();
  await assert.rejects(() => verify("invalid"));
  const foreign = await generateKeyPair("RS256");
  const forged = await new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
    .sign(foreign.privateKey);
  await assert.rejects(() => verify(forged));
  await assert.rejects(() => token({ aud: "other" }).then(verify));
  assert.equal(calls.length, 0);
  const missing = fixture({ key: null });
  await assert.rejects(
    () => missing.verify("invalid"),
    (e) => e.code === "service_not_ready" && e.status === 503,
  );
  assert.equal(missing.calls.length, 0);
});
test("disabled, changed-email, other-UID and revoked sessions cannot pass liveness", async () => {
  for (const update of [
    { disabled: true },
    { email: "other@example.invalid" },
    { localId: "other" },
    { validSince: String(now - 19) },
  ]) {
    const { verify } = fixture({
      payload: { users: [{ ...user, ...update }] },
    });
    await assert.rejects(
      () => token().then(verify),
      (e) => e.message === "invalid_identity",
    );
  }
});
test("current unverified email cannot inherit an old verified claim", async () => {
  const { verify } = fixture({
    payload: { users: [{ ...user, emailVerified: false }] },
  });
  assert.equal((await verify(await token())).emailVerified, false);
  const other = fixture();
  assert.equal(
    (await other.verify(await token({ email_verified: false }))).emailVerified,
    false,
  );
});
test("deleted or rejected credentials fail safely, while rate limits/provider failures remain retryable", async () => {
  for (const message of [
    "USER_NOT_FOUND",
    "USER_DISABLED",
    "INVALID_ID_TOKEN",
    "TOKEN_EXPIRED",
  ]) {
    const { verify } = fixture({
      status: 400,
      payload: { error: { message } },
    });
    await assert.rejects(
      () => token().then(verify),
      (e) => e.message === "invalid_identity",
    );
  }
  for (const options of [
    { status: 429 },
    { status: 500 },
    { status: 403 },
    { fetchFailure: true },
    { raw: true },
    { payload: { users: [] } },
    { payload: { users: [user, user] } },
    { payload: { users: [{ ...user, validSince: "not-seconds" }] } },
  ]) {
    const { verify } = fixture(options);
    await assert.rejects(
      () => token().then(verify),
      (e) => e.status === 503 && e.code === "temporarily_unavailable",
    );
  }
});
test("temporary liveness outage maps to503 without leaking provider details or executing account work", async () => {
  const { verify } = fixture({ fetchFailure: true });
  let work = 0;
  const app = createApp({
    verifyIdentity: verify,
    accounts: {
      createSession: async () => {
        work++;
      },
    },
  });
  const response = await app(
    new Request("https://api.example.invalid/v1/session", {
      method: "POST",
      headers: { authorization: "Bearer " + (await token()) },
    }),
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "temporarily_unavailable");
  assert.equal(work, 0);
});
