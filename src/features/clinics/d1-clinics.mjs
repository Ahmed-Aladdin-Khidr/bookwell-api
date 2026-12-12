import validateClinic from "@aladdin/bookwell-contract/validators/clinic-create";
import { ApiFailure } from "../../errors.mjs";
const fields =
  "c.id AS clinicId,c.name,c.slug,c.timezone,m.role,m.is_owner AS isOwner";
const wire = (row) => ({ ...row, isOwner: row.isOwner === 1 });
export function d1Clinics(database, { readUser, assertActive }) {
  return {
    async memberships(user) {
      const { results } = await database
        .prepare(
          `SELECT ${fields} FROM clinics c JOIN clinic_memberships m ON m.clinic_id=c.id WHERE m.account_id=? ORDER BY c.id`,
        )
        .bind(user.id)
        .all();
      return results.map(wire);
    },
    async createClinic(identity, body) {
      if (!validateClinic(body)) throw new ApiFailure("invalid_clinic", 400);
      const input = {
        ...body,
        name: body.name.trim(),
        timezone: body.timezone.trim(),
      };
      if (!validateClinic(input) || input.timezone.length > 64)
        throw new ApiFailure("invalid_clinic", 400);
      try {
        new Intl.DateTimeFormat("en", { timeZone: input.timezone });
      } catch {
        throw new ApiFailure("invalid_timezone", 400);
      }
      const user = await readUser(identity),
        hash = await assertActive(identity);
      await database.batch([
        database
          .prepare(
            "INSERT INTO clinics (creator_id,request_id,name,slug,timezone) SELECT ?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) ON CONFLICT(creator_id,request_id) DO NOTHING",
          )
          .bind(
            user.id,
            input.requestId,
            input.name,
            "clinic-" + crypto.randomUUID(),
            input.timezone,
            hash,
          ),
        database
          .prepare(
            "INSERT INTO clinic_memberships (clinic_id,account_id,role,is_owner) SELECT id,?,'practitioner',1 FROM clinics WHERE creator_id=? AND request_id=? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?) ON CONFLICT(clinic_id,account_id) DO NOTHING",
          )
          .bind(user.id, user.id, input.requestId, hash),
      ]);
      await assertActive(identity);
      const row = await database
        .prepare(
          `SELECT ${fields} FROM clinics c JOIN clinic_memberships m ON m.clinic_id=c.id WHERE c.creator_id=? AND c.request_id=? AND m.account_id=?`,
        )
        .bind(user.id, input.requestId, user.id)
        .first();
      if (!row) throw new ApiFailure("temporarily_unavailable", 503);
      if (row.name !== input.name || row.timezone !== input.timezone)
        throw new ApiFailure("idempotency_conflict", 409);
      return wire(row);
    },
  };
}
