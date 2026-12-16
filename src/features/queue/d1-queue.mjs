import validateQueue from "@aladdin/bookwell-contract/validators/clinic-queue";
import validateMine from "@aladdin/bookwell-contract/validators/my-appointment-queue";
import { ApiFailure } from "../../errors.mjs";
import { activePractitioner } from "../appointments/appointment-projection.mjs";
import { clinicDayRange } from "./day-range.mjs";
import { clinicDay } from "../reception/clinic-day.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const slugPattern =
  /^clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const livePatient =
  "NOT EXISTS (SELECT 1 FROM deleted_identities gone WHERE gone.identity_hash=q.patient_identity_hash)";
const counts = `(SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=c.id AND q.status='checked_in' AND q.checked_in_at IS NOT NULL AND q.starts_at>=? AND q.starts_at<?) AS waiting,
 (SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=c.id AND q.status='in_consultation') AS inConsultation,c.queue_policy AS queuePolicy`;
export function projectClinicQueue(row, range, stamp) {
  const result = {
    clinicDay: range.day,
    waiting: row.waiting,
    inConsultation: row.inConsultation,
    generatedAt: stamp,
    refreshAfterSeconds: 15,
  };
  if (row.queuePolicy) result.policy = row.queuePolicy;
  if (!validateQueue(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
export function publicQueue(database, { now = Date.now } = {}) {
  return {
    async getPublicClinicQueue(slug) {
      if (typeof slug !== "string" || !slugPattern.test(slug))
        throw new ApiFailure("clinic_not_found", 404);
      const clinic = await database
        .prepare(
          "SELECT c.id,c.timezone FROM clinics c JOIN clinic_directory_profiles p ON p.clinic_id=c.id WHERE c.slug=? AND c.directory_visible=1 AND c.platform_paused=0",
        )
        .bind(slug)
        .first();
      if (!clinic) throw new ApiFailure("clinic_not_found", 404);
      const stamp = now(),
        range = clinicDayRange(stamp, clinic.timezone);
      // Both totals and final publication guard share this one SQLite read snapshot.
      const row = await database
        .prepare(
          `SELECT ${counts} FROM clinics c JOIN clinic_directory_profiles p ON p.clinic_id=c.id WHERE c.id=? AND c.slug=? AND c.timezone=? AND c.directory_visible=1 AND c.platform_paused=0`,
        )
        .bind(range.from, range.until, clinic.id, slug, clinic.timezone)
        .first();
      if (!row) throw new ApiFailure("clinic_not_found", 404);
      return projectClinicQueue(row, range, stamp);
    },
  };
}
export function d1Queue(database, { readUser, assertActive, now = Date.now }) {
  return {
    async getMyAppointmentQueue(identity, id) {
      if (typeof id !== "string" || !uuid.test(id))
        throw new ApiFailure("appointment_not_found", 404);
      const user = await readUser(identity),
        hash = await assertActive(identity);
      const initial = await database
        .prepare(
          "SELECT a.starts_at,json_extract(a.clinic_snapshot,'$.timezone') AS zone FROM appointments a WHERE a.id=? AND a.patient_id=? AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)",
        )
        .bind(id, user.id, hash)
        .first();
      if (!initial) throw new ApiFailure("appointment_not_found", 404);
      const stamp = now(),
        range = clinicDayRange(stamp, initial.zone),
        isCurrent = range.day === clinicDay(initial.starts_at, initial.zone);
      const row = await database
        .prepare(
          `SELECT a.status,CASE WHEN ${activePractitioner} THEN 1 ELSE 0 END AS practitionerAvailable,${counts},
   CASE WHEN ?=1 AND a.kind='clinic' AND a.status='checked_in' AND a.checked_in_at IS NOT NULL AND ${activePractitioner} THEN 1+(SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=a.clinic_id AND q.practitioner_id=s.practitioner_id AND q.status='checked_in' AND q.checked_in_at IS NOT NULL AND q.starts_at>=? AND q.starts_at<? AND (q.effective_rank<(CASE WHEN c.queue_policy='managed' THEN COALESCE(a.queue_rank,a.checked_in_at) ELSE a.checked_in_at END) OR(q.effective_rank=(CASE WHEN c.queue_policy='managed' THEN COALESCE(a.queue_rank,a.checked_in_at) ELSE a.checked_in_at END) AND(q.id<a.id OR(q.id=a.id AND q.source<'patient'))))) ELSE NULL END AS position,
   EXISTS(SELECT 1 FROM clinic_queue_entries q WHERE q.consulting_practitioner_id=s.practitioner_id AND q.status='in_consultation') AS clinicianInConsultation
   FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN clinics c ON c.id=a.clinic_id WHERE a.id=? AND a.patient_id=? AND a.starts_at=? AND json_extract(a.clinic_snapshot,'$.timezone')=? AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)`,
        )
        .bind(
          range.from,
          range.until,
          isCurrent ? 1 : 0,
          range.from,
          range.until,
          id,
          user.id,
          initial.starts_at,
          initial.zone,
          hash,
        )
        .first();
      await assertActive(identity);
      if (!row) throw new ApiFailure("appointment_not_found", 404);
      const result = {
        queue: projectClinicQueue(row, range, stamp),
        status: row.status,
        position: row.position,
        practitionerAvailable: row.practitionerAvailable === 1,
        clinicianInConsultation: row.clinicianInConsultation === 1,
        isCurrentClinicDay: isCurrent,
      };
      if (!validateMine(result))
        throw new ApiFailure("temporarily_unavailable", 503);
      return result;
    },
  };
}
