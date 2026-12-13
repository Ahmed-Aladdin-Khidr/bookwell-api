import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import { expireVideoSessions } from "../src/features/video/d1-video.mjs";
const request = { confirmRequest: true, requestId: "synthetic-video-request" };
const fingerprint = Array(32).fill("AB").join(":");
const offer =
  [
    "v=0",
    "o=- 1 1 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "a=ice-ufrag:abcd",
    "a=ice-pwd:abcdefghijklmnopqrstuv",
    "a=fingerprint:sha-256 " + fingerprint,
    "a=setup:actpass",
    "a=mid:0",
  ].join("\r\n") + "\r\n";
async function setup(t) {
  const f = await fixture(t),
    slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.setNow(appointment.startsAt);
  return { ...f, videoSlot: slot, appointment };
}
async function admitted(t) {
  const f = await setup(t),
    waiting = await f.accounts.requestVideoConsultation(
      who("patient"),
      f.appointment.id,
      request,
    ),
    input = {
      confirmAdmission: true,
      epoch: waiting.epoch,
      requestId: "synthetic-video-admit",
    };
  const session = await f.accounts.admitVideoConsultation(
    who("doc"),
    f.clinic.clinicId,
    f.appointment.id,
    input,
  );
  return { ...f, waiting, session, admitInput: input };
}
const signal = (
  epoch,
  kind = "offer",
  payload = offer,
  clientId = crypto.randomUUID(),
) => ({ epoch, kind, payload, clientId });
test("video requests require verified patient ownership, explicit consent and scheduled eligibility; retries retain the same room", async (t) => {
  const f = await setup(t);
  for (const uid of ["owner", "doc", "reception", "second"])
    await rejects(
      () =>
        f.accounts.requestVideoConsultation(
          who(uid),
          f.appointment.id,
          request,
        ),
      "video_not_found",
    );
  await rejects(
    () =>
      f.accounts.requestVideoConsultation(who("patient"), f.appointment.id, {
        ...request,
        confirmRequest: false,
      }),
    "invalid_video_request",
  );
  f.setNow(f.appointment.startsAt - 900001);
  await rejects(
    () =>
      f.accounts.requestVideoConsultation(
        who("patient"),
        f.appointment.id,
        request,
      ),
    "video_unavailable",
  );
  f.setNow(f.appointment.startsAt);
  const first = await f.accounts.requestVideoConsultation(
      who("patient"),
      f.appointment.id,
      request,
    ),
    again = await f.accounts.requestVideoConsultation(
      who("patient"),
      f.appointment.id,
      request,
    );
  assert.deepEqual(first, again);
  assert.equal(first.participant, "patient");
  assert.equal(first.canSignal, false);
  assert.deepEqual(first.iceServers, []);
  await rejects(
    () => f.accounts.getVideoSession(who("second"), first.sessionId),
    "video_not_found",
  );
  await rejects(
    () =>
      f.accounts.admitVideoConsultation(
        who("owner"),
        f.clinic.clinicId,
        f.appointment.id,
        {
          confirmAdmission: true,
          epoch: first.epoch,
          requestId: "synthetic-video-admit",
        },
      ),
    "video_not_found",
  );
  assert.equal(JSON.stringify(first).includes("PRIVATE"), false);
});
test("assigned clinician admission rotates epoch atomically and replay cannot restart or retime a call", async (t) => {
  const f = await admitted(t);
  assert.notEqual(f.session.epoch, f.waiting.epoch);
  assert.equal(f.session.canSignal, true);
  assert.equal(f.session.participant, "clinician");
  assert.equal(f.session.connectivity, "direct_only");
  f.setNow(f.now() + 1000);
  const again = await f.accounts.admitVideoConsultation(
    who("doc"),
    f.clinic.clinicId,
    f.appointment.id,
    f.admitInput,
  );
  assert.equal(again.epoch, f.session.epoch);
  assert.equal(again.expiresAt, f.session.expiresAt);
  const row = f.sqlite
    .prepare(
      "SELECT status,checked_in_at,consultation_started_at FROM appointments WHERE id=?",
    )
    .get(f.appointment.id);
  assert.equal(row.status, "in_consultation");
  assert.equal(row.checked_in_at, null);
  assert.equal(row.consultation_started_at, f.appointment.startsAt);
  await rejects(
    () =>
      f.accounts.sendVideoSignal(
        who("doc"),
        f.session.sessionId,
        signal(f.waiting.epoch),
      ),
    "video_conflict",
  );
});
test("only current participants exchange opponent signals; message replay is exact and end removes every signal", async (t) => {
  const f = await admitted(t),
    id = f.session.sessionId,
    epoch = f.session.epoch;
  await rejects(
    () =>
      f.accounts.sendVideoSignal(
        who("patient"),
        id,
        signal(epoch, "answer", offer.replace("actpass", "active")),
      ),
    "video_conflict",
  );
  await rejects(
    () => f.accounts.sendVideoSignal(who("reception"), id, signal(epoch)),
    "video_not_found",
  );
  const input = signal(epoch),
    saved = await f.accounts.sendVideoSignal(who("doc"), id, input);
  assert.deepEqual(
    await f.accounts.sendVideoSignal(who("doc"), id, input),
    saved,
  );
  await rejects(
    () =>
      f.accounts.sendVideoSignal(who("doc"), id, {
        ...input,
        payload: offer + "a=sendrecv\r\n",
      }),
    "video_conflict",
  );
  const received = await f.accounts.getVideoSignals(who("patient"), id, {
    epoch,
  });
  assert.equal(received.signals.length, 1);
  assert.equal(received.signals[0].id, saved.id);
  assert.equal(
    (await f.accounts.getVideoSignals(who("doc"), id, { epoch })).signals
      .length,
    0,
  );
  await f.accounts.sendVideoSignal(
    who("patient"),
    id,
    signal(epoch, "answer", offer.replace("actpass", "active")),
  );
  assert.equal(
    (await f.accounts.getVideoSignals(who("doc"), id, { epoch })).signals
      .length,
    1,
  );
  f.setNow(f.now() + 1000);
  const ended = await f.accounts.endVideoConsultation(who("patient"), id, {
    confirmEnd: true,
    epoch,
  });
  assert.equal(ended.state, "ended");
  assert.equal(ended.canSignal, false);
  assert.deepEqual(ended.iceServers, []);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
  assert.equal(
    (
      await f.accounts.endVideoConsultation(who("doc"), id, {
        confirmEnd: true,
        epoch,
      })
    ).state,
    "ended",
  );
  await rejects(
    () => f.accounts.getVideoSignals(who("patient"), id, { epoch }),
    "video_conflict",
  );
});
test("expiry cleanup releases occupancy and revocation invalidates the room before another read", async (t) => {
  const f = await admitted(t),
    id = f.session.sessionId;
  await f.accounts.sendVideoSignal(who("doc"), id, signal(f.session.epoch));
  f.setNow(f.session.expiresAt);
  const expired = await f.accounts.getVideoSession(who("patient"), id);
  assert.equal(expired.state, "expired");
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointments WHERE id=?")
      .get(f.appointment.id).status,
    "cancelled",
  );
  const other = await admitted(t);
  await other.accounts.sendVideoSignal(
    who("doc"),
    other.session.sessionId,
    signal(other.session.epoch),
  );
  other.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(other.clinic.clinicId, other.users.doc.id);
  await rejects(
    () =>
      other.accounts.getVideoSession(who("patient"), other.session.sessionId),
    "video_not_found",
  );
  assert.equal(
    other.sqlite.prepare("SELECT state FROM video_sessions").get().state,
    "expired",
  );
  assert.equal(
    other.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
});
test("signal insertion rechecks membership atomically after a successful participant read", async (t) => {
  const f = await admitted(t);
  beforeRun(f, "INSERT INTO video_signals", () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(f.clinic.clinicId, f.users.doc.id),
  );
  await rejects(
    () =>
      f.accounts.sendVideoSignal(
        who("doc"),
        f.session.sessionId,
        signal(f.session.epoch),
      ),
    "video_not_found",
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
  await expireVideoSessions(f.database, f.now());
  assert.equal(
    f.sqlite.prepare("SELECT state FROM video_sessions").get().state,
    "expired",
  );
});
for (const scenario of [
  "actor_removed",
  "patient_deleted",
  "assignment_changed",
]) {
  test("video admission atomically rejects " + scenario, async (t) => {
    const f = await setup(t),
      waiting = await f.accounts.requestVideoConsultation(
        who("patient"),
        f.appointment.id,
        request,
      );
    const { identityHash } =
        await import("../src/features/accounts/d1-accounts.mjs"),
      hash = await identityHash("patient");
    beforeRun(f, "UPDATE video_sessions AS v SET state='admitted'", () => {
      if (scenario === "actor_removed")
        f.sqlite
          .prepare(
            "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
          )
          .run(f.clinic.clinicId, f.users.doc.id);
      if (scenario === "patient_deleted")
        f.sqlite
          .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
          .run(hash);
      if (scenario === "assignment_changed")
        f.sqlite
          .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
          .run(f.users.owner.id, f.videoSlot.id);
    });
    await rejects(
      () =>
        f.accounts.admitVideoConsultation(
          who("doc"),
          f.clinic.clinicId,
          f.appointment.id,
          {
            confirmAdmission: true,
            epoch: waiting.epoch,
            requestId: "synthetic-video-admit",
          },
        ),
      "video_not_found",
    );
    assert.equal(
      f.sqlite
        .prepare("SELECT status FROM appointments WHERE id=?")
        .get(f.appointment.id).status,
      "scheduled",
    );
    assert.equal(
      f.sqlite.prepare("SELECT state FROM video_sessions").get().state,
      "waiting",
    );
  });
}
