import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who, rejects } from "./support/appointment-fixture.mjs";
test("reviewed booking contact survives account edits and stays outside public/patient projection", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  const input = f.input(slot.id, {
    patientName: "Reviewed Name",
    patientPhone: "+12025550123",
  });
  const booking = await f.accounts.bookAppointment(who("patient"), input);
  f.sqlite
    .prepare("UPDATE accounts SET name=?,phone=? WHERE id=?")
    .run("Later account name", "+12025550999", f.users.patient.id);
  const staff = await f.accounts.getClinicAppointment(
    who("reception"),
    f.clinic.clinicId,
    booking.id,
  );
  assert.equal(staff.patient.name, "Reviewed Name");
  assert.equal(staff.patient.phone, "+12025550123");
  const own = await f.accounts.getMyAppointment(who("patient"), booking.id);
  assert.equal(JSON.stringify(own).includes("Reviewed Name"), false);
  assert.equal(JSON.stringify(own).includes("+12025550123"), false);
  assert.equal(
    (await f.accounts.bookAppointment(who("patient"), input)).id,
    booking.id,
  );
  await rejects(
    () =>
      f.accounts.bookAppointment(who("patient"), {
        ...input,
        patientPhone: "+12025550124",
      }),
    "idempotency_conflict",
  );
  await rejects(
    () =>
      f.accounts.bookAppointment(who("patient"), {
        ...input,
        patientName: "Different Name",
      }),
    "idempotency_conflict",
  );
  assert.equal(f.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
});
test("office arrival requires matching reviewed phone and confirms presence without a prior patient request", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    booking = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.setNow(slot.startsAt);
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        f.clinic.clinicId,
        booking.id,
        { confirmPresent: true, patientPhone: "+12025550999" },
      ),
    "contact_mismatch",
  );
  const present = await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    booking.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  assert.equal(present.appointment.status, "checked_in");
  assert.equal(present.appointment.arrivalRequestedAt, null);
  const row = f.sqlite
    .prepare(
      "SELECT booking_confirmed_at,booking_confirmed_by FROM appointments WHERE id=?",
    )
    .get(booking.id);
  assert.equal(row.booking_confirmed_at, f.now());
  assert.equal(row.booking_confirmed_by, f.users.reception.id);
  await rejects(
    () =>
      f.accounts.getClinicAppointment(
        who("second"),
        f.clinic.clinicId,
        booking.id,
      ),
    "staff_required",
  );
});
test("missing name or phone cannot reserve a slot", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  for (const field of ["patientName", "patientPhone"]) {
    const input = f.input(slot.id);
    delete input[field];
    await rejects(
      () => f.accounts.bookAppointment(who("patient"), input),
      "invalid_appointment",
    );
  }
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM appointments").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
test("advance confirmation reserves without faking presence; explicit clinic rejection retains phone follow-up history", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    booking = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  const confirm = {
    confirmBooking: true,
    requestId: "synthetic-confirmation-01",
  };
  for (const uid of ["patient", "second", "doc"])
    await rejects(
      () =>
        f.accounts.confirmClinicAppointmentBooking(
          who(uid),
          f.clinic.clinicId,
          booking.id,
          confirm,
        ),
      "staff_required",
    );
  const ahead = await f.accounts.confirmClinicAppointmentBooking(
    who("reception"),
    f.clinic.clinicId,
    booking.id,
    confirm,
  );
  assert.equal(ahead.appointment.status, "scheduled");
  assert.equal(ahead.appointment.checkedInAt, null);
  assert.equal(ahead.appointment.bookingConfirmedAt, f.now());
  const reject = {
    confirmPhoneFollowUp: true,
    requestId: "synthetic-rejection-01",
  };
  await rejects(
    () =>
      f.accounts.rejectClinicAppointmentBooking(
        who("reception"),
        f.clinic.clinicId,
        booking.id,
        { ...reject, confirmPhoneFollowUp: false },
      ),
    "invalid_rejection",
  );
  const rejected = await f.accounts.rejectClinicAppointmentBooking(
    who("owner"),
    f.clinic.clinicId,
    booking.id,
    reject,
  );
  assert.equal(rejected.appointment.status, "cancelled");
  assert.equal(rejected.patient.phone, "+12025550100");
  assert.deepEqual(rejected.appointment.cancellation, {
    reason: "clinic_rejected",
    at: f.now(),
    phoneFollowUpRequired: true,
  });
  assert.equal(
    f.sqlite
      .prepare("SELECT count(*) n FROM appointments WHERE id=?")
      .get(booking.id).n,
    1,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
test("office may capture missing legacy contact at arrival without changing a global account", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    record = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  f.sqlite
    .prepare(
      "UPDATE appointments SET patient_contact_name=NULL,patient_contact_phone=NULL WHERE id=?",
    )
    .run(record.id);
  f.sqlite
    .prepare("UPDATE accounts SET name='',phone='' WHERE id=?")
    .run(f.users.patient.id);
  const input = { confirmPresent: true, patientPhone: "+12025550125" };
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        f.clinic.clinicId,
        record.id,
        input,
      ),
    "invalid_check_in",
  );
  const checked = await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    record.id,
    { ...input, patientName: "Legacy Desk Name" },
  );
  assert.equal(checked.appointment.status, "checked_in");
  assert.equal(checked.patient.name, "Legacy Desk Name");
  assert.equal(checked.patient.phone, input.patientPhone);
  const global = f.sqlite
    .prepare("SELECT name,phone FROM accounts WHERE id=?")
    .get(f.users.patient.id);
  assert.equal(global.name, "");
  assert.equal(global.phone, "");
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        f.clinic.clinicId,
        record.id,
        { ...input, patientPhone: "+12025550126" },
      ),
    "contact_mismatch",
  );
});
for (const oldPhone of ["+1 (202) 555-0100", "01012345678"])
  test(
    "clinic arrival captures canonical contact from legacy " + oldPhone,
    async (t) => {
      const f = await fixture(t),
        slot = await f.slot(),
        record = await f.accounts.bookAppointment(
          who("patient"),
          f.input(slot.id),
        );
      f.sqlite
        .prepare(
          "UPDATE appointments SET patient_contact_name=NULL,patient_contact_phone=NULL WHERE id=?",
        )
        .run(record.id);
      f.sqlite
        .prepare("UPDATE accounts SET phone=? WHERE id=?")
        .run(oldPhone, f.users.patient.id);
      if (oldPhone.startsWith("+"))
        await rejects(
          () =>
            f.accounts.confirmAppointmentCheckIn(
              who("reception"),
              f.clinic.clinicId,
              record.id,
              { confirmPresent: true, patientPhone: "+12025550999" },
            ),
          "contact_mismatch",
        );
      const phone = oldPhone.startsWith("+") ? "+12025550100" : "+201012345678";
      const arrived = await f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        f.clinic.clinicId,
        record.id,
        { confirmPresent: true, patientPhone: phone },
      );
      assert.equal(arrived.patient.phone, phone);
      assert.equal(arrived.appointment.status, "checked_in");
      assert.equal(
        f.sqlite
          .prepare("SELECT phone FROM accounts WHERE id=?")
          .get(f.users.patient.id).phone,
        oldPhone,
      );
    },
  );
