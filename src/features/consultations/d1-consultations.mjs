import validateStart from "@aladdin/bookwell-contract/validators/consultation-start";
import validateComplete from "@aladdin/bookwell-contract/validators/consultation-complete";
import { ApiFailure } from "../../errors.mjs";
import { activePractitioner } from "../appointments/appointment-projection.mjs";
import {
  staffColumns,
  staffJoin,
  projectStaffAppointment,
} from "../reception/staff-appointment-projection.mjs";
import { isAppointmentDay } from "../reception/clinic-day.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const clinicalScope =
  "EXISTS(SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND actor.role IN ('practitioner','dentist')) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash)";
const assignment = `EXISTS(SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND s.practitioner_id=? AND ${activePractitioner})`;
export function d1Consultations(
  database,
  { readUser, assertActive, now = Date.now },
) {
  async function practitioner(identity, clinicId) {
    if (!Number.isSafeInteger(clinicId) || clinicId < 1)
      throw new ApiFailure("invalid_clinic", 400);
    const user = await readUser(identity),
      hash = await assertActive(identity);
    const role = await database
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=? AND role IN ('practitioner','dentist')",
      )
      .bind(clinicId, user.id)
      .first();
    if (!role) throw new ApiFailure("practitioner_required", 403);
    return { id: user.id, hash, role: role.role };
  }
  async function owned(identity, clinicId, id) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new ApiFailure("appointment_not_found", 404);
    const actor = await practitioner(identity, clinicId);
    const row = await database
      .prepare(
        `SELECT ${staffColumns},a.consultation_started_at,a.consultation_completed_at,a.consulting_practitioner_id ${staffJoin} WHERE a.id=? AND a.clinic_id=? AND s.practitioner_id=? AND ${clinicalScope} AND ${activePractitioner}`,
      )
      .bind(id, clinicId, actor.id, actor.id, actor.hash)
      .first();
    await practitioner(identity, clinicId);
    if (!row) throw new ApiFailure("appointment_not_found", 404);
    return { actor, row, record: projectStaffAppointment(row, actor) };
  }
  return {
    async startClinicConsultation(identity, clinicId, id, input) {
      if (!validateStart(input))
        throw new ApiFailure("invalid_consultation", 400);
      const current = await owned(identity, clinicId, id),
        { actor, record, row } = current;
      if (record.appointment.kind !== "clinic")
        throw new ApiFailure("consultation_unavailable", 409);
      if (
        row.consulting_practitioner_id === actor.id &&
        ["in_consultation", "completed"].includes(row.status)
      )
        return record;
      const stamp = now(),
        appointment = record.appointment;
      if (
        appointment.status !== "checked_in" ||
        appointment.checkedInAt == null ||
        !isAppointmentDay(
          stamp,
          appointment.startsAt,
          appointment.clinic.timezone,
        )
      )
        throw new ApiFailure("consultation_unavailable", 409);
      try {
        await database
          .prepare(
            `UPDATE appointments AS a SET status='in_consultation',consultation_started_at=COALESCE(consultation_started_at,?),consulting_practitioner_id=? WHERE a.id=? AND a.clinic_id=? AND a.kind='clinic' AND a.status='checked_in' AND a.checked_in_at IS NOT NULL AND a.starts_at=? AND json_extract(a.clinic_snapshot,'$.timezone')=? AND ${clinicalScope} AND ${assignment} AND NOT EXISTS(SELECT 1 FROM appointments busy WHERE busy.consulting_practitioner_id=? AND busy.status='in_consultation')`,
          )
          .bind(
            stamp,
            actor.id,
            id,
            clinicId,
            appointment.startsAt,
            appointment.clinic.timezone,
            actor.id,
            actor.hash,
            actor.id,
            actor.id,
          )
          .run();
      } catch (error) {
        if (
          String(error?.message).includes(
            "UNIQUE constraint failed: appointments.consulting_practitioner_id",
          )
        )
          throw new ApiFailure("clinician_busy", 409);
        throw error;
      }
      const updated = await owned(identity, clinicId, id);
      if (
        updated.row.consulting_practitioner_id === actor.id &&
        ["in_consultation", "completed"].includes(updated.row.status)
      )
        return updated.record;
      const busy = await database
        .prepare(
          "SELECT id FROM appointments WHERE consulting_practitioner_id=? AND status='in_consultation' LIMIT 1",
        )
        .bind(actor.id)
        .first();
      throw new ApiFailure(
        busy ? "clinician_busy" : "consultation_conflict",
        409,
      );
    },
    async completeClinicConsultation(identity, clinicId, id, input) {
      if (!validateComplete(input))
        throw new ApiFailure("invalid_consultation", 400);
      const { actor, row, record } = await owned(identity, clinicId, id);
      if (record.appointment.kind !== "clinic")
        throw new ApiFailure("consultation_unavailable", 409);
      if (
        row.status === "completed" &&
        row.consultation_completed_at != null &&
        row.consulting_practitioner_id === actor.id
      )
        return record;
      if (
        row.status !== "in_consultation" ||
        row.consulting_practitioner_id !== actor.id
      )
        throw new ApiFailure("consultation_unavailable", 409);
      await database
        .prepare(
          `UPDATE appointments AS a SET status='completed',consultation_completed_at=COALESCE(consultation_completed_at,?) WHERE a.id=? AND a.clinic_id=? AND a.kind='clinic' AND a.status='in_consultation' AND a.consulting_practitioner_id=? AND ${clinicalScope} AND ${assignment}`,
        )
        .bind(now(), id, clinicId, actor.id, actor.id, actor.hash, actor.id)
        .run();
      const updated = await owned(identity, clinicId, id);
      if (
        updated.row.status !== "completed" ||
        updated.row.consultation_completed_at == null ||
        updated.row.consulting_practitioner_id !== actor.id
      )
        throw new ApiFailure("consultation_conflict", 409);
      return updated.record;
    },
  };
}
