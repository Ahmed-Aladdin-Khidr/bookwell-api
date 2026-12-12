import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who } from "./support/appointment-fixture.mjs";
import { createApp } from "../src/app.mjs";
import { createNodeServer } from "../src/node-server.mjs";
test("notification HTTP routes retain live auth, no-store, strict input, write-rate and CORS gates", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  const app = createApp({
      accounts: f.accounts,
      verifyIdentity: async (token) => who(token),
    }),
    server = createNodeServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port,
    base = origin + "/v1/me/notifications",
    headers = { authorization: "Bearer patient" };
  assert.equal((await fetch(base)).status, 401);
  const response = await fetch(base, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const page = await response.json(),
    read = base + "/" + page.notifications[0].id + "/read";
  assert.equal(
    (await fetch(base + "?limit=1&limit=2", { headers })).status,
    400,
  );
  assert.equal((await fetch(base + "?recipientId=1", { headers })).status, 400);
  assert.equal(
    (
      await fetch(base, {
        headers: { ...headers, origin: "https://untrusted.example.invalid" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(read + "?userId=1", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ confirmRead: true }),
      })
    ).status,
    400,
  );
  const acknowledged = await fetch(read, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ confirmRead: true }),
  });
  assert.equal(acknowledged.status, 200);
  assert.equal(typeof (await acknowledged.json()).readAt, "number");
  for (const [url, method] of [
    [base, "GET"],
    [read, "POST"],
  ])
    assert.equal(
      (
        await fetch(url, {
          method: "OPTIONS",
          headers: {
            origin: "https://booking.aladdinpop.com",
            "access-control-request-method": method,
            "access-control-request-headers": "Authorization, Content-Type",
          },
        })
      ).status,
      204,
    );
  const limited = createApp({
      accounts: f.accounts,
      verifyIdentity: async () => who("patient"),
      accountLimiter: async (_request, phase) => phase !== "write",
    }),
    request = new Request(read, {
      method: "POST",
      headers,
      body: "PRIVATE oversized body",
    });
  assert.equal((await limited(request)).status, 429);
  assert.equal(request.bodyUsed, false);
  const gated = createApp({ verifyIdentity: async () => who("patient") });
  assert.equal((await gated(new Request(base, { headers }))).status, 503);
});
