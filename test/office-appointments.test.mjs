import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
const contact = { name: "Synthetic walk-in", phone: "+12025550101" };
const command = (slotId, extra = {}) => ({
  slotId,
  contact,
  confirmBooking: true,
  confirmPresent: false,
  requestId: "synthetic-office-request-01",
  ...extra,
});
test("office reserves privately without fake patient account and supports separate advance confirmation/arrival", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    before = f.sqlite.prepare("SELECT count(*) n FROM accounts").get().n;
  const input = command(slot.id, { confirmBooking: false });
  const office = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    input,
  );
  assert.equal(office.source, "office");
  assert.equal(office.bookingConfirmedAt, null);
  assert.equal(office.checkedInAt, null);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM accounts").get().n,
    before,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
  assert.equal(
    (
      await f.accounts.createOfficeAppointment(
        who("reception"),
        f.clinic.clinicId,
        input,
      )
    ).id,
    office.id,
  );
  await rejects(
    () =>
      f.accounts.createOfficeAppointment(who("reception"), f.clinic.clinicId, {
        ...input,
        contact: { ...contact, name: "Changed" },
      }),
    "idempotency_conflict",
  );
  const confirmed = await f.accounts.confirmOfficeAppointmentBooking(
    who("owner"),
    f.clinic.clinicId,
    office.id,
    { confirmBooking: true, requestId: "synthetic-confirm-01" },
  );
  assert.equal(confirmed.status, "scheduled");
  assert.equal(confirmed.bookingConfirmedAt, f.now());
  assert.equal(confirmed.checkedInAt, null);
  await rejects(
    () =>
      f.accounts.confirmOfficeAppointmentArrival(
        who("reception"),
        f.clinic.clinicId,
        office.id,
        { confirmPresent: true, patientPhone: "+12025550999" },
      ),
    "contact_mismatch",
  );
  const arrived = await f.accounts.confirmOfficeAppointmentArrival(
    who("reception"),
    f.clinic.clinicId,
    office.id,
    { confirmPresent: true, patientPhone: contact.phone },
  );
  assert.equal(arrived.status, "checked_in");
  assert.equal(arrived.checkedInAt, f.now());
  await rejects(
    () =>
      f.accounts.rejectOfficeAppointment(
        who("reception"),
        f.clinic.clinicId,
        office.id,
        { confirmPhoneFollowUp: true, requestId: "synthetic-reject-01" },
      ),
    "booking_conflict",
  );
});
test("reviewed replacement retains original phone follow-up history and claims exactly one slot", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    original = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  const input = command(slot.id, {
    confirmPresent: true,
    replacement: {
      source: "patient",
      appointmentId: original.id,
      confirmReplacement: true,
      confirmPhoneFollowUp: true,
    },
  });
  const office = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    input,
  );
  assert.equal(office.source, "walk_in");
  assert.equal(office.status, "checked_in");
  const previous = await f.accounts.getClinicAppointment(
    who("reception"),
    f.clinic.clinicId,
    original.id,
  );
  assert.equal(previous.appointment.status, "cancelled");
  assert.equal(previous.appointment.cancellation.reason, "slot_reassigned");
  assert.equal(previous.patient.phone, "+12025550100");
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
  assert.equal(f.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  await rejects(
    () => f.accounts.bookAppointment(who("second"), f.input(slot.id)),
    "slot_conflict",
  );
});
test("an arrived patient cannot be replaced, and failure after cancellation rolls the whole replacement back", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    original = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  const input = command(slot.id, {
    replacement: {
      source: "patient",
      appointmentId: original.id,
      confirmReplacement: true,
      confirmPhoneFollowUp: true,
    },
  });
  f.sqlite.exec(
    "CREATE TRIGGER reject_office_fixture AFTER INSERT ON office_appointments BEGIN SELECT RAISE(ABORT,'synthetic_failure'); END",
  );
  await assert.rejects(
    () =>
      f.accounts.createOfficeAppointment(
        who("reception"),
        f.clinic.clinicId,
        input,
      ),
    /synthetic_failure/,
  );
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), original.id)).status,
    "scheduled",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM office_appointments").get().n,
    0,
  );
  f.sqlite.exec("DROP TRIGGER reject_office_fixture");
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    original.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  await rejects(
    () =>
      f.accounts.createOfficeAppointment(
        who("reception"),
        f.clinic.clinicId,
        input,
      ),
    "slot_conflict",
  );
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), original.id)).status,
    "checked_in",
  );
});
test("office data requires current clinic membership and rechecks revoked authority before a write", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  for (const uid of ["patient", "second", "doc", "otherOwner"])
    await rejects(
      () =>
        f.accounts.createOfficeAppointment(
          who(uid),
          f.clinic.clinicId,
          command(slot.id),
        ),
      "staff_required",
    );
  beforeRun(f, "INSERT INTO office_appointments", () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(f.clinic.clinicId, f.users.reception.id),
  );
  await rejects(
    () =>
      f.accounts.createOfficeAppointment(
        who("reception"),
        f.clinic.clinicId,
        command(slot.id),
      ),
    "staff_required",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM office_appointments").get().n,
    0,
  );
  const office = await f.accounts.createOfficeAppointment(
    who("owner"),
    f.clinic.clinicId,
    command(slot.id),
  );
  for (const uid of ["patient", "otherOwner", "reception"])
    await rejects(
      () =>
        f.accounts.getOfficeAppointment(who(uid), f.clinic.clinicId, office.id),
      "staff_required",
    );
  const clinician = await f.accounts.getOfficeAppointment(
    who("doc"),
    f.clinic.clinicId,
    office.id,
  );
  assert.equal(clinician.canManageConsultation, true);
  assert.equal(
    (
      await f.accounts.getOfficeAppointment(
        who("owner"),
        f.clinic.clinicId,
        office.id,
      )
    ).canManageConsultation,
    false,
  );
});
test("only assigned doctor handles office consultation and regular/office visits cannot overlap", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    office = await f.accounts.createOfficeAppointment(
      who("reception"),
      f.clinic.clinicId,
      command(slot.id, { confirmPresent: true }),
    );
  for (const uid of ["owner", "reception"])
    await rejects(
      () =>
        f.accounts.startOfficeConsultation(
          who(uid),
          f.clinic.clinicId,
          office.id,
          { confirmStart: true },
        ),
      "practitioner_required",
    );
  const started = await f.accounts.startOfficeConsultation(
    who("doc"),
    f.clinic.clinicId,
    office.id,
    { confirmStart: true },
  );
  assert.equal(started.status, "in_consultation");
  const otherSlot = await f.slot({ startsAt: slot.endsAt }),
    patient = await f.accounts.bookAppointment(
      who("patient"),
      f.input(otherSlot.id),
    );
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    patient.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  await rejects(
    () =>
      f.accounts.startClinicConsultation(
        who("doc"),
        f.clinic.clinicId,
        patient.id,
        { confirmStart: true },
      ),
    "clinician_busy",
  );
  assert.equal(
    (
      await f.accounts.completeOfficeConsultation(
        who("doc"),
        f.clinic.clinicId,
        office.id,
        { confirmComplete: true },
      )
    ).status,
    "completed",
  );
  assert.equal(
    (
      await f.accounts.startClinicConsultation(
        who("doc"),
        f.clinic.clinicId,
        patient.id,
        { confirmStart: true },
      )
    ).appointment.status,
    "in_consultation",
  );
  const thirdSlot = await f.slot({ startsAt: otherSlot.endsAt });
  const third = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    command(thirdSlot.id, {
      requestId: "synthetic-office-request-02",
      confirmPresent: true,
    }),
  );
  await rejects(
    () =>
      f.accounts.startOfficeConsultation(
        who("doc"),
        f.clinic.clinicId,
        third.id,
        { confirmStart: true },
      ),
    "clinician_busy",
  );
});
test("same-intent create race returns the current committed office record", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = command(slot.id),
    prepare = f.database.prepare;
  let intercept = true,
    first;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          first: async () => {
            const row = await bound.first();
            if (
              intercept &&
              sql.startsWith("SELECT id,intent_json FROM office_appointments")
            ) {
              intercept = false;
              first = await f.accounts.createOfficeAppointment(
                who("reception"),
                f.clinic.clinicId,
                input,
              );
            }
            return row;
          },
        };
      },
    };
  };
  const replay = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    input,
  );
  assert.equal(replay.id, first.id);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM office_appointments").get().n,
    1,
  );
});
test("office HTTP routes retain auth, private cache policy and pre-body write limiting", async (t) => {
  const { createApp } = await import("../src/app.mjs");
  const f = await fixture(t),
    slot = await f.slot();
  const app = createApp({
      accounts: f.accounts,
      verifyIdentity: async (uid) => who(uid),
    }),
    url = `https://api.example.invalid/v1/clinics/${f.clinic.clinicId}/office-appointments`;
  const request = (method, body, uid = "reception") =>
    new Request(url, {
      method,
      headers: {
        authorization: "Bearer " + uid,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal((await app(new Request(url))).status, 401);
  assert.equal(
    (await app(request("POST", command(slot.id), "patient"))).status,
    403,
  );
  const created = await app(request("POST", command(slot.id)));
  assert.equal(created.status, 200);
  assert.equal(created.headers.get("cache-control"), "no-store");
  assert.match(created.headers.get("x-robots-tag"), /noindex/);
  const record = await created.json();
  assert.equal(record.contact.phone, contact.phone);
  const detail = await app(
    new Request(url + "/" + record.id, {
      headers: { authorization: "Bearer reception" },
    }),
  );
  assert.equal(detail.status, 200);
  const list = await app(request("GET"));
  assert.equal((await list.json()).appointments.length, 1);
  const held = createApp({
    accounts: f.accounts,
    verifyIdentity: async (uid) => who(uid),
    accountLimiter: async () => false,
  });
  assert.equal(
    (
      await held(
        new Request(url, {
          method: "POST",
          headers: {
            authorization: "Bearer reception",
            "content-type": "application/json",
          },
          body: "broken json",
        }),
      )
    ).status,
    429,
  );
});
test("phone lookup is exact and clinic-scoped; it does not attach a walk-in to a Firebase patient", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    booked = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  const otherSlot = await f.slot({ startsAt: slot.endsAt });
  const office = await f.accounts.createOfficeAppointment(
    who("reception"),
    f.clinic.clinicId,
    command(otherSlot.id, { contact: { ...contact, phone: "+12025550100" } }),
  );
  const result = await f.accounts.lookupClinicBookingsByPhone(
    who("reception"),
    f.clinic.clinicId,
    { phone: "+12025550100" },
  );
  assert.equal(result.appointments[0].appointment.id, booked.id);
  assert.equal(result.officeAppointments[0].id, office.id);
  assert.equal(result.truncated, false);
  assert.equal(
    (await f.accounts.listMyAppointments(who("patient"))).appointments.length,
    1,
  );
  const empty = await f.accounts.lookupClinicBookingsByPhone(
    who("reception"),
    f.clinic.clinicId,
    { phone: "+12025550999" },
  );
  assert.equal(empty.appointments.length + empty.officeAppointments.length, 0);
  for (const uid of ["patient", "otherOwner", "doc"])
    await rejects(
      () =>
        f.accounts.lookupClinicBookingsByPhone(who(uid), f.clinic.clinicId, {
          phone: "+12025550100",
        }),
      "staff_required",
    );
  await rejects(
    () =>
      f.accounts.lookupClinicBookingsByPhone(
        who("reception"),
        f.clinic.clinicId,
        { phone: "+12025550100", clinicId: 999 },
      ),
    "invalid_lookup",
  );
});
