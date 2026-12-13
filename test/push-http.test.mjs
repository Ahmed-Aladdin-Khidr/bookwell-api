import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { resolveRoute } from "../src/routes.mjs";
import { pushOptions } from "../src/features/push/config.mjs";
const id = "12345678-1234-4234-8234-123456789abc";
const routes = [
  ["GET", "/v1/me/push/configuration", "getMyPushConfiguration"],
  ["POST", "/v1/me/push/web", "registerMyWebPush"],
  ["POST", "/v1/me/push/android", "registerMyAndroidPush"],
  ["GET", "/v1/me/push/installations/" + id, "getMyPushInstallation"],
  ["DELETE", "/v1/me/push/installations/" + id, "disableMyPushInstallation"],
  [
    "POST",
    "/v1/me/push/installations/" + id + "/test",
    "testMyPushInstallation",
  ],
];
const identity = { uid: "synthetic-verified", emailVerified: true };
function request(method, path, { auth = true, body = {} } = {}) {
  return new Request("https://api.booking.aladdinpop.com" + path, {
    method,
    headers: {
      ...(auth ? { Authorization: "Bearer synthetic" } : {}),
      "Content-Type": "application/json",
    },
    ...(method !== "GET" ? { body: JSON.stringify(body) } : {}),
  });
}
test("all six push operations require verified bearer identity, reject queries, and dispatch only account-scoped arguments", async () => {
  for (const [method, path, operation] of routes) {
    let calls = 0;
    const app = createApp({
      verifyIdentity: async () => identity,
      accounts: {
        [operation]: async (...args) => {
          calls++;
          assert.equal(args[0], identity);
          if (path.includes("/installations/")) assert.equal(args[1], id);
          return operation === "testMyPushInstallation" ? { queued: true } : {};
        },
      },
    });
    assert.ok(resolveRoute(path));
    assert.equal(
      (await app(request(method, path, { auth: false }))).status,
      401,
    );
    assert.equal(calls, 0);
    const response = await app(request(method, path));
    assert.equal(
      response.status,
      operation === "testMyPushInstallation" ? 202 : 200,
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(calls, 1);
    assert.equal(
      (await app(request(method, path + "?endpoint=forbidden"))).status,
      400,
    );
    assert.equal(calls, 1);
  }
});
test("disabled push fails closed and mutation bodies are bounded before account storage", async () => {
  const app = createApp({ verifyIdentity: async () => identity, accounts: {} });
  for (const [method, path] of routes)
    assert.equal((await app(request(method, path))).status, 503);
  const wired = createApp({
    verifyIdentity: async () => identity,
    accounts: {
      registerMyAndroidPush: () => {
        throw Error("should_not_run");
      },
    },
  });
  assert.equal(
    (
      await wired(
        request("POST", "/v1/me/push/android", {
          body: { token: "x".repeat(9000) },
        }),
      )
    ).status,
    413,
  );
  assert.equal(
    pushOptions({
      ACCOUNT_API_ENABLED: "true",
      PUSH_ENABLED: "false",
      PUSH_STORAGE_KEY: "a".repeat(64),
    }),
    undefined,
  );
  assert.equal(
    pushOptions({
      ACCOUNT_API_ENABLED: "false",
      PUSH_ENABLED: "true",
      PUSH_STORAGE_KEY: "a".repeat(64),
    }),
    undefined,
  );
  assert.equal(
    pushOptions({
      ACCOUNT_API_ENABLED: "true",
      PUSH_ENABLED: "true",
      PUSH_STORAGE_KEY: "invalid",
    }),
    undefined,
  );
});
