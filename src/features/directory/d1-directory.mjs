import {normalizePublishedPhones} from "./public-phones.mjs";
import validateUpdate from "@aladdin/bookwell-contract/validators/directory-update";
import validatePage from "@aladdin/bookwell-contract/validators/directory-page";
import validatePublic from "@aladdin/bookwell-contract/validators/public-clinic";
import { ApiFailure } from "../../errors.mjs";
const slugPattern =
  /^clinic-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ownerGuard =
  "EXISTS (SELECT 1 FROM clinic_memberships p WHERE p.clinic_id=? AND p.account_id=? AND p.is_owner=1) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)";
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
function filter(value, max) {
  if (value == null) return "";
  if (typeof value !== "string" || Array.from(value).length > max)
    throw new ApiFailure("invalid_filters", 400);
  return value.trim();
}
function profileFrom(row) {
  return normalizePublishedPhones(JSON.parse(row.profile_json));
}
function checkedPublic(row) {
  const result = {
    clinicId: row.clinicId,
    slug: row.slug,
    timezone: row.timezone,
    profile: profileFrom(row),
  };
  if (!validatePublic(result))
    throw new ApiFailure("temporarily_unavailable", 503);
  return result;
}
export function publicDirectory(database) {
  return {
    async list(options = {}) {
      const limit = integer(options.limit, 12, 1, 50),
        after = integer(options.after, 0, 0, Number.MAX_SAFE_INTEGER),
        specialty = filter(options.specialty, 80),
        location = filter(options.location, 160);
      const { results } = await database
        .prepare(
          "SELECT c.id AS clinicId,c.slug,p.profile_json FROM clinics c JOIN clinic_directory_profiles p ON p.clinic_id=c.id WHERE c.directory_visible=1 AND c.platform_paused=0 AND c.id>? AND (?='' OR instr(lower(json_extract(p.profile_json,'$.specialty')),lower(?))>0 OR instr(lower(json_extract(p.profile_json,'$.specialtyAr')),lower(?))>0) AND (?='' OR instr(lower(json_extract(p.profile_json,'$.location')),lower(?))>0 OR instr(lower(json_extract(p.profile_json,'$.locationAr')),lower(?))>0) ORDER BY c.id LIMIT ?",
        )
        .bind(
          after,
          specialty,
          specialty,
          specialty,
          location,
          location,
          location,
          limit + 1,
        )
        .all();
      const clinics = results.slice(0, limit).map((row) => {
        const p = profileFrom(row);
        return {
          clinicId: row.clinicId,
          slug: row.slug,
          name: p.name,
          nameAr: p.nameAr,
          specialty: p.specialty,
          specialtyAr: p.specialtyAr,
          location: p.location,
          locationAr: p.locationAr,
        };
      });
      const page = {
        clinics,
        nextAfter: results.length > limit ? clinics.at(-1).clinicId : null,
      };
      if (!validatePage(page))
        throw new ApiFailure("temporarily_unavailable", 503);
      return page;
    },
    async get(slug) {
      if (typeof slug !== "string" || !slugPattern.test(slug))
        throw new ApiFailure("clinic_not_found", 404);
      const row = await database
        .prepare(
          "SELECT c.id AS clinicId,c.slug,c.timezone,p.profile_json FROM clinics c JOIN clinic_directory_profiles p ON p.clinic_id=c.id WHERE c.slug=? AND c.directory_visible=1 AND c.platform_paused=0",
        )
        .bind(slug)
        .first();
      if (!row) throw new ApiFailure("clinic_not_found", 404);
      return checkedPublic(row);
    },
  };
}
export function directorySettings(database, { readUser, assertActive }) {
  async function owner(identity, clinicId) {
    if (!Number.isSafeInteger(clinicId) || clinicId < 1)
      throw new ApiFailure("invalid_clinic", 400);
    const user = await readUser(identity),
      hash = await assertActive(identity),
      bindings = [clinicId, user.id, hash];
    const row = await database
      .prepare(`SELECT id FROM clinics WHERE id=? AND ${ownerGuard}`)
      .bind(clinicId, ...bindings)
      .first();
    if (!row) throw new ApiFailure("owner_required", 403);
    return bindings;
  }
  async function settings(identity, clinicId) {
    const bindings = await owner(identity, clinicId);
    const row = await database
      .prepare(
        `SELECT c.directory_visible,p.profile_json FROM clinics c LEFT JOIN clinic_directory_profiles p ON p.clinic_id=c.id WHERE c.id=? AND ${ownerGuard}`,
      )
      .bind(clinicId, ...bindings)
      .first();
    if (!row) throw new ApiFailure("owner_required", 403);
    const result = {
      published: row.directory_visible === 1,
      ...(row.profile_json ? { profile: profileFrom(row) } : {}),
    };
    if (!validateUpdate(result))
      throw new ApiFailure("temporarily_unavailable", 503);
    return result;
  }
  return {
    getClinicDirectorySettings: settings,
    async updateClinicDirectorySettings(identity, clinicId, body) {
      const bindings = await owner(identity, clinicId);
      if (
        !validateUpdate(body) ||
        (body.published && (!body.profile || body.confirmPublic !== true))
      )
        throw new ApiFailure("invalid_publication", 400);
      const input = {
        ...body,
        ...(body.profile
          ? {
              profile: normalizePublishedPhones(Object.fromEntries(
                Object.entries(body.profile).map(([k, v]) => [k, Array.isArray(v)?v.map(phone=>phone.trim()):v.trim()]),
              )),
            }
          : {}),
      };
      if (!validateUpdate(input))
        throw new ApiFailure("invalid_publication", 400);
      const writes = [];
      if (input.profile)
        writes.push(
          database
            .prepare(
              `INSERT INTO clinic_directory_profiles (clinic_id,profile_json) SELECT ?,? WHERE ${ownerGuard} ON CONFLICT(clinic_id) DO UPDATE SET profile_json=CASE WHEN ?=1 THEN json_patch(excluded.profile_json,json_object('additionalPublicPhones',json_extract(clinic_directory_profiles.profile_json,'$.additionalPublicPhones'))) ELSE excluded.profile_json END WHERE ${ownerGuard}`,
            )
            .bind(
              clinicId,
              JSON.stringify(input.profile),
              ...bindings,
              Object.hasOwn(body.profile, "additionalPublicPhones") ? 0 : 1,
              ...bindings,
            ),
        );
      writes.push(
        database
          .prepare(
            `UPDATE clinics SET directory_visible=? WHERE id=? AND ${ownerGuard} AND (?=0 OR EXISTS (SELECT 1 FROM clinic_directory_profiles d WHERE d.clinic_id=clinics.id))`,
          )
          .bind(
            input.published ? 1 : 0,
            clinicId,
            ...bindings,
            input.published ? 1 : 0,
          ),
      );
      await database.batch(writes);
      return settings(identity, clinicId);
    },
  };
}
