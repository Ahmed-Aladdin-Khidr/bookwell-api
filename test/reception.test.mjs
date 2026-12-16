import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
async function booked(t, extra = {}) {
  const f = await fixture(t),
    slot = await f.slot(extra),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  return { ...f, slotRecord: slot, appointment };
}
const range = (f) => ({
  from: f.appointment.startsAt - 1,
  until: f.appointment.startsAt + 86400000,
});
test("patient arrival requires explicit presence and ownership and never performs staff check-in", async (t) => {
  const f = await booked(t),
    id = f.appointment.id;
  for (const input of [
    {},
    { confirmPresent: false },
    { confirmPresent: true, status: "checked_in" },
    { confirmPresent: true, patientId: f.users.patient.id },
  ])
    await rejects(
      () => f.accounts.requestAppointmentArrival(who("patient"), id, input),
      "invalid_arrival",
    );
  for (const uid of ["owner", "doc", "reception", "second"])
    await rejects(
      () =>
        f.accounts.requestAppointmentArrival(who(uid), id, {
          confirmPresent: true,
        }),
      "appointment_not_found",
    );
  const arrived = await f.accounts.requestAppointmentArrival(
    who("patient"),
    id,
    { confirmPresent: true },
  );
  assert.equal(arrived.status, "scheduled");
  assert.equal(arrived.arrivalRequestedAt, f.now());
  assert.equal(arrived.checkedInAt, null);
  f.setNow(f.now() + 5000);
  const retry = await f.accounts.requestAppointmentArrival(who("patient"), id, {
    confirmPresent: true,
  });
  assert.equal(retry.arrivalRequestedAt, arrived.arrivalRequestedAt);
  assert.doesNotMatch(
    JSON.stringify(arrived),
    /patientEmail|patientId|firebase|PRIVATE patient|patient@example/,
  );
});
test("private clinic schedule scopes contacts to reception, owners and the assigned clinician only", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId;
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(?,?,'practitioner',0)",
    )
    .run(cid, f.users.second.id);
  const second = await f.slot({
    practitionerId: f.users.second.id,
    startsAt: f.appointment.endsAt + 3600000,
  });
  await f.accounts.bookAppointment(who("otherOwner"), f.input(second.id));
  for (const uid of ["owner", "reception"])
    assert.equal(
      (await f.accounts.getClinicAppointments(who(uid), cid, range(f)))
        .appointments.length,
      2,
    );
  const doctor = await f.accounts.getClinicAppointments(
    who("doc"),
    cid,
    range(f),
  );
  assert.equal(doctor.appointments.length, 1);
  assert.equal(doctor.appointments[0].appointment.id, f.appointment.id);
  assert.deepEqual(doctor.appointments[0].patient, {
    name: "Synthetic patient",
    email: "patient@example.invalid",
    phone: "+12025550100",
  });
  assert.equal(
    (await f.accounts.getClinicAppointments(who("second"), cid, range(f)))
      .appointments.length,
    1,
  );
  for (const uid of ["patient", "otherOwner"])
    await rejects(
      () => f.accounts.getClinicAppointments(who(uid), cid, range(f)),
      "staff_required",
    );
  assert.deepEqual(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots,
    [],
  );
});
test("reception confirms physical presence independently and repeated check-in keeps the first timestamp", async (t) => {
  const f = await booked(t),
    id = f.appointment.id,
    cid = f.clinic.clinicId;
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(who("reception"), cid, id, {
        confirmPresent: false,
      }),
    "invalid_check_in",
  );
  for (const uid of ["patient", "doc", "second"])
    await rejects(
      () =>
        f.accounts.confirmAppointmentCheckIn(who(uid), cid, id, {
          confirmPresent: true, patientPhone: "+12025550100",
        }),
      "staff_required",
    );
  const checked = await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    cid,
    id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  assert.equal(checked.appointment.status, "checked_in");
  assert.equal(checked.appointment.arrivalRequestedAt, null);
  assert.equal(checked.appointment.checkedInAt, f.now());
  f.setNow(f.now() + 1000);
  const repeat = await f.accounts.confirmAppointmentCheckIn(who(), cid, id, {
    confirmPresent: true, patientPhone: "+12025550100",
  });
  assert.equal(repeat.appointment.checkedInAt, checked.appointment.checkedInAt);
  const patient = await f.accounts.getMyAppointment(who("patient"), id);
  assert.equal(patient.status, "checked_in");
  assert.equal(patient.checkedInAt, checked.appointment.checkedInAt);
  assert.ok(!("patient" in patient));
});
test("arrival/check-in reject other clinic-local days, video and unavailable practitioners", async (t) => {
  for (const state of ["previous-day", "next-day", "video", "offboard"]) {
    const f = await booked(t, state === "video" ? { kind: "video" } : {}),
      cid = f.clinic.clinicId,
      id = f.appointment.id;
    if (state === "previous-day") f.setNow(f.appointment.startsAt - 86400000);
    if (state === "next-day") f.setNow(f.appointment.startsAt + 86400000);
    if (state === "offboard")
      f.sqlite
        .prepare(
          "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
        )
        .run(cid, f.users.doc.id);
    await rejects(
      () =>
        f.accounts.requestAppointmentArrival(who("patient"), id, {
          confirmPresent: true,
        }),
      "arrival_unavailable",
    );
    await rejects(
      () =>
        f.accounts.confirmAppointmentCheckIn(who("reception"), cid, id, {
          confirmPresent: true, patientPhone: "+12025550100",
        }),
      "check_in_unavailable",
    );
    assert.equal(
      (await f.accounts.getMyAppointment(who("patient"), id)).checkedInAt,
      null,
    );
  }
});
test("a patient cancellation racing reception cannot be overwritten or reclaim another booking", async (t) => {
  const f = await booked(t),
    id = f.appointment.id,
    cid = f.clinic.clinicId;
  beforeRun(f, "UPDATE appointments AS a", () =>
    f.accounts.cancelMyAppointment(who("patient"), id),
  );
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(who("reception"), cid, id, {
        confirmPresent: true, patientPhone: "+12025550100",
      }),
    "check_in_conflict",
  );
  const appointment = await f.accounts.getMyAppointment(who("patient"), id);
  assert.equal(appointment.status, "cancelled");
  assert.equal(appointment.checkedInAt, null);
});
test("reception offboarding is rechecked inside the check-in write", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId;
  beforeRun(f, "UPDATE appointments AS a", () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(cid, f.users.reception.id),
  );
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        cid,
        f.appointment.id,
        { confirmPresent: true, patientPhone: "+12025550100" },
      ),
    "staff_required",
  );
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), f.appointment.id))
      .status,
    "scheduled",
  );
});
test("revoked patient identities cannot arrive or have their contact details returned to staff", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId;
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash) VALUES(?)")
    .run(await identityHash("patient"));
  await rejects(
    () =>
      f.accounts.requestAppointmentArrival(who("patient"), f.appointment.id, {
        confirmPresent: true,
      }),
    "identity_revoked",
  );
  assert.deepEqual(
    (await f.accounts.getClinicAppointments(who("reception"), cid, range(f)))
      .appointments,
    [],
  );
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        cid,
        f.appointment.id,
        { confirmPresent: true, patientPhone: "+12025550100" },
      ),
    "appointment_not_found",
  );
});
test("staff pagination is chronological, bounded and rejects identity-bearing query input", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId;
  const second = await f.slot({ startsAt: f.appointment.endsAt + 3600000 });
  await f.accounts.bookAppointment(who("patient"), f.input(second.id));
  const first = await f.accounts.getClinicAppointments(who("reception"), cid, {
    ...range(f),
    limit: 1,
  });
  assert.equal(first.appointments[0].appointment.id, f.appointment.id);
  assert.ok(first.nextAfter);
  const next = await f.accounts.getClinicAppointments(who("reception"), cid, {
    ...range(f),
    limit: 1,
    after: first.nextAfter,
  });
  assert.equal(next.appointments.length, 1);
  assert.notEqual(next.appointments[0].appointment.id, f.appointment.id);
  assert.equal(next.nextAfter, null);
  for (const extra of [
    { limit: 51 },
    { from: 0 },
    { until: f.appointment.startsAt + 8 * 86400000 },
    { patientId: 1 },
    { after: "https://private.invalid" },
    { from: true },
  ])
    await rejects(
      () =>
        f.accounts.getClinicAppointments(who("reception"), cid, {
          ...range(f),
          ...extra,
        }),
      "invalid_pagination",
    );
});
test("private HTTP arrival/check-in routes retain auth, body, CORS and no-store guards", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId,
    id = f.appointment.id,
    app = createApp({
      accounts: f.accounts,
      verifyIdentity: async (token) => who(token),
    });
  const call = (path, uid, body, method = "POST") =>
    app(
      new Request("https://api.booking.aladdinpop.com/v1" + path, {
        method,
        headers: {
          origin: "https://booking.aladdinpop.com",
          ...(uid ? { authorization: "Bearer " + uid } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  const path = `/me/appointments/${id}/arrival`;
  assert.equal((await call(path, null, { confirmPresent: true })).status, 401);
  assert.equal(
    (await call(path + "?patientId=1", "patient", { confirmPresent: true }))
      .status,
    400,
  );
  const response = await call(path, "patient", { confirmPresent: true });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "scheduled");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    "https://booking.aladdinpop.com",
  );
  const checked = await call(
    `/clinics/${cid}/appointments/${id}/check-in`,
    "reception",
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  assert.equal(checked.status, 200);
  assert.equal((await checked.json()).appointment.status, "checked_in");
  assert.equal((await call(path, "patient", null, "GET")).status, 405);
});

test("a clinic owner cannot confirm an appointment from another workspace", async (t) => {
  const f = await booked(t),
    other = await f.accounts.createClinic(who("otherOwner"), {
      name: "Other private clinic",
      timezone: "Africa/Cairo",
      requestId: "synthetic-other-clinic-request",
    });
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("otherOwner"),
        other.clinicId,
        f.appointment.id,
        { confirmPresent: true, patientPhone: "+12025550100" },
      ),
    "appointment_not_found",
  );
  assert.deepEqual(
    (
      await f.accounts.getClinicAppointments(
        who("otherOwner"),
        other.clinicId,
        range(f),
      )
    ).appointments,
    [],
  );
});
test("practitioner revocation during check-in cannot create a confirmed arrival", async (t) => {
  const f = await booked(t),
    cid = f.clinic.clinicId;
  beforeRun(f, "UPDATE appointments AS a", () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(cid, f.users.doc.id),
  );
  await rejects(
    () =>
      f.accounts.confirmAppointmentCheckIn(
        who("reception"),
        cid,
        f.appointment.id,
        { confirmPresent: true, patientPhone: "+12025550100" },
      ),
    "check_in_conflict",
  );
  const stored = f.sqlite
    .prepare("SELECT status,checked_in_at FROM appointments WHERE id=?")
    .get(f.appointment.id);
  assert.equal(stored.status, "scheduled");
  assert.equal(stored.checked_in_at, null);
});
test("a patient revoked between arrival read and write cannot record a timestamp", async (t) => {
  const f = await booked(t);
  beforeRun(f, "UPDATE appointments AS a", async () =>
    f.sqlite
      .prepare("INSERT INTO deleted_identities(identity_hash) VALUES(?)")
      .run(await identityHash("patient")),
  );
  await rejects(
    () =>
      f.accounts.requestAppointmentArrival(who("patient"), f.appointment.id, {
        confirmPresent: true,
      }),
    "identity_revoked",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT arrival_requested_at FROM appointments WHERE id=?")
      .get(f.appointment.id).arrival_requested_at,
    null,
  );
});
test("owner demotion after schedule query discards already-read private contact rows", async (t) => {
  const f = await booked(t),
    prepare = f.database.prepare;
  let changed = false;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.includes("COALESCE(a.patient_contact_name,patient.name) AS patient_name")) return statement;
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          all: async () => {
            const result = await bound.all();
            if (!changed) {
              changed = true;
              f.sqlite
                .prepare(
                  "UPDATE clinic_memberships SET is_owner=0 WHERE clinic_id=? AND account_id=?",
                )
                .run(f.clinic.clinicId, f.users.owner.id);
            }
            return result;
          },
        };
      },
    };
  };
  await rejects(
    () => f.accounts.getClinicAppointments(who(), f.clinic.clinicId, range(f)),
    "staff_required",
  );
  assert.equal(changed, true);
});
