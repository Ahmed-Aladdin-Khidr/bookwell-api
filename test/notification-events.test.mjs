import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture, who } from "./support/appointment-fixture.mjs";
async function setup(t) {
  const f = await fixture(t);
  return f;
}
const events = (f) =>
  f.sqlite
    .prepare("SELECT kind,occurred_at FROM notification_events ORDER BY id")
    .all();
async function book(f) {
  const slot = await f.slot();
  return f.accounts.bookAppointment(who("patient"), f.input(slot.id));
}
test("booking and every physical transition atomically creates one typed event with deduplicated appropriate recipients", async (t) => {
  const f = await setup(t),
    a = await book(f);
  const recipients = (kind) =>
    f.sqlite
      .prepare(
        "SELECT r.account_id FROM notification_recipients r JOIN notification_events e ON e.id=r.event_id WHERE e.kind=? ORDER BY r.account_id",
      )
      .all(kind)
      .map((r) => r.account_id);
  assert.deepEqual(
    recipients("appointment_booked"),
    ["owner", "doc", "patient", "reception"]
      .map((uid) => f.users[uid].id)
      .sort((a, b) => a - b),
  );
  await f.accounts.requestAppointmentArrival(who("patient"), a.id, {
    confirmPresent: true,
  });
  await f.accounts.requestAppointmentArrival(who("patient"), a.id, {
    confirmPresent: true,
  });
  assert.equal(
    recipients("arrival_requested").includes(f.users.patient.id),
    false,
  );
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    a.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  await f.accounts.startClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    a.id,
    { confirmStart: true },
  );
  await f.accounts.startClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    a.id,
    { confirmStart: true },
  );
  await f.accounts.completeClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    a.id,
    { confirmComplete: true },
  );
  assert.deepEqual(
    events(f).map((row) => row.kind),
    [
      "appointment_booked",
      "arrival_requested",
      "patient_checked_in",
      "consultation_started",
      "consultation_completed",
    ],
  );
  assert.ok(events(f).every((row) => row.occurred_at === f.now()));
  assert.throws(
    () =>
      f.sqlite
        .prepare("UPDATE notification_events SET kind='appointment_cancelled'")
        .run(),
    /notification_event_immutable/,
  );
});
test("notification failure rolls back the booking and slot claim; migration creates no invented history", async (t) => {
  const f = await fixture(t);
  for (const row of f.sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'notify_%'",
    )
    .all())
    f.sqlite.exec("DROP TRIGGER " + row.name);
  f.sqlite.exec(
    "DROP TABLE notification_recipients; DROP TABLE notification_events",
  );
  const a = await book(f);
  f.sqlite.exec(
    fs.readFileSync("migrations/0011_notification_inbox.sql", "utf8"),
  );
  assert.deepEqual(events(f), []);
  const slot = await f.slot({ startsAt: f.now() + 7200000 });
  f.sqlite.exec(
    "CREATE TRIGGER synthetic_notification_failure BEFORE INSERT ON notification_recipients BEGIN SELECT RAISE(ABORT,'synthetic_failure');END",
  );
  await assert.rejects(() =>
    f.accounts.bookAppointment(who("second"), f.input(slot.id)),
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT COUNT(*) AS n FROM appointments WHERE slot_id=?")
      .get(slot.id).n,
    0,
  );
  assert.deepEqual(events(f), []);
  assert.equal(
    f.sqlite.prepare("SELECT status FROM appointments WHERE id=?").get(a.id)
      .status,
    "scheduled",
  );
});
test("first read timestamp and recipient/event identity cannot be rewritten", async (t) => {
  const f = await setup(t);
  await book(f);
  const row = f.sqlite
    .prepare("SELECT * FROM notification_recipients LIMIT 1")
    .get();
  f.sqlite
    .prepare("UPDATE notification_recipients SET read_at=? WHERE id=?")
    .run(f.now(), row.id);
  for (const statement of [
    "UPDATE notification_recipients SET read_at=NULL WHERE id=?",
    "UPDATE notification_recipients SET read_at=1 WHERE id=?",
    "UPDATE notification_recipients SET account_id=999 WHERE id=?",
  ])
    assert.throws(
      () => f.sqlite.prepare(statement).run(row.id),
      /notification_read_conflict/,
    );
});
