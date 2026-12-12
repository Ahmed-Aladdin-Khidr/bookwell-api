import assert from "node:assert/strict";
const base = "https://api.booking.aladdinpop.com/v1";
const get = (path, options = {}) =>
  fetch(base + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
const health = await get("/health");
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), {
  status: "ok",
  contractVersion: "0.3.0",
});
assert.match(health.headers.get("content-type"), /application\/json/);
assert.equal(health.headers.get("cache-control"), "no-store");
assert.match(health.headers.get("x-robots-tag"), /noindex/);
const me = await get("/me", {
  headers: { origin: "https://booking.aladdinpop.com" },
});
assert.equal(me.status, 401);
assert.equal(
  me.headers.get("access-control-allow-origin"),
  "https://booking.aladdinpop.com",
);
assert.equal(
  (
    await get("/me", {
      headers: { authorization: "Bearer synthetic-invalid-token" },
    })
  ).status,
  503,
);
assert.equal(
  (
    await get("/health", {
      headers: { origin: "https://untrusted.example.invalid" },
    })
  ).status,
  403,
);
assert.equal(
  (
    await get("/me", {
      method: "OPTIONS",
      headers: {
        origin: "https://booking.aladdinpop.com",
        "access-control-request-method": "PATCH",
        "access-control-request-headers": "Authorization, Content-Type",
      },
    })
  ).status,
  204,
);
assert.equal(
  (await get("/events", { method: "POST", headers: { dnt: "1" } })).status,
  204,
);
for (const operation of ["preview", "accept"]) {
  const route = "/invitations/" + operation;
  assert.equal((await get(route, { method: "POST" })).status, 401);
  assert.equal((await get(route)).status, 405);
  assert.equal(
    (await get(route + "?token=synthetic", { method: "POST" })).status,
    400,
  );
  assert.equal(
    (
      await get(route, {
        method: "OPTIONS",
        headers: {
          origin: "https://booking.aladdinpop.com",
          "access-control-request-method": "POST",
          "access-control-request-headers": "Authorization, Content-Type",
        },
      })
    ).status,
    204,
  );
}
console.log(
  "Live API health, JSON, private headers, CORS, disabled accounts, invitation routing/body-only guards and analytics opt-out passed. No patient/account writes.",
);
