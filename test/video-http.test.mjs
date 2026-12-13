import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who } from "./support/appointment-fixture.mjs";
import { createApp } from "../src/app.mjs";
import { createNodeServer } from "../src/node-server.mjs";
import worker from "../src/worker.mjs";
async function setup(t) {
  const f = await fixture(t),
    slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.setNow(appointment.startsAt);
  return { ...f, appointment };
}
test("video HTTP uses verified bearer, private cache headers, strict queries/bodies, write limits and exact CORS routes", async (t) => {
  const f = await setup(t),
    app = createApp({
      accounts: f.accounts,
      verifyIdentity: async (token) =>
        token === "unverified"
          ? { ...who(token), emailVerified: false }
          : who(token),
    }),
    server = createNodeServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port,
    route = "/v1/me/appointments/" + f.appointment.id + "/video";
  const call = (
    path = route,
    { uid = "patient", method = "GET", body, ...extra } = {},
  ) =>
    fetch(origin + path, {
      method,
      headers: {
        ...(uid ? { authorization: "Bearer " + uid } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...extra,
    });
  assert.equal((await call(route, { uid: null })).status, 401);
  assert.equal((await call(route, { uid: "unverified" })).status, 403);
  assert.equal(
    (
      await call(route, {
        method: "POST",
        body: { confirmRequest: false, requestId: "synthetic-video-request" },
      })
    ).status,
    400,
  );
  const response = await call(route, {
    method: "POST",
    body: { confirmRequest: true, requestId: "synthetic-video-request" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  const waiting = await response.json();
  const session = "/v1/video/" + waiting.sessionId,
    admit =
      "/v1/clinics/" +
      f.clinic.clinicId +
      "/appointments/" +
      f.appointment.id +
      "/video/admit";
  assert.equal((await call(session, { uid: "second" })).status, 404);
  assert.equal(
    (
      await call(admit, {
        uid: "reception",
        method: "POST",
        body: {
          confirmAdmission: true,
          epoch: waiting.epoch,
          requestId: "synthetic-video-admit",
        },
      })
    ).status,
    404,
  );
  const admitted = await call(admit, {
    uid: "doc",
    method: "POST",
    body: {
      confirmAdmission: true,
      epoch: waiting.epoch,
      requestId: "synthetic-video-admit",
    },
  });
  assert.equal(admitted.status, 200);
  const active = await admitted.json();
  for (const suffix of [
    "?epoch=" + active.epoch + "&epoch=" + active.epoch,
    "?epoch=" + active.epoch + "&after=01",
    "?epoch=" + active.epoch + "&patientId=1",
    "?after=0",
  ])
    assert.equal((await call(session + "/signals" + suffix)).status, 400);
  assert.equal((await call(session + "?epoch=" + active.epoch)).status, 400);
  const page = await call(
    session + "/signals?epoch=" + active.epoch + "&after=0",
  );
  assert.equal(page.status, 200);
  assert.deepEqual((await page.json()).signals, []);
  const large = await call(session + "/signals", {
    uid: "doc",
    method: "POST",
    body: {
      epoch: active.epoch,
      clientId: crypto.randomUUID(),
      kind: "offer",
      payload: "x".repeat(140001),
    },
  });
  assert.equal(large.status, 413);
  assert.equal(
    (
      await call(session + "/signals", {
        uid: "doc",
        method: "POST",
        body: {
          epoch: active.epoch,
          clientId: crypto.randomUUID(),
          kind: "offer",
          payload: "not-sdp",
        },
      })
    ).status,
    400,
  );
  const preflight = await call(session + "/signals", {
    method: "OPTIONS",
    headers: {
      origin: "https://booking.aladdinpop.com",
      "access-control-request-method": "POST",
      "access-control-request-headers": "Authorization, Content-Type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    (
      await call(session, {
        headers: {
          authorization: "Bearer patient",
          origin: "https://untrusted.example.invalid",
        },
      })
    ).status,
    403,
  );
  const limited = createApp({
    accounts: f.accounts,
    verifyIdentity: async () => who("patient"),
    accountLimiter: async (_request, phase) => phase !== "write",
  });
  const blocked = await limited(
    new Request("https://api.example.invalid" + session + "/end", {
      method: "POST",
      headers: {
        authorization: "Bearer patient",
        "content-type": "application/json",
      },
      body: JSON.stringify({ confirmEnd: true, epoch: active.epoch }),
    }),
  );
  assert.equal(blocked.status, 429);
  assert.equal(
    f.sqlite.prepare("SELECT state FROM video_sessions").get().state,
    "admitted",
  );
  assert.equal(
    (
      await call(session + "/end", {
        method: "POST",
        body: { confirmEnd: true, epoch: active.epoch },
      })
    ).status,
    200,
  );
});
test("minute scheduled cleanup expires idle rooms without waiting for another participant request", async (t) => {
  const f = await fixture(t);
  f.setNow(Date.now() - 7200000);
  const slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.setNow(appointment.startsAt);
  const waiting = await f.accounts.requestVideoConsultation(
    who("patient"),
    appointment.id,
    { confirmRequest: true, requestId: "synthetic-video-request" },
  );
  await f.accounts.admitVideoConsultation(
    who("doc"),
    f.clinic.clinicId,
    appointment.id,
    {
      confirmAdmission: true,
      epoch: waiting.epoch,
      requestId: "synthetic-video-admit",
    },
  );
  assert.equal(
    f.sqlite.prepare("SELECT state FROM video_sessions").get().state,
    "admitted",
  );
  await worker.scheduled({ cron: "* * * * *" }, { DB: f.database });
  assert.equal(
    f.sqlite.prepare("SELECT state FROM video_sessions").get().state,
    "expired",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointments WHERE id=?")
      .get(appointment.id).status,
    "cancelled",
  );
});
