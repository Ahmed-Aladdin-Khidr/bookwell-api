import validateQueue from "@aladdin/bookwell-contract/validators/clinic-queue";
import validatePublicSlots from "@aladdin/bookwell-contract/validators/public-slot-page";
import validateDirectoryPage from "@aladdin/bookwell-contract/validators/directory-page";
import assert from "node:assert/strict";
import fs from "node:fs";
const deployment = JSON.parse(fs.readFileSync(new URL("../wrangler.json", import.meta.url)));
const base = "https://api.bookwell.aladdinpop.com/v1";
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
  contractVersion: "0.16.0",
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
for (const origin of [
  "https://bookwell-web.pages.dev",
  "https://app.booking.aladdinpop.com",
  "https://app.bookwell.aladdinpop.com",
]) {
  const response = await get("/me", { headers: { origin } });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("access-control-allow-origin"), origin);
  const options = await get("/me", {
    method: "OPTIONS",
    headers: {
      origin,
      "access-control-request-method": "PATCH",
      "access-control-request-headers": "Authorization, Content-Type",
    },
  });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("access-control-allow-origin"), origin);
}
assert.equal(
  (
    await get("/me", {
      headers: { authorization: "Bearer synthetic-invalid-token" },
    })
  ).status,
  401,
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
const directory = await get("/directory", {
  headers: { origin: "https://booking.aladdinpop.com" },
});
assert.equal(directory.status, 200);
const directoryPage = await directory.json();
assert.equal(validateDirectoryPage(directoryPage), true);
assert.equal(directory.headers.get("cache-control"), "no-store");
assert.equal(
  (await get("/directory/clinic-00000000-0000-0000-0000-000000000000")).status,
  404,
);
assert.equal((await get("/clinics/1/directory")).status, 401);
const missingSlots =
  "/directory/clinic-00000000-0000-0000-0000-000000000000/availability";
assert.equal((await get(missingSlots)).status, 404);
assert.equal((await get(missingSlots, { method: "POST" })).status, 405);
assert.equal((await get(missingSlots + "?limit=51")).status, 400);
assert.equal((await get("/clinics/1/slots")).status, 401);
assert.equal(
  (
    await get("/clinics/1/slots", {
      headers: { authorization: "Bearer synthetic-invalid-token" },
    })
  ).status,
  401,
);
assert.equal(
  (
    await get("/clinics/1/slots/11111111-1111-4111-8111-111111111111", {
      method: "DELETE",
    })
  ).status,
  401,
);
if (directoryPage.clinics.length) {
  const response = await get(
    "/directory/" + directoryPage.clinics[0].slug + "/availability?limit=1",
  );
  assert.equal(response.status, 200);
  assert.equal(validatePublicSlots(await response.json()), true);
}

const missingQueue =
  "/directory/clinic-00000000-0000-0000-0000-000000000000/queue";
assert.equal((await get(missingQueue)).status, 404);
assert.equal((await get(missingQueue + "?uid=synthetic")).status, 400);
assert.equal((await get(missingQueue, { method: "POST" })).status, 405);
if (directoryPage.clinics.length) {
  const response = await get(
    "/directory/" + directoryPage.clinics[0].slug + "/queue",
  );
  assert.equal(response.status, 200);
  assert.equal(validateQueue(await response.json()), true);
}

// No records are created: deployment acceptance uses missing or malformed identities only.
for (const [route, method] of [
  ["/session", "POST"],
  ["/clinics/1/appointments/11111111-1111-4111-8111-111111111111", "GET"],
  ["/me/notifications", "GET"],
  ["/me/notifications/1/read", "POST"],
  ["/clinics/1/queue", "GET"],
  ["/me/appointments/11111111-1111-4111-8111-111111111111/queue", "GET"],
  [
    "/clinics/1/appointments/11111111-1111-4111-8111-111111111111/consultation/start",
    "POST",
  ],
  [
    "/clinics/1/appointments/11111111-1111-4111-8111-111111111111/consultation/complete",
    "POST",
  ],
  ["/platform/access", "GET"],
  ["/platform/overview", "GET"],
  ["/platform/clinics", "GET"],
  ["/platform/audit", "GET"],
  ["/platform/clinics/1/moderation", "PATCH"],
  ["/appointments", "POST"],
  ["/me/appointments/11111111-1111-4111-8111-111111111111/arrival", "POST"],
  ["/clinics/1/appointments?from=1800000000000&until=1800086400000", "GET"],
  [
    "/clinics/1/appointments/11111111-1111-4111-8111-111111111111/check-in",
    "POST",
  ],
  ["/me/appointments", "GET"],
  ["/me/appointments/11111111-1111-4111-8111-111111111111", "DELETE"],
]) {
  assert.equal((await get(route, { method })).status, 401);
  assert.equal(
    (
      await get(route, {
        method,
        headers: { authorization: "Bearer synthetic-invalid-token" },
      })
    ).status,
    route.startsWith("/platform/") && deployment.vars.PLATFORM_ADMIN_ENABLED !== "true" ? 503 : 401,
  );
  assert.equal(
    (
      await get(route, {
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
}

console.log(
  "Live API health, JSON, private headers, CORS, account authentication, invitation routing/body-only guards public directory/availability projections, private slot/booking/arrival/check-in/platform/queue/consultation guards and analytics opt-out passed. No patient/account writes.",
);
