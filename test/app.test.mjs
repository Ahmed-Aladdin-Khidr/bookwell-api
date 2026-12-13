import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
const request = (path, options) =>
  new Request("https://api.example.invalid/v1" + path, options);
test("health exposes contract version, never caches private responses", async () => {
  const response = await createApp()(request("/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    contractVersion: "0.14.0",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});
test("missing or invalid identity cannot invoke account storage", async () => {
  let reads = 0;
  const handle = createApp({
    verifyIdentity: async () => {
      throw Error("secret token failure");
    },
    accounts: {
      getAccount: async () => {
        reads++;
      },
    },
  });
  for (const authorization of [undefined, "Bearer invalid"]) {
    const response = await handle(
      request("/me", { headers: authorization ? { authorization } : {} }),
    );
    assert.equal(response.status, 401);
    assert.equal(
      JSON.stringify(await response.json()).includes("secret"),
      false,
    );
  }
  assert.equal(reads, 0);
});
test("verified identity is taken from the verifier, not client role headers", async () => {
  const handle = createApp({
    verifyIdentity: async () => ({ uid: "verified-user", emailVerified: true }),
    accounts: { getAccount: async (identity) => ({ id: identity.uid }) },
  });
  const response = await handle(
    request("/me", {
      headers: {
        authorization: "Bearer test-only-token",
        "x-user-id": "other",
        "x-role": "owner",
      },
    }),
  );
  assert.deepEqual(await response.json(), { id: "verified-user" });
});
test("unverified users and unwired production handlers fail closed", async () => {
  const response = await createApp({
    verifyIdentity: async () => ({ uid: "user", emailVerified: false }),
    accounts: {},
  })(request("/me", { headers: { authorization: "Bearer test-only-token" } }));
  assert.equal(response.status, 403);
  assert.equal(
    (
      await createApp()(
        request("/me", {
          headers: { authorization: "Bearer test-only-token" },
        }),
      )
    ).status,
    503,
  );
});
