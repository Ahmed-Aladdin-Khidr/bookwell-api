import validateAccess from "@aladdin/bookwell-contract/validators/platform-access";
import validateOverview from "@aladdin/bookwell-contract/validators/platform-overview";
import validateClinic from "@aladdin/bookwell-contract/validators/platform-clinic";
import validatePage from "@aladdin/bookwell-contract/validators/platform-clinic-page";
import validateUpdate from "@aladdin/bookwell-contract/validators/platform-moderation-update";
import validateAudit from "@aladdin/bookwell-contract/validators/platform-audit-page";
import { identityHash } from "../accounts/d1-accounts.mjs";
import { ApiFailure } from "../../errors.mjs";
const columns =
  "id AS clinicId,name,slug,timezone,directory_visible,platform_paused,moderation_version";
function checked(validate, value) {
  if (!validate(value)) throw new ApiFailure("temporarily_unavailable", 503);
  return value;
}
function clinicFrom(row) {
  return checked(validateClinic, {
    clinicId: row.clinicId,
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    published: row.directory_visible === 1,
    moderationStatus: row.platform_paused === 1 ? "paused" : "active",
    moderationVersion: row.moderation_version,
  });
}
function pagination(options = {}) {
  if (Object.keys(options).some((key) => !["after", "limit"].includes(key)))
    throw new ApiFailure("invalid_pagination", 400);
  function integer(value, fallback, min, max) {
    if (value == null) return fallback;
    if (
      !["number", "string"].includes(typeof value) ||
      (typeof value === "string" && !/^\d{1,16}$/.test(value))
    )
      throw new ApiFailure("invalid_pagination", 400);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max)
      throw new ApiFailure("invalid_pagination", 400);
    return n;
  }
  return {
    after: integer(options.after, 0, 0, Number.MAX_SAFE_INTEGER),
    limit: integer(options.limit, 25, 1, 100),
  };
}
export function parseAdminUids(value) {
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) &&
      list.length <= 10 &&
      list.every(
        (uid) =>
          typeof uid === "string" &&
          uid.length > 0 &&
          uid.length <= 128 &&
          !/\s/.test(uid),
      )
      ? new Set(list)
      : new Set();
  } catch {
    return new Set();
  }
}
export function d1Platform(
  database,
  { adminUids = () => new Set(), auditKey, now = Date.now } = {},
) {
  async function authorized(identity) {
    if (
      !identity?.uid ||
      identity.emailVerified !== true ||
      !adminUids().has(identity.uid)
    )
      throw new ApiFailure("platform_admin_required", 403);
    const hash = await identityHash(identity.uid);
    if (
      await database
        .prepare(
          "SELECT identity_hash FROM deleted_identities WHERE identity_hash=?",
        )
        .bind(hash)
        .first()
    )
      throw new ApiFailure("identity_revoked", 403);
    if (!adminUids().has(identity.uid))
      throw new ApiFailure("platform_admin_required", 403);
    return hash;
  }
  async function actorKey(uid) {
    if (typeof auditKey !== "string" || auditKey.length < 32)
      throw new ApiFailure("service_not_ready", 503);
    const encoder = new TextEncoder(),
      key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(auditKey),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
    return Array.from(
      new Uint8Array(
        await crypto.subtle.sign(
          "HMAC",
          key,
          encoder.encode("bookwell:platform-admin:" + uid),
        ),
      ),
      (b) => b.toString(16).padStart(2, "0"),
    ).join("");
  }
  async function readClinic(id) {
    const row = await database
      .prepare(`SELECT ${columns} FROM clinics WHERE id=?`)
      .bind(id)
      .first();
    if (!row) throw new ApiFailure("clinic_not_found", 404);
    return clinicFrom(row);
  }
  return {
    async getPlatformAccess(identity) {
      await authorized(identity);
      return checked(validateAccess, { role: "platform_admin" });
    },
    async getPlatformOverview(identity) {
      await authorized(identity);
      const stamp = now(),
        row = await database
          .prepare(
            `SELECT
    (SELECT COUNT(*) FROM accounts) AS registeredAccounts,
    (SELECT COUNT(*) FROM clinics) AS clinics,
    (SELECT COUNT(*) FROM clinics WHERE directory_visible=1 AND platform_paused=0) AS publishedClinics,
    (SELECT COUNT(*) FROM clinics WHERE platform_paused=1) AS pausedClinics,
    (SELECT COUNT(*) FROM appointments WHERE status='scheduled') AS scheduledAppointments,
    (SELECT COUNT(*) FROM appointments WHERE status='checked_in') AS checkedInAppointments,
    (SELECT COUNT(*) FROM product_events WHERE received_at>=? AND received_at<=?) AS usageEventsLast24Hours`,
          )
          .bind(stamp - 86400000, stamp)
          .first();
      await authorized(identity);
      return checked(validateOverview, { ...row, generatedAt: stamp });
    },
    async getPlatformClinics(identity, options) {
      await authorized(identity);
      const { after, limit } = pagination(options);
      const { results } = await database
        .prepare(
          `SELECT ${columns} FROM clinics WHERE id>? ORDER BY id LIMIT ?`,
        )
        .bind(after, limit + 1)
        .all();
      await authorized(identity);
      const clinics = results.slice(0, limit).map(clinicFrom);
      return checked(validatePage, {
        clinics,
        nextAfter: results.length > limit ? clinics.at(-1).clinicId : null,
      });
    },
    async updatePlatformClinicModeration(identity, clinicId, input) {
      const hash = await authorized(identity);
      if (!Number.isSafeInteger(clinicId) || clinicId < 1)
        throw new ApiFailure("invalid_clinic", 400);
      if (!validateUpdate(input))
        throw new ApiFailure("invalid_moderation", 400);
      await readClinic(clinicId);
      const actor = await actorKey(identity.uid),
        stamp = now();
      await authorized(identity);
      await database
        .prepare(
          `INSERT INTO platform_moderation_audit (clinic_id,actor_key,request_id,status,reason,expected_version,version,result_json,occurred_at)
     SELECT id,?,?,?,?,?,moderation_version+1,json_object('clinicId',id,'name',name,'slug',slug,'timezone',timezone,'published',json(CASE directory_visible WHEN 1 THEN 'true' ELSE 'false' END),'moderationStatus',?,'moderationVersion',moderation_version+1),?
     FROM clinics WHERE id=? AND moderation_version=? AND NOT EXISTS(SELECT 1 FROM platform_moderation_audit WHERE actor_key=? AND request_id=?) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)`,
        )
        .bind(
          actor,
          input.requestId,
          input.status,
          input.reason,
          input.expectedVersion,
          input.status,
          stamp,
          clinicId,
          input.expectedVersion,
          actor,
          input.requestId,
          hash,
        )
        .run();
      await authorized(identity);
      const audit = await database
        .prepare(
          "SELECT clinic_id,status,reason,expected_version,result_json FROM platform_moderation_audit WHERE actor_key=? AND request_id=?",
        )
        .bind(actor, input.requestId)
        .first();
      if (
        !audit ||
        audit.clinic_id !== clinicId ||
        audit.status !== input.status ||
        audit.reason !== input.reason ||
        audit.expected_version !== input.expectedVersion
      )
        throw new ApiFailure("moderation_conflict", 409);
      return checked(validateClinic, JSON.parse(audit.result_json));
    },
    async getPlatformAudit(identity, options) {
      await authorized(identity);
      const { after, limit } = pagination(options);
      const { results } = await database
        .prepare(
          "SELECT id,clinic_id AS clinicId,actor_key AS actorKey,status,reason,version,occurred_at AS occurredAt FROM platform_moderation_audit WHERE id>? ORDER BY id LIMIT ?",
        )
        .bind(after, limit + 1)
        .all();
      await authorized(identity);
      const entries = results.slice(0, limit);
      return checked(validateAudit, {
        entries,
        nextAfter: results.length > limit ? entries.at(-1).id : null,
      });
    },
  };
}
