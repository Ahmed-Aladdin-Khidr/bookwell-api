import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import { publicQueue } from "../src/features/queue/d1-queue.mjs";
async function present(t) {
  const f = await fixture(t),
    slot = await f.slot(),
    patient = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    patient.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  f.setNow(f.now() + 1);
  const officeSlot = await f.slot({ startsAt: slot.endsAt });
  const office = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    {
      slotId: officeSlot.id,
      contact: { name: "Synthetic walk-in", phone: "+12025550101" },
      confirmBooking: true,
      confirmPresent: true,
      requestId: "synthetic-office-queue-01",
    },
  );
  return { ...f, patient, office };
}
test("anonymous counts and own position include present office patients without disclosing contacts", async (t) => {
  const f = await present(t),
    queue = await publicQueue(f.database, { now: f.now }).getPublicClinicQueue(
      f.clinic.slug,
    );
  assert.equal(queue.waiting, 2);
  assert.equal(queue.policy, "arrival");
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), f.patient.id))
      .position,
    1,
  );
  const publicText = JSON.stringify(queue);
  for (const value of ["Synthetic", "+12025550101", f.office.id, f.patient.id])
    assert.equal(publicText.includes(value), false);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM clinic_queue_entries").get().n,
    2,
  );
});
test("owner policy and office Move next reorder present people without changing arrival or current consultation", async (t) => {
  const f = await present(t),
    settings = await f.accounts.getClinicQueueSettings(
      who("owner"),
      f.clinic.clinicId,
    );
  assert.equal(settings.canEdit, true);
  assert.equal(
    (
      await f.accounts.getClinicQueueSettings(
        who("reception"),
        f.clinic.clinicId,
      )
    ).canEdit,
    false,
  );
  const change = {
    policy: "managed",
    expectedRevision: settings.revision,
    requestId: "synthetic-policy-change-01",
  };
  await rejects(
    () =>
      f.accounts.updateClinicQueueSettings(
        who("reception"),
        f.clinic.clinicId,
        change,
      ),
    "owner_required",
  );
  const managed = await f.accounts.updateClinicQueueSettings(
    who("owner"),
    f.clinic.clinicId,
    change,
  );
  const move = {
    source: "office",
    appointmentId: f.office.id,
    expectedRevision: managed.revision,
    requestId: "synthetic-move-next-01",
  };
  const moved = await f.accounts.moveClinicQueueNext(
    who("reception"),
    f.clinic.clinicId,
    move,
  );
  assert.equal(moved.queueRevision, managed.revision + 1);
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), f.patient.id))
      .position,
    2,
  );
  assert.equal(
    (
      await f.accounts.getOfficeAppointment(
        who("owner"),
        f.clinic.clinicId,
        f.office.id,
      )
    ).checkedInAt,
    f.office.checkedInAt,
  );
  assert.equal(
    (
      await f.accounts.moveClinicQueueNext(
        who("reception"),
        f.clinic.clinicId,
        move,
      )
    ).queueRevision,
    moved.queueRevision,
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM clinic_queue_commands").get().n,
    2,
  );
  await rejects(
    () =>
      f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, {
        ...move,
        requestId: "synthetic-stale-next-01",
      }),
    "queue_conflict",
  );
  await f.accounts.startOfficeConsultation(
    who("doc"),
    f.clinic.clinicId,
    f.office.id,
    { confirmStart: true },
  );
  const current = await f.accounts.getClinicQueueSettings(
    who("owner"),
    f.clinic.clinicId,
  );
  await rejects(
    () =>
      f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, {
        ...move,
        expectedRevision: current.revision,
        requestId: "synthetic-current-next-01",
      }),
    "queue_conflict",
  );
  assert.equal(
    (
      await f.accounts.getOfficeAppointment(
        who("owner"),
        f.clinic.clinicId,
        f.office.id,
      )
    ).status,
    "in_consultation",
  );
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), f.patient.id))
      .clinicianInConsultation,
    true,
  );
});
test("arrival policy, absent reservations and revoked membership cannot be used to reorder", async (t) => {
  const f = await present(t);
  let current = await f.accounts.getClinicQueueSettings(
    who("owner"),
    f.clinic.clinicId,
  );
  const move = {
    source: "office",
    appointmentId: f.office.id,
    expectedRevision: current.revision,
    requestId: "synthetic-blocked-next-01",
  };
  await rejects(
    () =>
      f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, move),
    "queue_conflict",
  );
  current = await f.accounts.updateClinicQueueSettings(
    who("owner"),
    f.clinic.clinicId,
    {
      policy: "managed",
      expectedRevision: current.revision,
      requestId: "synthetic-policy-change-02",
    },
  );
  const absentSlot = await f.slot({ startsAt: f.office.endsAt }),
    absent = await f.accounts.bookAppointment(
      who("second"),
      f.input(absentSlot.id),
    );
  await rejects(
    () =>
      f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, {
        source: "patient",
        appointmentId: absent.id,
        expectedRevision: current.revision,
        requestId: "synthetic-absent-next-01",
      }),
    "queue_conflict",
  );
  beforeRun(f, "INSERT INTO clinic_queue_commands", () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(f.clinic.clinicId, f.users.reception.id),
  );
  await rejects(
    () =>
      f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, {
        ...move,
        expectedRevision: current.revision,
        requestId: "synthetic-revoked-next-01",
      }),
    "staff_required",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM clinic_queue_commands").get().n,
    1,
  );
  assert.equal(f.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
});
test("mixed staff queue shares a bounded cursor and includes office patients under the same current role", async (t) => {
  const f = await present(t),
    first = await f.accounts.getStaffClinicQueue(
      who("reception"),
      f.clinic.clinicId,
      { limit: 1 },
    );
  assert.equal(first.appointments.length + first.officeAppointments.length, 1);
  assert.equal(first.appointments[0].appointment.id, f.patient.id);
  assert.equal(first.queue.waiting, 2);
  assert.equal(first.queuePolicy, "arrival");
  const second = await f.accounts.getStaffClinicQueue(
    who("reception"),
    f.clinic.clinicId,
    { limit: 1, after: first.nextAfter },
  );
  assert.equal(second.appointments.length, 0);
  assert.equal(second.officeAppointments[0].id, f.office.id);
  assert.equal(second.officeAppointments[0].contact.phone, "+12025550101");
  assert.equal(second.nextAfter, null);
  const settings = await f.accounts.updateClinicQueueSettings(
    who("owner"),
    f.clinic.clinicId,
    {
      policy: "managed",
      expectedRevision: first.queueRevision,
      requestId: "synthetic-mixed-policy-01",
    },
  );
  await f.accounts.moveClinicQueueNext(who("reception"), f.clinic.clinicId, {
    source: "office",
    appointmentId: f.office.id,
    expectedRevision: settings.revision,
    requestId: "synthetic-mixed-next-01",
  });
  const moved = await f.accounts.getStaffClinicQueue(
    who("reception"),
    f.clinic.clinicId,
    { limit: 1 },
  );
  assert.equal(moved.officeAppointments[0].id, f.office.id);
  assert.equal(moved.officeAppointments[0].canManageConsultation, false);
  assert.equal(moved.appointments.length, 0);
  await rejects(
    () => f.accounts.getStaffClinicQueue(who("patient"), f.clinic.clinicId),
    "staff_required",
  );
});
