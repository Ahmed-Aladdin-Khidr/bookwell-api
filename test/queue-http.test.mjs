import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who } from "./support/appointment-fixture.mjs";
import { publicQueue } from "../src/features/queue/d1-queue.mjs";
import { createApp } from "../src/app.mjs";
import { createNodeServer } from "../src/node-server.mjs";
const req = (path, { token, method = "GET", body, origin } = {}) =>
  new Request("https://api.example.invalid/v1" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...(origin ? { origin } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
async function setup(t) {
  const f = await fixture(t);
  f.setNow(Date.UTC(2027, 0, 15, 8));
  const slot = await f.slot(),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  return { ...f, appointment, queue: publicQueue(f.database, { now: f.now }) };
}
test("public queue is bearer-free, private queue/transitions are live verified and query/HTTP/CORS guards stay strict", async (t) => {
  const f = await setup(t);
  let identities = 0;
  const app = createApp({
    accounts: f.accounts,
    queue: f.queue,
    verifyIdentity: async (token) => {
      identities++;
      return who(token);
    },
  });
  const publicPath = "/directory/" + f.clinic.slug + "/queue",
    myPath = "/me/appointments/" + f.appointment.id + "/queue",
    startPath =
      "/clinics/" +
      f.clinic.clinicId +
      "/appointments/" +
      f.appointment.id +
      "/consultation/start";
  const staffPath = "/clinics/" + f.clinic.clinicId + "/queue";
  assert.equal((await app(req(staffPath))).status, 401);
  assert.equal((await app(req(staffPath, {token: "patient"}))).status, 403);
  const staffResponse = await app(req(staffPath, {token: "reception"}));
  assert.equal(staffResponse.status, 200);
  assert.equal(staffResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual((await staffResponse.json()).appointments, []);
  assert.equal((await app(req(staffPath + "?limit=1&limit=2", {token: "reception"}))).status, 400);
  assert.equal((await app(req(staffPath + "?patientId=1", {token: "reception"}))).status, 400);
  assert.equal((await app(req(staffPath, {token: "reception", origin: "https://untrusted.example.invalid"}))).status, 403);
  identities = 0;
  const publicResponse = await app(req(publicPath));
  assert.equal(publicResponse.status, 200);
  assert.equal(identities, 0);
  assert.equal((await publicResponse.json()).waiting, 0);
  assert.equal(publicResponse.headers.get("cache-control"), "no-store");
  assert.equal((await app(req(publicPath + "?patientId=1"))).status, 400);
  assert.equal((await app(req(publicPath, { method: "POST" }))).status, 405);
  assert.equal((await app(req(myPath))).status, 401);
  assert.equal((await app(req(myPath, { token: "second" }))).status, 404);
  assert.equal(
    (await app(req(myPath + "?uid=PRIVATE", { token: "patient" }))).status,
    400,
  );
  assert.equal((await app(req(myPath, { token: "patient" }))).status, 200);
  assert.equal(
    (
      await app(
        req(myPath, {
          token: "patient",
          origin: "https://untrusted.example.invalid",
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await app(
        req(startPath, {
          method: "POST",
          token: "reception",
          body: { confirmStart: true },
        }),
      )
    ).status,
    403,
  );
  const limited = createApp({
    accounts: f.accounts,
    queue: f.queue,
    verifyIdentity: async () => who("doc"),
    accountLimiter: async (_request, phase) => phase !== "write",
  });
  const blocked = req(startPath, {
    method: "POST",
    token: "doc",
    body: { confirmStart: true },
  });
  assert.equal((await limited(blocked)).status, 429);
  assert.equal(blocked.bodyUsed, false);
  const gated = createApp({
    queue: f.queue,
    verifyIdentity: async () => who("doc"),
  });
  assert.equal(
    (
      await gated(
        req(startPath, {
          method: "POST",
          token: "doc",
          body: { confirmStart: true },
        }),
      )
    ).status,
    503,
  );
});
test("Node HTTP adapter executes live queue and clinician transitions with isolated SQLite storage", async (t) => {
  const f = await setup(t),
    server = createNodeServer(
      createApp({
        accounts: f.accounts,
        queue: f.queue,
        verifyIdentity: async (token) => who(token),
      }),
    );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/v1",
    path =
      "/clinics/" +
      f.clinic.clinicId +
      "/appointments/" +
      f.appointment.id +
      "/consultation/";
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    f.appointment.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  const publicResponse = await fetch(
    base + "/directory/" + f.clinic.slug + "/queue",
  );
  assert.equal((await publicResponse.json()).waiting, 1);
  const started = await fetch(base + path + "start", {
    method: "POST",
    headers: {
      Authorization: "Bearer doc",
      "content-type": "application/json",
    },
    body: JSON.stringify({ confirmStart: true }),
  });
  assert.equal(started.status, 200);
  assert.equal((await started.json()).appointment.status, "in_consultation");
  const mine = await fetch(
    base + "/me/appointments/" + f.appointment.id + "/queue",
    { headers: { Authorization: "Bearer patient" } },
  );
  const value = await mine.json();
  assert.equal(value.status, "in_consultation");
  assert.equal(value.position, null);
  assert.equal(value.queue.inConsultation, 1);
  const completed = await fetch(base + path + "complete", {
    method: "POST",
    headers: {
      Authorization: "Bearer doc",
      "content-type": "application/json",
    },
    body: JSON.stringify({ confirmComplete: true }),
  });
  assert.equal(completed.status, 200);
  assert.equal((await completed.json()).appointment.status, "completed");
  for (const [url, method] of [
    [base + "/clinics/" + f.clinic.clinicId + "/queue", "GET"],
    [base + path + "start", "POST"],
    [base + "/directory/" + f.clinic.slug + "/queue", "GET"],
    [base + "/me/appointments/" + f.appointment.id + "/queue", "GET"],
  ]) {
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "https://booking.aladdinpop.com",
        "access-control-request-method": method,
        "access-control-request-headers": "Authorization, Content-Type",
      },
    });
    assert.equal(preflight.status, 204);
  }
});
