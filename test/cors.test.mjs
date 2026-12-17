import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { withCors } from "../src/cors.mjs";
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
    "https://bookwell-web.pages.dev.evil.invalid",
    "https://other.bookwell-web.pages.dev",
    "http://bookwell-web.pages.dev",
    "https://booking.aladdinpop.com.evil.invalid",
    "http://booking.aladdinpop.com",
    "https://api.booking.aladdinpop.com",
    "http://app.booking.aladdinpop.com",
    "https://app.booking.aladdinpop.com.evil.invalid",
    "https://other.app.booking.aladdinpop.com",
    "https://app.booking.aladdinpop.com:444",
    "https://bookwell.aladdinpop.com",
    "https://api.bookwell.aladdinpop.com",
    "http://app.bookwell.aladdinpop.com",
    "https://app.bookwell.aladdinpop.com.evil.invalid",
    "https://other.app.bookwell.aladdinpop.com",
    "https://app.bookwell.aladdinpop.com:444",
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

for (const origin of ["https://bookwell-web.pages.dev", "https://app.booking.aladdinpop.com", "https://app.bookwell.aladdinpop.com"])
test(`React origin ${origin} has exact private/preflight access without cookies or wildcard previews`, async () => {
  const privateRead = await send("me", { origin });
  assert.equal(privateRead.status, 401);
  assert.equal(privateRead.headers.get("access-control-allow-origin"), origin);
  assert.equal(
    privateRead.headers.get("access-control-allow-credentials"),
    null,
  );
  assert.equal(privateRead.headers.get("cache-control"), "no-store");
  const preflight = await send(
    "me",
    {
      origin,
      "access-control-request-method": "PATCH",
      "access-control-request-headers": "Authorization, Content-Type",
    },
    "OPTIONS",
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
  const publicRead = await send("health", { origin });
  assert.equal(publicRead.status, 200);
  assert.equal(publicRead.headers.get("access-control-allow-origin"), origin);
});

test("preflight allows the App Check header the web assistant sends", async () => {
  const handle = withCors(async () => new Response("ok"));
  const response = await handle(
    new Request("https://api.example.invalid/v1/me/ai/turns", {
      method: "OPTIONS",
      headers: {
        origin: "https://app.bookwell.aladdinpop.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type,x-firebase-appcheck",
      },
    }),
  );
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-headers"), /X-Firebase-AppCheck/);
});
