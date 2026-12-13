import test from "node:test";
import assert from "node:assert/strict";
import {
  calendlyBindingsReady,
  calendlyOptions,
} from "../src/features/calendly/config.mjs";
const ready = {
  ACCOUNT_API_ENABLED: "true",
  CALENDLY_CONNECTION_ENABLED: "true",
  CALENDLY_CLIENT_ID: "synthetic-client",
  CALENDLY_CLIENT_SECRET: "synthetic-client-secret",
  CALENDLY_TOKEN_KEY: "ab".repeat(32),
};
test("provider capabilities require explicit account and connection activation plus all valid server bindings", () => {
  assert.equal(calendlyBindingsReady(ready), true);
  assert.deepEqual(calendlyOptions(ready), {
    clientId: ready.CALENDLY_CLIENT_ID,
    clientSecret: ready.CALENDLY_CLIENT_SECRET,
    secretKey: ready.CALENDLY_TOKEN_KEY,
  });
  for (const change of [
    { ACCOUNT_API_ENABLED: "false" },
    { CALENDLY_CONNECTION_ENABLED: "false" },
    { CALENDLY_CONNECTION_ENABLED: true },
    { CALENDLY_CLIENT_ID: "" },
    { CALENDLY_CLIENT_SECRET: "" },
    { CALENDLY_TOKEN_KEY: "invalid" },
  ]) {
    assert.equal(calendlyBindingsReady({ ...ready, ...change }), false);
    assert.equal(calendlyOptions({ ...ready, ...change }), undefined);
  }
  assert.equal(calendlyOptions(undefined), undefined);
});
