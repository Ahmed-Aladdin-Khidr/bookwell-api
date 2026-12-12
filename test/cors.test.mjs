import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
const origin = "https://booking.aladdinpop.com";
const send = (path, headers = {}, method = "GET") =>
  createApp()(
    new Request("https://api.booking.aladdinpop.com/v1/" + path, {
      method,
      headers,
    }),
  );
test("approved browser receives CORS on private authentication errors; native remains usable", async () => {
  const result = await send("me", { origin });
  assert.equal(result.status, 401);
  assert.equal(result.headers.get("access-control-allow-origin"), origin);
  assert.equal(result.headers.get("access-control-allow-credentials"), null);
  assert.match(result.headers.get("vary"), /Origin/);
  assert.equal((await send("health")).status, 200);
});
test("arbitrary, null and suffix-spoofed origins are rejected before storage", async () => {
  for (const value of [
    "null",
    "https://evil.invalid",
    "https://booking.aladdinpop.com.evil.invalid",
    "http://booking.aladdinpop.com",
    "https://api.booking.aladdinpop.com",
  ]) {
    const result = await send("health", { origin: value });
    assert.equal(result.status, 403);
    assert.equal(result.headers.get("access-control-allow-origin"), null);
  }
});
test("preflight permits only declared methods and headers, without needing bearer identity", async () => {
  const headers = {
    origin,
    "access-control-request-method": "PATCH",
    "access-control-request-headers": "Authorization, Content-Type",
  };
  assert.equal((await send("me", headers, "OPTIONS")).status, 204);
  for (const [path, changes] of [
    ["me", { "access-control-request-method": "DELETE" }],
    ["health", {}],
    ["me", { "access-control-request-headers": "X-User-Id" }],
    ["unknown", {}],
  ])
    assert.equal(
      (await send(path, { ...headers, ...changes }, "OPTIONS")).status,
      403,
    );
  assert.equal((await send("me", {}, "OPTIONS")).status, 403);
});
