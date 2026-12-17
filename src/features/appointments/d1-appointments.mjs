import {normalizePublishedPhones} from "../directory/public-phones.mjs";
import validateAppointment from "@aladdin/bookwell-contract/validators/patient-appointment";
import {
  activePractitioner,
  appointmentColumns as columns,
  projectPatientAppointment as projected,
} from "./appointment-projection.mjs";
import validateCreate from "@aladdin/bookwell-contract/validators/appointment-create";
import validatePage from "@aladdin/bookwell-contract/validators/patient-appointment-page";
import { ApiFailure } from "../../errors.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const activeStates = "('scheduled','checked_in','in_consultation')";
function encode(pair) {
  return btoa(JSON.stringify(pair))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function paging(options) {
  if (Object.keys(options).some((key) => !["after", "limit"].includes(key)))
    throw new ApiFailure("invalid_pagination", 400);
  const raw = options.limit;
  if (raw != null && !["string", "number"].includes(typeof raw))
    throw new ApiFailure("invalid_pagination", 400);
  if (typeof raw === "string" && !/^\d{1,2}$/.test(raw))
    throw new ApiFailure("invalid_pagination", 400);
  const limit = raw == null ? 20 : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    throw new ApiFailure("invalid_pagination", 400);
  if (options.after == null) return { limit, after: [0, ""] };
  const value = options.after;
  try {
    if (
      typeof value !== "string" ||
      value.length > 128 ||
      !/^[A-Za-z0-9_-]+$/.test(value)
    )
      throw Error();
    const pair = JSON.parse(
      atob(value.replaceAll("-", "+").replaceAll("_", "/")),
    );
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      !Number.isSafeInteger(pair[0]) ||
      pair[0] < 0 ||
      typeof pair[1] !== "string" ||
      !uuid.test(pair[1]) ||
      encode(pair) !== value
    )
      throw Error();
    return { limit, after: pair };
  } catch {
    throw new ApiFailure("invalid_pagination", 400);
  }
}
function sameBooking(row, input) {
  return row.slot_id === input.slotId &&
    row.patient_contact_name === input.patientName.trim() &&
    row.patient_contact_phone === input.patientPhone;
}
export function d1Appointments(
  database,
  { readUser, assertActive, now = Date.now },
) {
  async function actor(identity) {
    const user = await readUser(identity),
      hash = await assertActive(identity);
    return { id: user.id, hash };
  }
  async function owned(identity, id) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new ApiFailure("appointment_not_found", 404);
    const user = await actor(identity);
    const row = await database
      .prepare(
        `SELECT ${columns} FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=? AND a.patient_id=? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)`,
      )
      .bind(id, user.id, user.hash)
      .first();
    if (!row) throw new ApiFailure("appointment_not_found", 404);
    return projected(row);
  }
  return {
    getMyAppointment: owned,
    async listMyAppointments(identity, options = {}) {
      const user = await actor(identity),
        p = paging(options);
      const { results } = await database
        .prepare(
          `SELECT ${columns} FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.patient_id=? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND (a.starts_at>? OR (a.starts_at=? AND a.id>?)) ORDER BY a.starts_at,a.id LIMIT ?`,
        )
        .bind(
          user.id,
          user.hash,
          p.after[0],
          p.after[0],
          p.after[1],
          p.limit + 1,
        )
        .all();
      await assertActive(identity);
      const appointments = results.slice(0, p.limit).map(projected),
        last = appointments.at(-1),
        page = {
          appointments,
          nextAfter:
            results.length > p.limit ? encode([last.startsAt, last.id]) : null,
        };
      if (!validatePage(page))
        throw new ApiFailure("temporarily_unavailable", 503);
      return page;
    },
    async bookAppointment(identity, input) {
      if (!validateCreate(input))
        throw new ApiFailure("invalid_appointment", 400);
      const user = await actor(identity);
      const replay = await database
        .prepare(
          "SELECT id,slot_id,patient_contact_name,patient_contact_phone FROM appointments WHERE patient_id=? AND request_id=?",
        )
        .bind(user.id, input.requestId)
        .first();
      if (replay) {
        if (!sameBooking(replay, input))
          throw new ApiFailure("idempotency_conflict", 409);
        return owned(identity, replay.id);
      }
      const stamp = now();
      const slot = await database
        .prepare(
          `SELECT s.id,s.clinic_id AS clinicId,s.public_name AS publicName,s.public_name_ar AS publicNameAr,s.starts_at AS startsAt,s.ends_at AS endsAt,s.kind,c.slug,c.timezone,d.profile_json FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id JOIN clinic_directory_profiles d ON d.clinic_id=c.id WHERE s.id=? AND s.status='open' AND c.directory_visible=1 AND c.platform_paused=0 AND s.starts_at>=? AND s.starts_at<=? AND ${activePractitioner}`,
        )
        .bind(input.slotId, stamp, stamp + 90 * 86400000)
        .first();
      if (!slot) {
        const concurrent = await database
          .prepare(
            "SELECT id,slot_id,patient_contact_name,patient_contact_phone FROM appointments WHERE patient_id=? AND request_id=?",
          )
          .bind(user.id, input.requestId)
          .first();
        if (concurrent) {
          if (!sameBooking(concurrent, input))
            throw new ApiFailure("idempotency_conflict", 409);
          return owned(identity, concurrent.id);
        }
        throw new ApiFailure("slot_conflict", 409);
      }
      let profile;
      try {
        profile = normalizePublishedPhones(JSON.parse(slot.profile_json));
      } catch {
        throw new ApiFailure("temporarily_unavailable", 503);
      }
      const clinic = {
        clinicId: slot.clinicId,
        slug: slot.slug,
        name: profile.name,
        nameAr: profile.nameAr,
        location: profile.location,
        locationAr: profile.locationAr,
        publicPhone: profile.publicPhone,
        ...(profile.additionalPublicPhones?{additionalPublicPhones:profile.additionalPublicPhones}:{}),
        publicEmail: profile.publicEmail,
        timezone: slot.timezone,
      };
      const practitioner = {
        publicName: slot.publicName,
        publicNameAr: slot.publicNameAr,
      };
      const id = crypto.randomUUID();
      if (
        !validateAppointment({
          id,
          slotId: slot.id,
          clinic,
          practitioner,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          kind: slot.kind,
          status: "scheduled",
          practitionerAvailable: true,
        })
      )
        throw new ApiFailure("temporarily_unavailable", 503);
      await database
        .prepare(
          `INSERT INTO appointments (id,slot_id,clinic_id,patient_id,patient_identity_hash,request_id,clinic_snapshot,practitioner_snapshot,starts_at,ends_at,kind,created_at,patient_contact_name,patient_contact_phone) SELECT ?,s.id,s.clinic_id,?,?,?,?,json_object('publicName',s.public_name,'publicNameAr',s.public_name_ar),s.starts_at,s.ends_at,s.kind,?,?,? FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id JOIN clinic_directory_profiles d ON d.clinic_id=c.id WHERE s.id=? AND s.status='open' AND c.directory_visible=1 AND c.platform_paused=0 AND s.starts_at>=? AND s.starts_at<=? AND ${activePractitioner} AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND d.profile_json=? AND c.timezone=? AND c.slug=? AND s.public_name=? AND s.public_name_ar=? AND s.starts_at=? AND s.ends_at=? AND s.kind=? AND NOT EXISTS (SELECT 1 FROM appointments occupied WHERE occupied.slot_id=s.id AND occupied.status IN ${activeStates}) AND NOT EXISTS (SELECT 1 FROM appointments other WHERE other.patient_id=? AND other.status IN ${activeStates} AND other.starts_at<s.ends_at AND other.ends_at>s.starts_at) ON CONFLICT(patient_id,request_id) DO NOTHING`,
        )
        .bind(
          id,
          user.id,
          user.hash,
          input.requestId,
          JSON.stringify(clinic),
          stamp,
          input.patientName.trim(),
          input.patientPhone,
          input.slotId,
          stamp,
          stamp + 90 * 86400000,
          user.hash,
          slot.profile_json,
          slot.timezone,
          slot.slug,
          slot.publicName,
          slot.publicNameAr,
          slot.startsAt,
          slot.endsAt,
          slot.kind,
          user.id,
        )
        .run();
      await assertActive(identity);
      const record = await database
        .prepare(
          "SELECT id,slot_id,patient_contact_name,patient_contact_phone FROM appointments WHERE patient_id=? AND request_id=?",
        )
        .bind(user.id, input.requestId)
        .first();
      if (!record) throw new ApiFailure("slot_conflict", 409);
      if (!sameBooking(record, input))
        throw new ApiFailure("idempotency_conflict", 409);
      return owned(identity, record.id);
    },
    async cancelMyAppointment(identity, id) {
      const user = await actor(identity),
        existing = await owned(identity, id);
      if (existing.status === "cancelled") return existing;
      if (!["scheduled", "checked_in"].includes(existing.status))
        throw new ApiFailure("appointment_conflict", 409);
      const result = await database
        .prepare(
          "UPDATE appointments SET status='cancelled',cancelled_at=? WHERE id=? AND patient_id=? AND status IN ('scheduled','checked_in') AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)",
        )
        .bind(now(), id, user.id, user.hash)
        .run();
      const updated = await owned(identity, id);
      if (!result.meta.changes && updated.status !== "cancelled")
        throw new ApiFailure("appointment_conflict", 409);
      return updated;
    },
  };
}
