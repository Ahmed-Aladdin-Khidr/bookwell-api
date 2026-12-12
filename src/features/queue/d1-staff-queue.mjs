import validateStaffQueue from "@aladdin/bookwell-contract/validators/staff-clinic-queue";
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
  let after = [-1, 0, ""];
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
        after.length !== 3 ||
        ![0, 1, 2].includes(after[0]) ||
        !Number.isSafeInteger(after[1]) ||
        after[1] < 1 ||
        typeof after[2] !== "string" ||
        !uuid.test(after[2]) ||
        encode(after) !== options.after
      )
        throw Error();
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
      // Aggregate totals and bounded private rows share one SQLite read snapshot.
      const { results } = await database
        .prepare(
          `WITH totals AS (
   SELECT SUM(CASE WHEN q.status='checked_in' THEN 1 ELSE 0 END) AS waiting,
    SUM(CASE WHEN q.status='in_consultation' THEN 1 ELSE 0 END) AS inConsultation,
    SUM(CASE WHEN q.status='scheduled' AND q.arrival_requested_at IS NOT NULL THEN 1 ELSE 0 END) AS arrivalRequests
   FROM clinics c LEFT JOIN appointments q ON q.clinic_id=c.id AND q.kind='clinic'
    AND(q.status='in_consultation' OR((q.status='checked_in' OR(q.status='scheduled' AND q.arrival_requested_at IS NOT NULL))AND q.starts_at>=? AND q.starts_at<?))
    AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=q.patient_identity_hash)
   WHERE c.id=? GROUP BY c.id
  ), entries AS (
   SELECT ${staffColumns},CASE WHEN a.status='in_consultation' THEN 0 WHEN a.status='checked_in' THEN 1 ELSE 2 END AS queueGroup,
    CASE WHEN a.status='scheduled' THEN a.arrival_requested_at ELSE COALESCE(a.checked_in_at,a.consultation_started_at,a.starts_at) END AS queueOrder
   ${staffJoin} WHERE a.clinic_id=? AND a.kind='clinic'
    AND(a.status='in_consultation' OR((a.status='checked_in' OR(a.status='scheduled' AND a.arrival_requested_at IS NOT NULL))AND a.starts_at>=? AND a.starts_at<?))
    AND ${staffScope} AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=a.patient_identity_hash)
  ) SELECT t.waiting,t.inConsultation,t.arrivalRequests,e.* FROM totals t LEFT JOIN (
    SELECT * FROM entries WHERE queueGroup>? OR(queueGroup=? AND queueOrder>?) OR(queueGroup=? AND queueOrder=? AND id>?)
    ORDER BY queueGroup,queueOrder,id LIMIT ?
  ) e ON 1=1 ORDER BY e.queueGroup,e.queueOrder,e.id`,
        )
        .bind(
          range.from,
          range.until,
          clinicId,
          clinicId,
          range.from,
          range.until,
          actor.id,
          actor.hash,
          p.after[0],
          p.after[0],
          p.after[1],
          p.after[0],
          p.after[1],
          p.after[2],
          p.limit + 1,
        )
        .all();
      await recheck(identity, clinicId, actor);
      if (!results.length) throw new ApiFailure("clinic_not_found", 404);
      const rows = results.filter((row) => row.id != null),
        visible = rows.slice(0, p.limit),
        last = visible.at(-1);
      const result = {
        queue: projectClinicQueue(results[0], range, stamp),
        arrivalRequests: results[0].arrivalRequests,
        appointments: visible.map((row) => projectStaffAppointment(row, actor)),
        nextAfter:
          rows.length > p.limit
            ? encode([last.queueGroup, last.queueOrder, last.id])
            : null,
      };
      if (!validateStaffQueue(result))
        throw new ApiFailure("temporarily_unavailable", 503);
      return result;
    },
  };
}
