import { ApiFailure } from "../../errors.mjs";
export const staffScope =
  "EXISTS (SELECT 1 FROM clinic_memberships actor WHERE actor.clinic_id=a.clinic_id AND actor.account_id=? AND (actor.is_owner=1 OR actor.role='receptionist' OR (actor.role IN ('practitioner','dentist') AND s.practitioner_id=actor.account_id))) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)";
export function createStaffAccess(database, { readUser, assertActive }) {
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
  return { staffActor, recheck };
}
