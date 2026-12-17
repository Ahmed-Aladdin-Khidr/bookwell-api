import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who } from "./support/appointment-fixture.mjs";
const sid = "11111111-1111-4111-8111-111111111111",
  epoch = "22222222-2222-4222-8222-222222222222",
  next = "33333333-3333-4333-8333-333333333333";
async function setup(t) {
  const f = await fixture(t),
    slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.setNow(appointment.startsAt);
  const request = () =>
    f.sqlite
      .prepare(
        "INSERT INTO video_sessions(id,appointment_id,patient_id,clinician_id,request_key,epoch,state,requested_at,expires_at)VALUES(?,?,?,?,?,?,'waiting',?,?)",
      )
      .run(
        sid,
        appointment.id,
        f.users.patient.id,
        f.users.doc.id,
        "synthetic-video-request",
        epoch,
        f.now(),
        f.now() + 900000,
      );
  const admit = () =>
    f.sqlite
      .prepare(
        "UPDATE video_sessions SET state='admitted',prior_epoch=epoch,epoch=?,admission_request_key=?,admitted_at=?,expires_at=? WHERE id=?",
      )
      .run(next, "synthetic-video-admission", f.now(), f.now() + 3600000, sid);
  const signal = (
    sender,
    kind = "ice",
    message = crypto.randomUUID(),
    payload = '{"candidate":""}',
    generation = next,
  ) =>
    f.sqlite
      .prepare(
        "INSERT INTO video_signals(session_id,epoch,sender_id,client_id,kind,payload,created_at)VALUES(?,?,?,?,?,?,?)",
      )
      .run(sid, generation, sender, message, kind, payload, f.now());
  return { ...f, videoSlot: slot, appointment, request, admit, signal };
}
test("admission atomically starts only a video appointment, rotates epoch, preserves timestamps and emits typed inbox events", async (t) => {
  const f = await setup(t);
  f.request();
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointments WHERE id=?")
      .get(f.appointment.id).status,
    "scheduled",
  );
  f.admit();
  const row = f.sqlite
    .prepare(
      "SELECT status,consultation_started_at,consulting_practitioner_id,checked_in_at FROM appointments WHERE id=?",
    )
    .get(f.appointment.id);
  assert.equal(row.status, "in_consultation");
  assert.equal(row.consultation_started_at, f.now());
  assert.equal(row.checked_in_at, null);
  assert.equal(row.consulting_practitioner_id, f.users.doc.id);
  assert.throws(
    () =>
      f.sqlite
        .prepare("UPDATE video_sessions SET epoch=? WHERE id=?")
        .run(epoch, sid),
    /video_session_conflict/,
  );
  f.signal(f.users.doc.id, "offer");
  f.signal(f.users.patient.id, "answer");
  f.setNow(f.now() + 1000);
  f.sqlite
    .prepare("UPDATE video_sessions SET state='ended',ended_at=? WHERE id=?")
    .run(f.now(), sid);
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
  const ended = f.sqlite
    .prepare(
      "SELECT status,consultation_completed_at FROM appointments WHERE id=?",
    )
    .get(f.appointment.id);
  assert.equal(ended.status, "completed");
  assert.equal(ended.consultation_completed_at, f.now());
  const inbox = await f.accounts.getMyNotifications(who("patient"));
  assert.equal(inbox.notifications.some((item) => item.kind === "consultation_started"), false);
  assert.ok(
    inbox.notifications.some((item) => item.kind === "video_admitted"),
  );
  assert.ok(
    inbox.notifications.some((item) => item.kind === "consultation_completed"),
  );
});
test("video cannot bypass current assignment, physical check-in rules or an existing consultation", async (t) => {
  const f = await setup(t);
  f.request();
  f.sqlite
    .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
    .run(f.users.owner.id, f.videoSlot.id);
  assert.throws(f.admit, /video_admission_conflict/);
  f.sqlite
    .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
    .run(f.users.doc.id, f.videoSlot.id);
  const clinicSlot = await f.slot({ startsAt: f.now() + 7200000 }),
    booking = await f.accounts.bookAppointment(
      who("second"),
      f.input(clinicSlot.id),
    );
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    booking.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  await f.accounts.startClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    booking.id,
    { confirmStart: true },
  );
  assert.throws(f.admit, /UNIQUE constraint failed/);
  assert.equal(
    f.sqlite.prepare("SELECT state FROM video_sessions WHERE id=?").get(sid)
      .state,
    "waiting",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointments WHERE id=?")
      .get(f.appointment.id).status,
    "scheduled",
  );
});
test("signal storage enforces sender sequence, epoch, current membership and session budget", async (t) => {
  const f = await setup(t);
  f.request();
  assert.throws(
    () => f.signal(f.users.doc.id, "offer"),
    /video_signal_conflict/,
  );
  f.admit();
  assert.throws(
    () => f.signal(f.users.patient.id, "answer"),
    /video_signal_conflict/,
  );
  assert.throws(
    () => f.signal(f.users.patient.id, "offer"),
    /video_signal_conflict/,
  );
  assert.throws(
    () => f.signal(f.users.doc.id, "offer", crypto.randomUUID(), "x", epoch),
    /video_signal_conflict/,
  );
  f.signal(f.users.doc.id, "offer");
  f.signal(f.users.patient.id, "answer");
  assert.throws(() => f.signal(f.users.reception.id), /video_signal_conflict/);
  for (let i = 0; i < 254; i++) f.signal(f.users.doc.id);
  assert.throws(() => f.signal(f.users.doc.id), /video_signal_conflict/);
  f.sqlite.prepare("DELETE FROM video_signals").run();
  f.signal(f.users.doc.id, "offer");
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(f.clinic.clinicId, f.users.doc.id);
  assert.throws(() => f.signal(f.users.doc.id), /video_signal_conflict/);
});
test("expiry and external appointment cancellation clear signaling and release active occupancy without inventing completion", async (t) => {
  const f = await setup(t);
  f.request();
  f.admit();
  f.signal(f.users.doc.id, "offer");
  f.setNow(f.now() + 3600001);
  f.sqlite
    .prepare(
      "UPDATE video_sessions SET state='expired',ended_at=? WHERE expires_at<=? AND state IN ('waiting','admitted')",
    )
    .run(f.now(), f.now());
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM video_signals").get().n,
    0,
  );
  const row = f.sqlite
    .prepare(
      "SELECT status,cancelled_at,consultation_completed_at FROM appointments WHERE id=?",
    )
    .get(f.appointment.id);
  assert.equal(row.status, "cancelled");
  assert.equal(row.cancelled_at, f.now());
  assert.equal(row.consultation_completed_at, null);
  assert.throws(
    () => f.signal(f.users.doc.id, "offer"),
    /video_signal_conflict/,
  );
});
