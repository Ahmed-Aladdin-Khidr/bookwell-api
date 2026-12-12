import validateCreate from "@aladdin/bookwell-contract/validators/slot-create";
import validateManaged from "@aladdin/bookwell-contract/validators/managed-slot";
import validateManagedPage from "@aladdin/bookwell-contract/validators/managed-slot-page";
import validatePublicPage from "@aladdin/bookwell-contract/validators/public-slot-page";
import { ApiFailure } from "../../errors.mjs";
const horizon = 90 * 86400000;
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const slugPattern =
  /^clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const clinician = "('practitioner','dentist')";
const publicColumns =
  "s.id,s.public_name AS publicName,s.public_name_ar AS publicNameAr,s.starts_at AS startsAt,s.ends_at AS endsAt,s.kind";
const managedColumns =
  publicColumns + ",s.practitioner_id AS practitionerId,s.status";
const activeTarget = `EXISTS (SELECT 1 FROM clinic_memberships target WHERE target.clinic_id=s.clinic_id AND target.account_id=s.practitioner_id AND target.role IN ${clinician}) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=s.practitioner_identity_hash)`;
const writeGuard = `EXISTS (SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=? AND actor.account_id=? AND (actor.is_owner=1 OR (actor.account_id=? AND actor.role IN ${clinician}))) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)`;
const readGuard = `EXISTS (SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=s.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist' OR (actor.role IN ${clinician} AND actor.account_id=s.practitioner_id))) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)`;
function integer(value, fallback, maximum) {
  if (value == null) return fallback;
  if (
    !["string", "number"].includes(typeof value) ||
    (typeof value === "string" && !/^\d{1,16}$/.test(value))
  )
    throw new ApiFailure("invalid_pagination", 400);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > maximum)
    throw new ApiFailure("invalid_pagination", 400);
  return n;
}
function cursor(value) {
  if (value == null) return [0, ""];
  if (
    typeof value !== "string" ||
    value.length > 128 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    throw new ApiFailure("invalid_pagination", 400);
  try {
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
      encodeCursor(pair) !== value
    )
      throw Error();
    return pair;
  } catch {
    throw new ApiFailure("invalid_pagination", 400);
  }
}
function encodeCursor(pair) {
  return btoa(JSON.stringify(pair))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
function paging(options, now) {
  if (
    Object.keys(options).some(
      (key) => !["from", "after", "limit"].includes(key),
    )
  )
    throw new ApiFailure("invalid_pagination", 400);
  const limit = integer(options.limit, 20, 50);
  if (limit < 1) throw new ApiFailure("invalid_pagination", 400);
  return {
    from: Math.max(now, integer(options.from, now, Number.MAX_SAFE_INTEGER)),
    to: now + horizon,
    after: cursor(options.after),
    limit,
  };
}
function page(rows, limit, validate) {
  const slots = rows.slice(0, limit).map((row) => ({ ...row }));
  const last = slots.at(-1);
  const result = {
    slots,
    nextAfter:
      rows.length > limit ? encodeCursor([last.startsAt, last.id]) : null,
  };
  if (!validate(result)) throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
export function publicAvailability(database, { now = Date.now } = {}) {
  return {
    async getPublicSlot(slug, id) {
      if (
        typeof slug !== "string" ||
        !slugPattern.test(slug) ||
        typeof id !== "string" ||
        !uuid.test(id)
      )
        throw new ApiFailure("slot_not_found", 404);
      const stamp = now();
      const row = await database
        .prepare(
          `SELECT ${publicColumns} FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id JOIN clinic_directory_profiles d ON d.clinic_id=c.id WHERE c.slug=? AND s.id=? AND c.directory_visible=1 AND c.platform_paused=0 AND s.status='open' AND ${activeTarget} AND s.starts_at>=? AND s.starts_at<=?`,
        )
        .bind(slug, id, stamp, stamp + horizon)
        .first();
      if (!row) throw new ApiFailure("slot_not_found", 404);
      return page([row], 1, validatePublicPage).slots[0];
    },
    async listPublicSlots(slug, options = {}) {
      if (typeof slug !== "string" || !slugPattern.test(slug))
        throw new ApiFailure("clinic_not_found", 404);
      const p = paging(options, now());
      const clinic = await database
        .prepare(
          "SELECT c.id FROM clinics c JOIN clinic_directory_profiles d ON d.clinic_id=c.id WHERE c.slug=? AND c.directory_visible=1 AND c.platform_paused=0",
        )
        .bind(slug)
        .first();
      if (!clinic) throw new ApiFailure("clinic_not_found", 404);
      const { results } = await database
        .prepare(
          `SELECT ${publicColumns} FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id JOIN clinic_directory_profiles d ON d.clinic_id=c.id WHERE c.slug=? AND c.directory_visible=1 AND c.platform_paused=0 AND s.status='open' AND ${activeTarget} AND s.starts_at>=? AND s.starts_at<=? AND (s.starts_at>? OR (s.starts_at=? AND s.id>?)) ORDER BY s.starts_at,s.id LIMIT ?`,
        )
        .bind(
          slug,
          p.from,
          p.to,
          p.after[0],
          p.after[0],
          p.after[1],
          p.limit + 1,
        )
        .all();
      return page(results, p.limit, validatePublicPage);
    },
  };
}
export function d1Availability(
  database,
  { readUser, assertActive, hashIdentity, now = Date.now },
) {
  async function actor(identity, clinicId, write = false) {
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
        ![
          "practitioner",
          "dentist",
          ...(write ? [] : ["receptionist"]),
        ].includes(member.role))
    )
      throw new ApiFailure("staff_required", 403);
    return { id: user.id, hash, ...member };
  }
  async function getSlot(identity, clinicId, id, write = false) {
    const user = await actor(identity, clinicId, write);
    const row = await database
      .prepare(
        `SELECT ${managedColumns} FROM appointment_slots s WHERE s.clinic_id=? AND s.id=? AND ${readGuard}`,
      )
      .bind(clinicId, id, user.id, user.hash)
      .first();
    if (!row || (write && !user.isOwner && row.practitionerId !== user.id))
      throw new ApiFailure("slot_not_found", 404);
    if (!validateManaged(row))
      throw new ApiFailure("temporarily_unavailable", 503);
    return { ...row };
  }
  return {
    async listManagedSlots(identity, clinicId, options = {}) {
      const user = await actor(identity, clinicId),
        p = paging(options, now());
      const { results } = await database
        .prepare(
          `SELECT ${managedColumns} FROM appointment_slots s WHERE s.clinic_id=? AND ${readGuard} AND s.starts_at>=? AND s.starts_at<=? AND (s.starts_at>? OR (s.starts_at=? AND s.id>?)) ORDER BY s.starts_at,s.id LIMIT ?`,
        )
        .bind(
          clinicId,
          user.id,
          user.hash,
          p.from,
          p.to,
          p.after[0],
          p.after[0],
          p.after[1],
          p.limit + 1,
        )
        .all();
      await actor(identity, clinicId);
      return page(results, p.limit, validateManagedPage);
    },
    async createSlot(identity, clinicId, body) {
      const user = await actor(identity, clinicId, true);
      if (!validateCreate(body)) throw new ApiFailure("invalid_slot", 400);
      const input = {
        ...body,
        publicName: body.publicName.trim(),
        publicNameAr: body.publicNameAr.trim(),
      };
      if (!validateCreate(input)) throw new ApiFailure("invalid_slot", 400);
      if (!user.isOwner && input.practitionerId !== user.id)
        throw new ApiFailure("practitioner_required", 403);
      const target = await database
        .prepare(
          `SELECT a.firebase_uid FROM accounts a JOIN clinic_memberships m ON m.account_id=a.id WHERE m.clinic_id=? AND m.account_id=? AND m.role IN ${clinician}`,
        )
        .bind(clinicId, input.practitionerId)
        .first();
      if (!target) throw new ApiFailure("practitioner_required", 403);
      const targetHash = await hashIdentity(target.firebase_uid),
        end = input.startsAt + input.durationMinutes * 60000;
      if (
        await database
          .prepare(
            "SELECT identity_hash FROM deleted_identities WHERE identity_hash=?",
          )
          .bind(targetHash)
          .first()
      )
        throw new ApiFailure("practitioner_required", 403);
      const replay = await database
        .prepare(
          "SELECT id FROM appointment_slots WHERE clinic_id=? AND created_by=? AND request_id=?",
        )
        .bind(clinicId, user.id, input.requestId)
        .first();
      if (!replay) {
        const stamp = now();
        if (
          input.startsAt < stamp ||
          input.startsAt > stamp + horizon ||
          !Number.isSafeInteger(end)
        )
          throw new ApiFailure("invalid_slot_time", 400);
        await database
          .prepare(
            `INSERT INTO appointment_slots (id,clinic_id,practitioner_id,practitioner_identity_hash,created_by,request_id,public_name,public_name_ar,starts_at,ends_at,kind) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${writeGuard} AND EXISTS (SELECT 1 FROM clinic_memberships target WHERE target.clinic_id=? AND target.account_id=? AND target.role IN ${clinician}) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND NOT EXISTS (SELECT 1 FROM appointment_slots s WHERE s.practitioner_id=? AND s.status IN ('open','booked') AND ${activeTarget} AND s.starts_at<? AND s.ends_at>?) ON CONFLICT(clinic_id,created_by,request_id) DO NOTHING`,
          )
          .bind(
            crypto.randomUUID(),
            clinicId,
            input.practitionerId,
            targetHash,
            user.id,
            input.requestId,
            input.publicName,
            input.publicNameAr,
            input.startsAt,
            end,
            input.kind,
            clinicId,
            user.id,
            input.practitionerId,
            user.hash,
            clinicId,
            input.practitionerId,
            targetHash,
            input.practitionerId,
            end,
            input.startsAt,
          )
          .run();
      }
      await actor(identity, clinicId, true);
      const record = await database
        .prepare(
          "SELECT id FROM appointment_slots WHERE clinic_id=? AND created_by=? AND request_id=?",
        )
        .bind(clinicId, user.id, input.requestId)
        .first();
      if (!record) throw new ApiFailure("slot_conflict", 409);
      const result = await getSlot(identity, clinicId, record.id, true);
      if (
        result.practitionerId !== input.practitionerId ||
        result.publicName !== input.publicName ||
        result.publicNameAr !== input.publicNameAr ||
        result.startsAt !== input.startsAt ||
        result.endsAt !== end ||
        result.kind !== input.kind
      )
        throw new ApiFailure("idempotency_conflict", 409);
      return result;
    },
    async cancelSlot(identity, clinicId, id) {
      if (!uuid.test(id)) throw new ApiFailure("slot_not_found", 404);
      const user = await actor(identity, clinicId, true),
        existing = await getSlot(identity, clinicId, id, true);
      if (existing.status === "cancelled") return existing;
      if (existing.status !== "open" || existing.startsAt < now())
        throw new ApiFailure("slot_conflict", 409);
      const result = await database
        .prepare(
          `UPDATE appointment_slots SET status='cancelled' WHERE clinic_id=? AND id=? AND status='open' AND starts_at>=? AND ${writeGuard}`,
        )
        .bind(
          clinicId,
          id,
          now(),
          clinicId,
          user.id,
          existing.practitionerId,
          user.hash,
        )
        .run();
      const updated = await getSlot(identity, clinicId, id, true);
      if (!result.meta.changes && updated.status !== "cancelled")
        throw new ApiFailure("slot_conflict", 409);
      return updated;
    },
  };
}
