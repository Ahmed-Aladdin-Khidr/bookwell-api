import validateArrival from "@aladdin/bookwell-contract/validators/arrival-request";
import validateCheckIn from "@aladdin/bookwell-contract/validators/check-in-confirmation";
import validateStaff from "@aladdin/bookwell-contract/validators/staff-appointment";
import validatePage from "@aladdin/bookwell-contract/validators/staff-appointment-page";
import { ApiFailure } from "../../errors.mjs";
import {
  activePractitioner,
  appointmentColumns,
  projectPatientAppointment,
} from "../appointments/appointment-projection.mjs";
import { isAppointmentDay } from "./clinic-day.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const clinicians = "('practitioner','dentist')";
const staffScope = `EXISTS (SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist' OR (actor.role IN ${clinicians} AND s.practitioner_id=actor.account_id))) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)`;
const receptionistScope =
  "EXISTS (SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist')) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)";
const staffColumns =
  appointmentColumns +
  ",patient.name AS patient_name,patient.email AS patient_email,patient.phone AS patient_phone";
const staffJoin =
  "FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN accounts patient ON patient.id=a.patient_id";
function encode(pair) {
  return btoa(JSON.stringify(pair))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function positive(value) {
  if (
    !["string", "number"].includes(typeof value) ||
    (typeof value === "string" && !/^\d{1,16}$/.test(value))
  )
    throw new ApiFailure("invalid_pagination", 400);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1)
    throw new ApiFailure("invalid_pagination", 400);
  return n;
}
function paging(options) {
  if (
    Object.keys(options).some(
      (key) => !["from", "until", "after", "limit"].includes(key),
    )
  )
    throw new ApiFailure("invalid_pagination", 400);
  const from = positive(options.from),
    until = positive(options.until),
    limit = options.limit == null ? 20 : positive(options.limit);
  if (until <= from || until - from > 7 * 86400000 || limit > 50)
    throw new ApiFailure("invalid_pagination", 400);
  let after = [0, ""];
  if (options.after != null) {
    try {
      const value = options.after;
      if (
        typeof value !== "string" ||
        value.length > 128 ||
        !/^[A-Za-z0-9_-]+$/.test(value)
      )
        throw Error();
      after = JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/")));
      if (
        !Array.isArray(after) ||
        after.length !== 2 ||
        !Number.isSafeInteger(after[0]) ||
        after[0] < from ||
        after[0] >= until ||
        typeof after[1] !== "string" ||
        !uuid.test(after[1]) ||
        encode(after) !== value
      )
        throw Error();
    } catch {
      throw new ApiFailure("invalid_pagination", 400);
    }
  }
  return { from, until, limit, after };
}
function staffProjection(row) {
  const result = {
    appointment: projectPatientAppointment(row),
    patient: {
      name: row.patient_name,
      email: row.patient_email,
      phone: row.patient_phone,
    },
  };
  if (!validateStaff(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
export function d1Reception(
  database,
  { readUser, assertActive, appointments, now = Date.now },
) {
  async function staffActor(identity, clinicId, receptionOnly = false) {
    if (!Number.isSafeInteger(clinicId) || clinicId < 1)
      throw new ApiFailure("invalid_clinic", 400);
    const user = await readUser(identity),
      hash = await assertActive(identity);
    const member = await database
      .prepare(
        "SELECT role,is_owner AS isOwner FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .bind(clinicId, user.id)
      .first();
    if (
      !member ||
      (!member.isOwner &&
        !(
          receptionOnly
            ? ["receptionist"]
            : ["receptionist", "practitioner", "dentist"]
        ).includes(member.role))
    )
      throw new ApiFailure("staff_required", 403);
    return { id: user.id, hash, role: member.role, isOwner: member.isOwner };
  }
  async function recheck(identity, clinicId, previous, receptionOnly = false) {
    const current = await staffActor(identity, clinicId, receptionOnly);
    if (
      current.id !== previous.id ||
      current.role !== previous.role ||
      current.isOwner !== previous.isOwner
    )
      throw new ApiFailure("staff_required", 403);
  }
  async function staffOwned(identity, clinicId, id, receptionOnly = false) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new ApiFailure("appointment_not_found", 404);
    const actor = await staffActor(identity, clinicId, receptionOnly);
    const row = await database
      .prepare(
        `SELECT ${staffColumns} ${staffJoin} WHERE a.id=? AND a.clinic_id=? AND ${staffScope} AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash)`,
      )
      .bind(id, clinicId, actor.id, actor.hash)
      .first();
    await recheck(identity, clinicId, actor, receptionOnly);
    if (!row) throw new ApiFailure("appointment_not_found", 404);
    return { actor, record: staffProjection(row) };
  }
  return {
    async requestAppointmentArrival(identity, id, input) {
      if (!validateArrival(input)) throw new ApiFailure("invalid_arrival", 400);
      const record = await appointments.getMyAppointment(identity, id);
      if (record.kind !== "clinic")
        throw new ApiFailure("arrival_unavailable", 409);
      if (record.arrivalRequestedAt != null || record.checkedInAt != null)
        return record;
      const stamp = now();
      if (
        record.status !== "scheduled" ||
        !record.practitionerAvailable ||
        !isAppointmentDay(stamp, record.startsAt, record.clinic.timezone)
      )
        throw new ApiFailure("arrival_unavailable", 409);
      const user = await readUser(identity),
        hash = await assertActive(identity);
      await database
        .prepare(
          `UPDATE appointments AS a SET arrival_requested_at=COALESCE(arrival_requested_at,?) WHERE a.id=? AND a.patient_id=? AND a.status='scheduled' AND a.kind='clinic' AND a.starts_at=? AND json_extract(a.clinic_snapshot,'$.timezone')=? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND EXISTS (SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND ${activePractitioner})`,
        )
        .bind(stamp, id, user.id, record.startsAt, record.clinic.timezone, hash)
        .run();
      const updated = await appointments.getMyAppointment(identity, id);
      if (updated.arrivalRequestedAt == null && updated.checkedInAt == null)
        throw new ApiFailure("arrival_conflict", 409);
      return updated;
    },
    async getClinicAppointments(identity, clinicId, options = {}) {
      const actor = await staffActor(identity, clinicId),
        p = paging(options);
      const { results } = await database
        .prepare(
          `SELECT ${staffColumns} ${staffJoin} WHERE a.clinic_id=? AND a.starts_at>=? AND a.starts_at<? AND (a.starts_at>? OR (a.starts_at=? AND a.id>?)) AND ${staffScope} AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash) ORDER BY a.starts_at,a.id LIMIT ?`,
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
      const records = results.slice(0, p.limit).map(staffProjection),
        last = records.at(-1)?.appointment;
      const page = {
        appointments: records,
        nextAfter:
          results.length > p.limit ? encode([last.startsAt, last.id]) : null,
      };
      if (!validatePage(page))
        throw new ApiFailure("temporarily_unavailable", 503);
      return page;
    },
    async confirmAppointmentCheckIn(identity, clinicId, id, input) {
      if (!validateCheckIn(input))
        throw new ApiFailure("invalid_check_in", 400);
      const { actor, record } = await staffOwned(identity, clinicId, id, true),
        appointment = record.appointment;
      if (appointment.kind !== "clinic")
        throw new ApiFailure("check_in_unavailable", 409);
      if (
        appointment.checkedInAt != null &&
        ["checked_in", "in_consultation", "completed"].includes(
          appointment.status,
        )
      )
        return record;
      const stamp = now();
      if (
        appointment.status !== "scheduled" ||
        !appointment.practitionerAvailable ||
        !isAppointmentDay(
          stamp,
          appointment.startsAt,
          appointment.clinic.timezone,
        )
      )
        throw new ApiFailure("check_in_unavailable", 409);
      await database
        .prepare(
          `UPDATE appointments AS a SET status='checked_in',checked_in_at=COALESCE(checked_in_at,?) WHERE a.id=? AND a.clinic_id=? AND a.status='scheduled' AND a.kind='clinic' AND a.starts_at=? AND json_extract(a.clinic_snapshot,'$.timezone')=? AND ${receptionistScope} AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash) AND EXISTS (SELECT 1 FROM appointment_slots s WHERE s.id=a.slot_id AND ${activePractitioner})`,
        )
        .bind(
          stamp,
          id,
          clinicId,
          appointment.startsAt,
          appointment.clinic.timezone,
          actor.id,
          actor.hash,
        )
        .run();
      const updated = (await staffOwned(identity, clinicId, id, true)).record;
      if (
        updated.appointment.checkedInAt == null ||
        !["checked_in", "in_consultation", "completed"].includes(
          updated.appointment.status,
        )
      )
        throw new ApiFailure("check_in_conflict", 409);
      return updated;
    },
  };
}
