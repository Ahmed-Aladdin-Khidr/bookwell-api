import { d1Accounts } from "../src/features/accounts/d1-accounts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  profile,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
async function setup(t) {
  const f = await fixture(t);
  f.setNow(Date.UTC(2027, 0, 15, 8));
  const slot = await f.slot(),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  return { ...f, slotRecord: slot, appointment };
}
const check = (f) =>
  f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    f.appointment.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
const start = (f) =>
  f.accounts.startClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    f.appointment.id,
    { confirmStart: true },
  );
const complete = (f) =>
  f.accounts.completeClinicConsultation(
    who("doc"),
    f.clinic.clinicId,
    f.appointment.id,
    { confirmComplete: true },
  );
const state = (f) =>
  f.sqlite
    .prepare(
      "SELECT status,consultation_started_at,consultation_completed_at,consulting_practitioner_id FROM appointments WHERE id=?",
    )
    .get(f.appointment.id);
test("only the current assigned practitioner can start/complete after deliberate physical check-in", async (t) => {
  const f = await setup(t);
  await rejects(() => start(f), "consultation_unavailable");
  await check(f);
  for (const uid of ["owner", "reception", "patient", "second"])
    await rejects(
      () =>
        f.accounts.startClinicConsultation(
          who(uid),
          f.clinic.clinicId,
          f.appointment.id,
          { confirmStart: true },
        ),
      uid === "owner" ? "appointment_not_found" : "practitioner_required",
    );
  for (const body of [
    {},
    { confirmStart: false },
    { confirmStart: true, status: "in_consultation" },
    { confirmStart: true, doctorId: f.users.doc.id },
    { confirmStart: true, notes: "PRIVATE" },
  ])
    await rejects(
      () =>
        f.accounts.startClinicConsultation(
          who("doc"),
          f.clinic.clinicId,
          f.appointment.id,
          body,
        ),
      "invalid_consultation",
    );
  const started = await start(f);
  assert.equal(started.appointment.status, "in_consultation");
  assert.equal(started.patient.email, "patient@example.invalid");
  assert.equal(state(f).consulting_practitioner_id, f.users.doc.id);
  for (const uid of ["owner", "reception", "patient"])
    await assert.rejects(
      () =>
        f.accounts.completeClinicConsultation(
          who(uid),
          f.clinic.clinicId,
          f.appointment.id,
          { confirmComplete: true },
        ),
      (error) => [403, 404].includes(error.status),
    );
  await complete(f);
  assert.equal(state(f).status, "completed");
  assert.equal("consulting_practitioner_id" in started, false);
  assert.equal("consultation_started_at" in started.appointment, false);
});
test("retries retain first timestamps and cannot move completed consultation backwards", async (t) => {
  const f = await setup(t);
  await check(f);
  await start(f);
  const first = state(f).consultation_started_at;
  f.setNow(f.now() + 5000);
  await start(f);
  assert.equal(state(f).consultation_started_at, first);
  await complete(f);
  const completed = state(f).consultation_completed_at;
  f.setNow(f.now() + 5000);
  await complete(f);
  assert.equal(state(f).consultation_completed_at, completed);
  assert.equal((await start(f)).appointment.status, "completed");
  assert.equal(state(f).consultation_started_at, first);
  assert.throws(
    () =>
      f.sqlite
        .prepare("UPDATE appointments SET consultation_started_at=? WHERE id=?")
        .run(first + 1, f.appointment.id),
    /consultation_transition_conflict/,
  );
  assert.throws(
    () =>
      f.sqlite
        .prepare(
          "UPDATE appointments SET consultation_completed_at=NULL WHERE id=?",
        )
        .run(f.appointment.id),
    /consultation_transition_conflict/,
  );
  assert.throws(
    () =>
      f.sqlite
        .prepare("UPDATE appointments SET status='checked_in' WHERE id=?")
        .run(f.appointment.id),
    /consultation_transition_conflict/,
  );
});
test("racing starts across clinics have one winner and completing it releases the clinician", async (t) => {
  const f = await setup(t);
  await check(f);
  const other = await f.accounts.createClinic(who(), {
    name: "Other synthetic clinic",
    timezone: "Africa/Cairo",
    requestId: "synthetic-other-clinic",
  });
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,'practitioner',0)",
    )
    .run(other.clinicId, f.users.doc.id);
  await f.accounts.updateClinicDirectorySettings(who(), other.clinicId, {
    published: true,
    profile,
    confirmPublic: true,
  });
  const slot = await f.accounts.createSlot(who(), other.clinicId, {
    practitionerId: f.users.doc.id,
    publicName: "Synthetic clinician",
    publicNameAr: "",
    startsAt: f.now() + 7200000,
    durationMinutes: 30,
    kind: "clinic",
    confirmPublic: true,
    requestId: "synthetic-other-slot",
  });
  const appointment = await f.accounts.bookAppointment(
    who("second"),
    f.input(slot.id),
  );
  await f.accounts.confirmAppointmentCheckIn(
    who(),
    other.clinicId,
    appointment.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  const second = () =>
    f.accounts.startClinicConsultation(
      who("doc"),
      other.clinicId,
      appointment.id,
      { confirmStart: true },
    );
  const result = await Promise.allSettled([start(f), second()]);
  assert.equal(result.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    result.find((x) => x.status === "rejected").reason.code,
    "clinician_busy",
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM appointments WHERE status='in_consultation'",
      )
      .get().n,
    1,
  );
  const winner = result[0].status === "fulfilled" ? f.appointment : appointment,
    loser = result[0].status === "fulfilled" ? appointment : f.appointment;
  await f.accounts.completeClinicConsultation(
    who("doc"),
    winner.clinic.clinicId,
    winner.id,
    { confirmComplete: true },
  );
  assert.equal(
    (
      await f.accounts.startClinicConsultation(
        who("doc"),
        loser.clinic.clinicId,
        loser.id,
        { confirmStart: true },
      )
    ).appointment.status,
    "in_consultation",
  );
});
test("database constraint also rejects a second direct active consultation for the same clinician", async (t) => {
  const f = await setup(t);
  await check(f);
  await start(f);
  const slot = await f.slot({ startsAt: f.now() + 7200000 }),
    b = await f.accounts.bookAppointment(who("second"), f.input(slot.id));
  await f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    f.clinic.clinicId,
    b.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
  assert.throws(
    () =>
      f.sqlite
        .prepare(
          "UPDATE appointments SET status='in_consultation',consultation_started_at=?,consulting_practitioner_id=? WHERE id=?",
        )
        .run(f.now(), f.users.doc.id, b.id),
    /UNIQUE constraint failed/,
  );
  assert.equal(
    (await f.accounts.getMyAppointment(who("second"), b.id)).status,
    "checked_in",
  );
});
test("start rejects other clinic-local days and video; completion survives midnight for an active session", async (t) => {
  const f = await setup(t);
  await check(f);
  f.setNow(f.now() + 86400000);
  await rejects(() => start(f), "consultation_unavailable");
  f.setNow(f.now() - 86400000);
  await start(f);
  f.setNow(f.now() + 86400000);
  await complete(f);
  assert.equal(state(f).status, "completed");
  const v = await setup(t);
  const videoSlot = await v.slot({
      kind: "video",
      startsAt: v.now() + 7200000,
    }),
    video = await v.accounts.bookAppointment(
      who("second"),
      v.input(videoSlot.id),
    );
  await rejects(
    () =>
      v.accounts.startClinicConsultation(
        who("doc"),
        v.clinic.clinicId,
        video.id,
        { confirmStart: true },
      ),
    "consultation_unavailable",
  );
});
for (const transition of ["start", "complete"])
  for (const reason of [
    "actor_removed",
    "patient_deleted",
    "assignment_changed",
  ])
    test(`${transition} atomically rechecks ${reason}`, async (t) => {
      const f = await setup(t);
      await check(f);
      if (transition === "complete") await start(f);
      const prefix =
        transition === "start"
          ? "UPDATE appointments AS a SET status='in_consultation'"
          : "UPDATE appointments AS a SET status='completed'";
      beforeRun(f, prefix, async () => {
        if (reason === "actor_removed")
          f.sqlite
            .prepare(
              "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
            )
            .run(f.clinic.clinicId, f.users.doc.id);
        if (reason === "patient_deleted")
          f.sqlite
            .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
            .run(await identityHash("patient"));
        if (reason === "assignment_changed")
          f.sqlite
            .prepare(
              "UPDATE appointment_slots SET practitioner_id=?,practitioner_identity_hash=? WHERE id=?",
            )
            .run(
              f.users.owner.id,
              await identityHash("owner"),
              f.slotRecord.id,
            );
      });
      await assert.rejects(
        () => (transition === "start" ? start(f) : complete(f)),
        (error) => [403, 404, 409].includes(error.status),
      );
      const row = state(f);
      assert.equal(
        row.status,
        transition === "start" ? "checked_in" : "in_consultation",
      );
      assert.equal(
        transition === "start"
          ? row.consultation_started_at
          : row.consultation_completed_at,
        null,
      );
    });
test("patient cancellation racing start wins without reopening or fabricating consultation timestamps", async (t) => {
  const f = await setup(t);
  await check(f);
  beforeRun(f, "UPDATE appointments AS a SET status='in_consultation'", () =>
    f.accounts.cancelMyAppointment(who("patient"), f.appointment.id),
  );
  await rejects(() => start(f), "consultation_conflict");
  assert.equal(state(f).status, "cancelled");
  assert.equal(state(f).consultation_started_at, null);
});

test("owner offboarding waits for an active consultation to finish and then succeeds", async (t) => {
  const f = await setup(t);
  await check(f);
  await start(f);
  const withInvites = d1Accounts(f.database, {
    invitationKey: "s".repeat(43),
    now: f.now,
  });
  const pending = await withInvites.createInvitation(who(), f.clinic.clinicId, {
    email: "doc@example.invalid",
    role: "practitioner",
    requestId: "synthetic-offboard-pending",
  });
  await rejects(
    () => f.accounts.removeStaff(who(), f.clinic.clinicId, f.users.doc.id),
    "consultation_active",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM staff_invitations WHERE id=?")
      .get(pending.invitation.id).status,
    "pending",
  );
  assert.ok(
    f.sqlite
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.doc.id),
  );
  await complete(f);
  assert.deepEqual(
    await f.accounts.removeStaff(who(), f.clinic.clinicId, f.users.doc.id),
    { done: true },
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.doc.id),
    undefined,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM staff_invitations WHERE id=?")
      .get(pending.invitation.id).status,
    "revoked",
  );
});
test("a backwards clock cannot commit consultation timestamps out of sequence", async (t) => {
  const f = await setup(t);
  await check(f);
  const checked = f.now();
  f.setNow(checked - 1);
  await assert.rejects(() => start(f));
  assert.equal(state(f).consultation_started_at, null);
  f.setNow(checked + 1000);
  await start(f);
  f.setNow(checked);
  await assert.rejects(() => complete(f));
  assert.equal(state(f).status, "in_consultation");
  assert.equal(state(f).consultation_completed_at, null);
});

test("invitation acceptance cannot demote a clinician racing into an active consultation", async (t) => {
  const f = await setup(t);
  await check(f);
  const accounts = d1Accounts(f.database, {
    invitationKey: "s".repeat(43),
    now: f.now,
  });
  const invite = await accounts.createInvitation(who(), f.clinic.clinicId, {
    email: "doc@example.invalid",
    role: "receptionist",
    requestId: "synthetic-active-role-change",
  });
  beforeRun(
    f,
    "INSERT INTO clinic_memberships (clinic_id,account_id,role,is_owner) SELECT",
    () => start(f),
  );
  await rejects(
    () => accounts.acceptInvitation(who("doc"), { token: invite.token }),
    "consultation_active",
  );
  assert.equal(state(f).status, "in_consultation");
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.doc.id).role,
    "practitioner",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM staff_invitations WHERE id=?")
      .get(invite.invitation.id).status,
    "pending",
  );
  await complete(f);
  const membership = await accounts.acceptInvitation(who("doc"), {
    token: invite.token,
  });
  assert.equal(membership.role, "receptionist");
});

test("server-computed consultation capability distinguishes assignment from ownership and never enters patient/public data", async (t) => {
  const f = await setup(t),
    from = f.appointment.startsAt - 1,
    until = f.appointment.endsAt + 1;
  const own = await f.accounts.getClinicAppointments(
    who("doc"),
    f.clinic.clinicId,
    { from, until },
  );
  assert.equal(own.appointments[0].canManageConsultation, true);
  for (const uid of ["owner", "reception"])
    assert.equal(
      (
        await f.accounts.getClinicAppointments(who(uid), f.clinic.clinicId, {
          from,
          until,
        })
      ).appointments[0].canManageConsultation,
      false,
    );
  const patient = await f.accounts.getMyAppointment(
    who("patient"),
    f.appointment.id,
  );
  assert.equal("canManageConsultation" in patient, false);
  assert.equal(JSON.stringify(own).includes("assigned_practitioner_id"), false);
  const ownerSlot = await f.slot({
      practitionerId: f.users.owner.id,
      startsAt: f.now() + 7200000,
    }),
    ownerAppointment = await f.accounts.bookAppointment(
      who("second"),
      f.input(ownerSlot.id),
    );
  const ownerPage = await f.accounts.getClinicAppointments(
    who(),
    f.clinic.clinicId,
    { from, until: ownerAppointment.endsAt + 1 },
  );
  assert.deepEqual(
    ownerPage.appointments.map((row) => row.canManageConsultation),
    [false, true],
  );
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(f.clinic.clinicId, f.users.doc.id);
  assert.equal(
    (
      await f.accounts.getClinicAppointments(who(), f.clinic.clinicId, {
        from,
        until,
      })
    ).appointments[0].canManageConsultation,
    false,
  );
});
