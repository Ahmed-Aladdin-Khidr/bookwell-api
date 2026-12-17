import validateLookup from "@aladdin/bookwell-contract/validators/booking-phone-lookup";
import validateLookupResult from "@aladdin/bookwell-contract/validators/clinic-booking-lookup";
import {
  staffColumns,
  staffJoin,
  projectStaffAppointment,
} from "../reception/staff-appointment-projection.mjs";
import validateCreate from "@aladdin/bookwell-contract/validators/office-appointment-create";
import validateOffice from "@aladdin/bookwell-contract/validators/office-appointment";
import validatePage from "@aladdin/bookwell-contract/validators/office-appointment-page";
import validateConfirmation from "@aladdin/bookwell-contract/validators/booking-confirmation";
import validateRejection from "@aladdin/bookwell-contract/validators/clinic-booking-rejection";
import validateArrival from "@aladdin/bookwell-contract/validators/check-in-confirmation";
import validateStart from "@aladdin/bookwell-contract/validators/consultation-start";
import validateComplete from "@aladdin/bookwell-contract/validators/consultation-complete";
import { createStaffAccess, staffScope } from "../reception/staff-access.mjs";
import { activePractitioner } from "../appointments/appointment-projection.mjs";
import { isAppointmentDay } from "../reception/clinic-day.mjs";
import { clinicDayRange } from "../queue/day-range.mjs";
import { staffAppointmentPaging } from "../reception/d1-reception.mjs";
import { ApiFailure } from "../../errors.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const officeWrite =
  "EXISTS(SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist')) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)";
const columns = `a.*,s.practitioner_id,CASE WHEN ${activePractitioner} THEN 1 ELSE 0 END AS practitioner_available`;
const joined =
  "FROM office_appointments a JOIN appointment_slots s ON s.id=a.slot_id";
export function projectOffice(row, actor) {
  const result = {
    id: row.id,
    clinicId: row.clinic_id,
    slotId: row.slot_id,
    source: row.source,
    contact: { name: row.contact_name, phone: row.contact_phone },
    practitioner: JSON.parse(row.practitioner_snapshot),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    timezone: row.timezone,
    status: row.status,
    bookingConfirmedAt: row.booking_confirmed_at ?? null,
    checkedInAt: row.checked_in_at ?? null,
    canManageConsultation:
      row.practitioner_available === 1 &&
      row.practitioner_id === actor.id &&
      ["practitioner", "dentist"].includes(actor.role),
  };
  if (row.cancellation_reason)
    result.cancellation = {
      reason: row.cancellation_reason,
      at: row.cancelled_at,
      phoneFollowUpRequired: row.phone_follow_up_required === 1,
    };
  if (row.queue_rank != null) result.queueRank = row.queue_rank;
  if (!validateOffice(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
export function d1Office(database, { readUser, assertActive, now = Date.now }) {
  const { staffActor, recheck } = createStaffAccess(database, {
    readUser,
    assertActive,
  });
  async function owned(identity, clinicId, id, receptionOnly = false) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new ApiFailure("appointment_not_found", 404);
    const actor = await staffActor(identity, clinicId, receptionOnly);
    const row = await database
      .prepare(
        `SELECT ${columns} ${joined} WHERE a.id=? AND a.clinic_id=? AND ${staffScope}`,
      )
      .bind(id, clinicId, actor.id, actor.hash)
      .first();
    await recheck(identity, clinicId, actor, receptionOnly);
    if (!row) throw new ApiFailure("appointment_not_found", 404);
    return { actor, row, record: projectOffice(row, actor) };
  }
  async function replay(identity, clinicId, actor, requestId, intent) {
    const row = await database
      .prepare(
        "SELECT id,intent_json FROM office_appointments WHERE clinic_id=? AND created_by=? AND request_id=?",
      )
      .bind(clinicId, actor.id, requestId)
      .first();
    if (!row) return null;
    if (row.intent_json !== intent)
      throw new ApiFailure("idempotency_conflict", 409);
    return (await owned(identity, clinicId, row.id, true)).record;
  }
  async function clinical(identity, clinicId, id, input, complete) {
    if (!(complete ? validateComplete : validateStart)(input))
      throw new ApiFailure("invalid_consultation", 400);
    const { actor, row, record } = await owned(identity, clinicId, id);
    if (!record.canManageConsultation)
      throw new ApiFailure("practitioner_required", 403);
    if (
      row.consulting_practitioner_id === actor.id &&
      (row.status === "completed" ||
        (!complete && row.status === "in_consultation"))
    )
      return record;
    if (
      complete
        ? row.status !== "in_consultation" ||
          row.consulting_practitioner_id !== actor.id
        : row.status !== "checked_in" ||
          row.checked_in_at == null ||
          !isAppointmentDay(now(), row.starts_at, row.timezone)
    )
      throw new ApiFailure("consultation_unavailable", 409);
    const guard = `EXISTS(SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND actor.role IN ('practitioner','dentist')) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND EXISTS(SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND s.practitioner_id=? AND ${activePractitioner})`;
    try {
      const statement = complete
        ? database
            .prepare(
              `UPDATE office_appointments AS a SET status='completed',consultation_completed_at=COALESCE(consultation_completed_at,?) WHERE id=? AND clinic_id=? AND status='in_consultation' AND consulting_practitioner_id=? AND ${guard}`,
            )
            .bind(now(), id, clinicId, actor.id, actor.id, actor.hash, actor.id)
        : database
            .prepare(
              `UPDATE office_appointments AS a SET status='in_consultation',consultation_started_at=COALESCE(consultation_started_at,?),consulting_practitioner_id=? WHERE id=? AND clinic_id=? AND status='checked_in' AND checked_in_at IS NOT NULL AND ${guard}`,
            )
            .bind(
              now(),
              actor.id,
              id,
              clinicId,
              actor.id,
              actor.hash,
              actor.id,
            );
      await statement.run();
    } catch (error) {
      if (
        /office_clinician_busy|UNIQUE constraint failed: office_appointments.consulting_practitioner_id/.test(
          String(error?.message),
        )
      )
        throw new ApiFailure("clinician_busy", 409);
      throw error;
    }
    const updated = await owned(identity, clinicId, id);
    if (!updated.record.canManageConsultation)
      throw new ApiFailure("practitioner_required", 403);
    if (
      updated.row.consulting_practitioner_id !== actor.id ||
      !(complete ? ["completed"] : ["in_consultation", "completed"]).includes(
        updated.row.status,
      )
    )
      throw new ApiFailure("consultation_conflict", 409);
    return updated.record;
  }
  return {
    async startOfficeConsultation(identity, clinicId, id, input) {
      return clinical(identity, clinicId, id, input, false);
    },
    async completeOfficeConsultation(identity, clinicId, id, input) {
      return clinical(identity, clinicId, id, input, true);
    },
    async lookupClinicBookingsByPhone(identity, clinicId, input) {
      if (!validateLookup(input)) throw new ApiFailure("invalid_lookup", 400);
      const actor = await staffActor(identity, clinicId, true);
      const clinic = await database
        .prepare("SELECT timezone FROM clinics WHERE id=?")
        .bind(clinicId)
        .first();
      if (!clinic) throw new ApiFailure("clinic_not_found", 404);
      const stamp = now(),
        range = clinicDayRange(stamp, clinic.timezone),
        until = stamp + 90 * 86400000;
      const { results: patients } = await database
        .prepare(
          `SELECT ${staffColumns} ${staffJoin} WHERE a.clinic_id=? AND COALESCE(a.patient_contact_phone,patient.phone)=? AND a.status IN ('scheduled','checked_in','in_consultation') AND (a.status='in_consultation' OR a.starts_at>=? AND a.starts_at<?) AND ${staffScope} AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash) ORDER BY a.starts_at,a.id LIMIT 51`,
        )
        .bind(clinicId, input.phone, range.from, until, actor.id, actor.hash)
        .all();
      const { results: office } = await database
        .prepare(
          `SELECT ${columns} ${joined} WHERE a.clinic_id=? AND a.contact_phone=? AND a.status IN ('scheduled','checked_in','in_consultation') AND (a.status='in_consultation' OR a.starts_at>=? AND a.starts_at<?) AND ${staffScope} ORDER BY a.starts_at,a.id LIMIT 51`,
        )
        .bind(clinicId, input.phone, range.from, until, actor.id, actor.hash)
        .all();
      await recheck(identity, clinicId, actor, true);
      const result = {
        appointments: patients
          .slice(0, 50)
          .map((row) => projectStaffAppointment(row, actor)),
        officeAppointments: office
          .slice(0, 50)
          .map((row) => projectOffice(row, actor)),
        truncated: patients.length > 50 || office.length > 50,
      };
      if (!validateLookupResult(result))
        throw new ApiFailure("temporarily_unavailable", 503);
      return result;
    },
    async getOfficeAppointment(identity, clinicId, id) {
      return (await owned(identity, clinicId, id)).record;
    },
    async listOfficeAppointments(identity, clinicId, options = {}) {
      const actor = await staffActor(identity, clinicId);
      const clinic = await database
        .prepare("SELECT timezone FROM clinics WHERE id=?")
        .bind(clinicId)
        .first();
      if (!clinic) throw new ApiFailure("invalid_clinic", 400);
      const defaults = clinicDayRange(now(), clinic.timezone);
      const p = staffAppointmentPaging({
        ...options,
        from: options.from ?? defaults.from,
        until: options.until ?? defaults.until,
      });
      const { results } = await database
        .prepare(
          `SELECT ${columns} ${joined} WHERE a.clinic_id=? AND a.starts_at>=? AND a.starts_at<? AND (a.starts_at>? OR (a.starts_at=? AND a.id>?)) AND ${staffScope} ORDER BY a.starts_at,a.id LIMIT ?`,
        )
        .bind(
          clinicId,
          p.from,
          p.until,
          p.after[0],
          p.after[0],
          p.after[1],
          actor.id,
          actor.hash,
          p.limit + 1,
        )
        .all();
      await recheck(identity, clinicId, actor);
      const appointments = results
          .slice(0, p.limit)
          .map((row) => projectOffice(row, actor)),
        last = appointments.at(-1);
      const nextAfter =
        results.length > p.limit
          ? btoa(JSON.stringify([last.startsAt, last.id]))
              .replaceAll("+", "-")
              .replaceAll("/", "_")
              .replace(/=+$/, "")
          : null;
      const page = { appointments, nextAfter };
      if (!validatePage(page))
        throw new ApiFailure("temporarily_unavailable", 503);
      return page;
    },
    async createOfficeAppointment(identity, clinicId, input) {
      if (!validateCreate(input))
        throw new ApiFailure("invalid_office_appointment", 400);
      const actor = await staffActor(identity, clinicId, true),
        stamp = now();
      const intent = JSON.stringify({
        slotId: input.slotId,
        contact: {
          name: input.contact.name.trim(),
          phone: input.contact.phone,
        },
        confirmBooking: input.confirmBooking,
        confirmPresent: input.confirmPresent,
        replacement: input.replacement ?? null,
      });
      const existing = await replay(
        identity,
        clinicId,
        actor,
        input.requestId,
        intent,
      );
      if (existing) return existing;
      const slot = await database
        .prepare(
          `SELECT s.*,c.timezone FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id WHERE s.id=? AND s.clinic_id=? AND s.kind='clinic' AND c.platform_paused=0 AND ${activePractitioner}`,
        )
        .bind(input.slotId, clinicId)
        .first();
      if (
        !slot ||
        slot.starts_at > stamp + 90 * 86400000 ||
        (slot.starts_at < stamp &&
          !isAppointmentDay(stamp, slot.starts_at, slot.timezone)) ||
        (input.confirmPresent &&
          !isAppointmentDay(stamp, slot.starts_at, slot.timezone))
      )
        throw new ApiFailure("slot_conflict", 409);
      const id = crypto.randomUUID(),
        confirmed = input.confirmBooking || input.confirmPresent;
      try {
        await database
          .prepare(
            `INSERT INTO office_appointments (id,clinic_id,slot_id,contact_name,contact_phone,source,practitioner_snapshot,starts_at,ends_at,timezone,status,booking_confirmed_at,checked_in_at,created_at,created_by,request_id,intent_json,replacement_source,replacement_id)
     SELECT ?,s.clinic_id,s.id,?,?,?,json_object('publicName',s.public_name,'publicNameAr',s.public_name_ar),s.starts_at,s.ends_at,c.timezone,?,?,?,?,?,?,?,?,? FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id
     WHERE s.id=? AND s.clinic_id=? AND s.starts_at=? AND s.ends_at=? AND c.timezone=? AND c.platform_paused=0 AND ${activePractitioner}
     AND EXISTS(SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=s.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist')) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)
     ON CONFLICT(clinic_id,created_by,request_id) DO NOTHING`,
          )
          .bind(
            id,
            input.contact.name.trim(),
            input.contact.phone,
            input.confirmPresent ? "walk_in" : "office",
            input.confirmPresent ? "checked_in" : "scheduled",
            confirmed ? stamp : null,
            input.confirmPresent ? stamp : null,
            stamp,
            actor.id,
            input.requestId,
            intent,
            input.replacement?.source ?? null,
            input.replacement?.appointmentId ?? null,
            input.slotId,
            clinicId,
            slot.starts_at,
            slot.ends_at,
            slot.timezone,
            actor.id,
            actor.hash,
          )
          .run();
      } catch (error) {
        if (
          /office_(slot|replacement)_|UNIQUE constraint failed: office_appointments.slot_id/.test(
            String(error?.message),
          )
        ) {
          await recheck(identity, clinicId, actor, true);
          const concurrent = await replay(
            identity,
            clinicId,
            actor,
            input.requestId,
            intent,
          );
          if (concurrent) return concurrent;
          throw new ApiFailure("slot_conflict", 409);
        }
        throw error;
      }
      await recheck(identity, clinicId, actor, true);
      const created = await replay(
        identity,
        clinicId,
        actor,
        input.requestId,
        intent,
      );
      if (!created) throw new ApiFailure("slot_conflict", 409);
      return created;
    },
    async confirmOfficeAppointmentBooking(identity, clinicId, id, input) {
      if (!validateConfirmation(input))
        throw new ApiFailure("invalid_confirmation", 400);
      const { actor, row } = await owned(identity, clinicId, id, true);
      if (
        row.booking_confirmed_at != null &&
        !["cancelled", "no_show"].includes(row.status)
      )
        return (await owned(identity, clinicId, id, true)).record;
      if (row.status !== "scheduled" || row.practitioner_available !== 1)
        throw new ApiFailure("booking_conflict", 409);
      await database
        .prepare(
          `UPDATE office_appointments AS a SET booking_confirmed_at=COALESCE(booking_confirmed_at,?) WHERE id=? AND clinic_id=? AND status='scheduled' AND ${officeWrite} AND EXISTS(SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND ${activePractitioner})`,
        )
        .bind(now(), id, clinicId, actor.id, actor.hash)
        .run();
      const updated = await owned(identity, clinicId, id, true);
      if (
        updated.row.booking_confirmed_at == null ||
        updated.row.status === "cancelled"
      )
        throw new ApiFailure("booking_conflict", 409);
      return updated.record;
    },
    async confirmOfficeAppointmentArrival(identity, clinicId, id, input) {
      if (!validateArrival(input))
        throw new ApiFailure("invalid_check_in", 400);
      const { actor, row } = await owned(identity, clinicId, id, true);
      if (row.contact_phone !== input.patientPhone)
        throw new ApiFailure("contact_mismatch", 409);
      if (
        row.checked_in_at != null &&
        ["checked_in", "in_consultation", "completed"].includes(row.status)
      )
        return (await owned(identity, clinicId, id, true)).record;
      if (
        row.status !== "scheduled" ||
        row.practitioner_available !== 1 ||
        !isAppointmentDay(now(), row.starts_at, row.timezone)
      )
        throw new ApiFailure("check_in_unavailable", 409);
      const stamp = now();
      await database
        .prepare(
          `UPDATE office_appointments AS a SET status='checked_in',checked_in_at=?,booking_confirmed_at=COALESCE(booking_confirmed_at,?) WHERE id=? AND clinic_id=? AND status='scheduled' AND contact_phone=? AND ${officeWrite} AND EXISTS(SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND ${activePractitioner})`,
        )
        .bind(
          stamp,
          stamp,
          id,
          clinicId,
          input.patientPhone,
          actor.id,
          actor.hash,
        )
        .run();
      const updated = await owned(identity, clinicId, id, true);
      if (
        updated.row.checked_in_at == null ||
        !["checked_in", "in_consultation", "completed"].includes(
          updated.row.status,
        )
      )
        throw new ApiFailure("check_in_conflict", 409);
      return updated.record;
    },
    async rejectOfficeAppointment(identity, clinicId, id, input) {
      if (!validateRejection(input))
        throw new ApiFailure("invalid_rejection", 400);
      const { actor, row } = await owned(identity, clinicId, id, true);
      if (
        row.status === "cancelled" &&
        row.cancellation_reason === "clinic_rejected"
      )
        return (await owned(identity, clinicId, id, true)).record;
      if (row.status !== "scheduled" || row.checked_in_at != null)
        throw new ApiFailure("booking_conflict", 409);
      await database
        .prepare(
          `UPDATE office_appointments AS a SET status='cancelled',cancelled_at=?,cancellation_reason='clinic_rejected',phone_follow_up_required=1 WHERE id=? AND clinic_id=? AND status='scheduled' AND checked_in_at IS NULL AND ${officeWrite}`,
        )
        .bind(now(), id, clinicId, actor.id, actor.hash)
        .run();
      const updated = await owned(identity, clinicId, id, true);
      if (updated.row.cancellation_reason !== "clinic_rejected")
        throw new ApiFailure("booking_conflict", 409);
      return updated.record;
    },
  };
}
