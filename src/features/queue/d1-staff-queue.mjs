import { projectOffice } from "../office/d1-office.mjs";
import validateStaffQueue from "@aladdin/bookwell-contract/validators/staff-clinic-queue";
import { activePractitioner } from "../appointments/appointment-projection.mjs";
import { ApiFailure } from "../../errors.mjs";
import { createStaffAccess, staffScope } from "../reception/staff-access.mjs";
import {
  staffColumns,
  staffJoin,
  projectStaffAppointment,
} from "../reception/staff-appointment-projection.mjs";
import { clinicDayRange } from "./day-range.mjs";
import { projectClinicQueue } from "./d1-queue.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function encode(value) {
  return btoa(JSON.stringify(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function paging(options = {}) {
  if (Object.keys(options).some((key) => !["limit", "after"].includes(key)))
    throw new ApiFailure("invalid_pagination", 400);
  const raw = options.limit ?? 20;
  if (
    !["number", "string"].includes(typeof raw) ||
    (typeof raw === "string" && !/^\d{1,2}$/.test(raw))
  )
    throw new ApiFailure("invalid_pagination", 400);
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
    throw new ApiFailure("invalid_pagination", 400);
  let after = [-1, 0, "", ""];
  if (options.after != null) {
    try {
      if (
        typeof options.after !== "string" ||
        options.after.length > 128 ||
        !/^[A-Za-z0-9_-]+$/.test(options.after)
      )
        throw Error();
      after = JSON.parse(
        atob(options.after.replaceAll("-", "+").replaceAll("_", "/")),
      );
      if (
        !Array.isArray(after) ||
        ![3, 4].includes(after.length) ||
        ![0, 1, 2].includes(after[0]) ||
        !Number.isSafeInteger(after[1]) ||
        (after.length === 3
          ? after[1] < 1
          : after[1] < -Number.MAX_SAFE_INTEGER) ||
        typeof after[2] !== "string" ||
        !uuid.test(after[2]) ||
        (after.length === 4 && !["patient", "office"].includes(after[3])) ||
        encode(after) !== options.after
      )
        throw Error();
      if (after.length === 3) after.push("patient");
    } catch {
      throw new ApiFailure("invalid_pagination", 400);
    }
  }
  return { limit, after };
}
export function d1StaffQueue(
  database,
  { readUser, assertActive, now = Date.now },
) {
  const { staffActor, recheck } = createStaffAccess(database, {
    readUser,
    assertActive,
  });
  return {
    async getStaffClinicQueue(identity, clinicId, options = {}) {
      const actor = await staffActor(identity, clinicId),
        p = paging(options);
      const clinic = await database
        .prepare("SELECT timezone FROM clinics WHERE id=?")
        .bind(clinicId)
        .first();
      if (!clinic) throw new ApiFailure("clinic_not_found", 404);
      const stamp = now(),
        range = clinicDayRange(stamp, clinic.timezone);
      // Totals, mixed ordering and private projections share one read snapshot.
      const { results } = await database
        .prepare(
          `WITH totals AS (
        SELECT (SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=c.id AND q.status='checked_in' AND q.checked_in_at IS NOT NULL AND q.starts_at>=? AND q.starts_at<?) AS waiting,
        (SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=c.id AND q.status='in_consultation') AS inConsultation,
        (SELECT COUNT(*) FROM clinic_queue_entries q WHERE q.clinic_id=c.id AND q.status='scheduled' AND q.arrival_requested_at IS NOT NULL AND q.starts_at>=? AND q.starts_at<?) AS arrivalRequests,
        c.queue_policy AS queuePolicy,c.queue_revision AS queueRevision FROM clinics c WHERE c.id=?
      ), entries AS (
        SELECT a.id,a.source,a.slot_id,CASE WHEN a.status='in_consultation' THEN 0 WHEN a.status='checked_in' THEN 1 ELSE 2 END AS queueGroup,
        CASE WHEN a.status='scheduled' THEN a.arrival_requested_at WHEN a.status='checked_in' THEN a.effective_rank ELSE COALESCE(a.checked_in_at,a.consultation_started_at,a.starts_at) END AS queueOrder
        FROM clinic_queue_entries a JOIN appointment_slots s ON s.id=a.slot_id
        WHERE a.clinic_id=? AND (a.status='in_consultation' OR((a.status='checked_in' AND a.checked_in_at IS NOT NULL OR a.status='scheduled' AND a.arrival_requested_at IS NOT NULL) AND a.starts_at>=? AND a.starts_at<?)) AND ${staffScope}
      ) SELECT t.*,e.source,e.queueGroup,e.queueOrder,${staffColumns},
        CASE WHEN e.source='office' THEN json_object('id',o.id,'clinic_id',o.clinic_id,'slot_id',o.slot_id,'source',o.source,'contact_name',o.contact_name,'contact_phone',o.contact_phone,'practitioner_snapshot',o.practitioner_snapshot,'starts_at',o.starts_at,'ends_at',o.ends_at,'timezone',o.timezone,'status',o.status,'booking_confirmed_at',o.booking_confirmed_at,'checked_in_at',o.checked_in_at,'cancellation_reason',o.cancellation_reason,'cancelled_at',o.cancelled_at,'phone_follow_up_required',o.phone_follow_up_required,'queue_rank',o.queue_rank,'practitioner_id',s.practitioner_id,'practitioner_available',CASE WHEN ${activePractitioner} THEN 1 ELSE 0 END) ELSE NULL END AS office_row
        FROM totals t LEFT JOIN (SELECT * FROM entries WHERE (queueGroup,queueOrder,id,source)>(?,?,?,?) ORDER BY queueGroup,queueOrder,id,source LIMIT ?) e ON 1=1
        LEFT JOIN appointments a ON e.source='patient' AND a.id=e.id
        LEFT JOIN accounts patient ON patient.id=a.patient_id
        LEFT JOIN office_appointments o ON e.source='office' AND o.id=e.id
        LEFT JOIN appointment_slots s ON s.id=e.slot_id
        ORDER BY e.queueGroup,e.queueOrder,e.id,e.source`,
        )
        .bind(
          range.from,
          range.until,
          range.from,
          range.until,
          clinicId,
          clinicId,
          range.from,
          range.until,
          actor.id,
          actor.hash,
          ...p.after,
          p.limit + 1,
        )
        .all();
      await recheck(identity, clinicId, actor);
      if (!results.length) throw new ApiFailure("clinic_not_found", 404);
      const rows = results.filter(
          (row) => row.id != null || row.office_row != null,
        ),
        visible = rows.slice(0, p.limit),
        last = visible.at(-1);
      const result = {
        queue: projectClinicQueue(results[0], range, stamp),
        arrivalRequests: results[0].arrivalRequests,
        queuePolicy: results[0].queuePolicy,
        queueRevision: results[0].queueRevision,
        appointments: visible
          .filter((row) => row.source === "patient")
          .map((row) =>
            projectStaffAppointment(
              {
                ...row,
                queue_rank:
                  row.queueGroup === 1 ? row.queueOrder : row.queue_rank,
              },
              actor,
            ),
          ),
        officeAppointments: visible
          .filter((row) => row.source === "office")
          .map((row) =>
            projectOffice(
              {
                ...JSON.parse(row.office_row),
                queue_rank:
                  row.queueGroup === 1
                    ? row.queueOrder
                    : JSON.parse(row.office_row).queue_rank,
              },
              actor,
            ),
          ),
        nextAfter:
          rows.length > p.limit
            ? encode([
                last.queueGroup,
                last.queueOrder,
                last.id ?? JSON.parse(last.office_row).id,
                last.source,
              ])
            : null,
      };
      if (!validateStaffQueue(result))
        throw new ApiFailure("temporarily_unavailable", 503);
      return result;
    },
  };
}
