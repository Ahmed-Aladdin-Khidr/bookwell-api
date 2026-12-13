import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who } from "./support/appointment-fixture.mjs";
test("video staff projection advertises only the assigned active clinician capability, never administrative ownership", async (t) => {
  const f = await fixture(t),
    slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  assert.equal(
    (
      await f.accounts.getClinicAppointment(
        who("doc"),
        f.clinic.clinicId,
        appointment.id,
      )
    ).canManageConsultation,
    true,
  );
  assert.equal(
    (
      await f.accounts.getClinicAppointment(
        who("owner"),
        f.clinic.clinicId,
        appointment.id,
      )
    ).canManageConsultation,
    false,
  );
  assert.equal(
    (
      await f.accounts.getClinicAppointment(
        who("reception"),
        f.clinic.clinicId,
        appointment.id,
      )
    ).canManageConsultation,
    false,
  );
  f.sqlite
    .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
    .run(f.users.owner.id, slot.id);
  assert.equal(
    (
      await f.accounts.getClinicAppointment(
        who("owner"),
        f.clinic.clinicId,
        appointment.id,
      )
    ).canManageConsultation,
    true,
  );
  await assert.rejects(
    () =>
      f.accounts.getClinicAppointment(
        who("doc"),
        f.clinic.clinicId,
        appointment.id,
      ),
    (error) => error.code === "appointment_not_found",
  );
});

test("only an authorized participant receives the explicit no-call state", async (t) => {
  const f = await fixture(t),
    slot = await f.slot({ kind: "video" }),
    appointment = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  await assert.rejects(
    () => f.accounts.getMyVideoConsultation(who("patient"), appointment.id),
    (error) => error.code === "video_not_requested",
  );
  await assert.rejects(
    () =>
      f.accounts.getClinicVideoConsultation(
        who("doc"),
        f.clinic.clinicId,
        appointment.id,
      ),
    (error) => error.code === "video_not_requested",
  );
  for (const uid of ["owner", "reception", "second"])
    await assert.rejects(
      () =>
        f.accounts.getClinicVideoConsultation(
          who(uid),
          f.clinic.clinicId,
          appointment.id,
        ),
      (error) => error.code === "video_not_found",
    );
});
