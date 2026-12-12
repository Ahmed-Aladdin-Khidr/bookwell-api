import validateCreate from "@aladdin/bookwell-contract/validators/invitation-create";
import validateAccept from "@aladdin/bookwell-contract/validators/invitation-accept";
import { ApiFailure } from "../../errors.mjs";
const ownerGuard =
  "EXISTS (SELECT 1 FROM clinic_memberships p WHERE p.clinic_id=? AND p.account_id=? AND p.is_owner=1) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash=?)";
const membershipFields =
  "c.id AS clinicId,c.name,c.slug,c.timezone,m.role,m.is_owner AS isOwner";
const invitationColumns = "id,email,role,status,expires_at";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const normalizedEmail = (value) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";
const wireInvitation = (row, time) => ({
  id: row.id,
  email: row.email,
  role: row.role,
  status:
    row.status === "pending" && row.expires_at <= time ? "expired" : row.status,
  expiresAt: row.expires_at,
});
async function tokenHash(token) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  );
  return Array.from(new Uint8Array(digest), (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}
async function deriveToken(row, secret) {
  if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(secret))
    throw new ApiFailure("service_not_ready", 503);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(
      JSON.stringify([
        "bookwell-staff-v1",
        row.id,
        row.clinic_id,
        row.creator_id,
        row.request_id,
      ]),
    ),
  );
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}
function numberOption(value, fallback, min, max) {
  if (value == null) return fallback;
  if (typeof value === "string" && !/^\d{1,16}$/.test(value))
    throw new ApiFailure("invalid_pagination", 400);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max)
    throw new ApiFailure("invalid_pagination", 400);
  return n;
}
export function d1Staff(
  database,
  { readUser, assertActive, invitationKey, now = () => Date.now() },
) {
  async function owner(identity, clinicId) {
    if (!Number.isSafeInteger(clinicId) || clinicId < 1)
      throw new ApiFailure("invalid_clinic", 400);
    const user = await readUser(identity),
      hash = await assertActive(identity);
    if (
      !(await database
        .prepare(
          "SELECT account_id FROM clinic_memberships WHERE clinic_id=? AND account_id=? AND is_owner=1",
        )
        .bind(clinicId, user.id)
        .first())
    )
      throw new ApiFailure("owner_required", 403);
    return { user, hash, bindings: [clinicId, user.id, hash] };
  }
  async function membership(identity, user, clinicId) {
    await assertActive(identity);
    const row = await database
      .prepare(
        `SELECT ${membershipFields} FROM clinics c JOIN clinic_memberships m ON m.clinic_id=c.id WHERE c.id=? AND m.account_id=?`,
      )
      .bind(clinicId, user.id)
      .first();
    if (!row) throw new ApiFailure("invitation_unavailable", 404);
    return { ...row, isOwner: row.isOwner === 1 };
  }
  return {
    async getStaff(identity, clinicId, options = {}) {
      const actor = await owner(identity, clinicId),
        limit = numberOption(options.limit, 25, 1, 100),
        after = numberOption(options.after, 0, 0, Number.MAX_SAFE_INTEGER);
      const { results } = await database
        .prepare(
          `SELECT a.id AS accountId,a.name,a.email,m.role,m.is_owner AS isOwner FROM clinic_memberships m JOIN accounts a ON a.id=m.account_id WHERE m.clinic_id=? AND m.role IN ('practitioner','dentist','receptionist') AND a.id>? AND ${ownerGuard} ORDER BY a.id LIMIT ?`,
        )
        .bind(clinicId, after, ...actor.bindings, limit + 1)
        .all();
      const members = results
        .slice(0, limit)
        .map((row) => ({ ...row, isOwner: row.isOwner === 1 }));
      return {
        members,
        nextAfter: results.length > limit ? members.at(-1).accountId : null,
      };
    },
    async getInvitations(identity, clinicId, options = {}) {
      const actor = await owner(identity, clinicId),
        limit = numberOption(options.limit, 25, 1, 100),
        after = options.after ?? "";
      if (after !== "" && (typeof after !== "string" || !uuid.test(after)))
        throw new ApiFailure("invalid_pagination", 400);
      const { results } = await database
        .prepare(
          `SELECT ${invitationColumns} FROM staff_invitations WHERE clinic_id=? AND id>? AND ${ownerGuard} ORDER BY id LIMIT ?`,
        )
        .bind(clinicId, after, ...actor.bindings, limit + 1)
        .all();
      const invitations = results
        .slice(0, limit)
        .map((row) => wireInvitation(row, now()));
      return {
        invitations,
        nextAfter: results.length > limit ? invitations.at(-1).id : null,
      };
    },
    async createInvitation(identity, clinicId, body) {
      const actor = await owner(identity, clinicId);
      const input =
        body && typeof body === "object"
          ? { ...body, email: normalizedEmail(body.email) }
          : body;
      if (
        !validateCreate(input) ||
        input.email === normalizedEmail(identity.email)
      )
        throw new ApiFailure("invalid_invitation", 400);
      const draft = {
        id: crypto.randomUUID(),
        clinic_id: clinicId,
        creator_id: actor.user.id,
        request_id: input.requestId,
      };
      const draftToken = await deriveToken(draft, invitationKey);
      await database
        .prepare(
          `INSERT INTO staff_invitations (id,clinic_id,creator_id,email,role,request_id,token_hash,expires_at) SELECT ?,?,?,?,?,?,?,? WHERE ${ownerGuard} ON CONFLICT(clinic_id,creator_id,request_id) DO NOTHING`,
        )
        .bind(
          draft.id,
          clinicId,
          actor.user.id,
          input.email,
          input.role,
          input.requestId,
          await tokenHash(draftToken),
          now() + 72 * 60 * 60 * 1000,
          ...actor.bindings,
        )
        .run();
      await owner(identity, clinicId);
      const row = await database
        .prepare(
          "SELECT * FROM staff_invitations WHERE clinic_id=? AND creator_id=? AND request_id=?",
        )
        .bind(clinicId, actor.user.id, input.requestId)
        .first();
      if (!row) throw new ApiFailure("temporarily_unavailable", 503);
      if (row.email !== input.email || row.role !== input.role)
        throw new ApiFailure("idempotency_conflict", 409);
      if (row.status !== "pending" || row.expires_at <= now())
        throw new ApiFailure("invitation_unavailable", 409);
      const token = await deriveToken(row, invitationKey);
      if ((await tokenHash(token)) !== row.token_hash)
        throw new ApiFailure("invitation_link_unavailable", 409);
      return { invitation: wireInvitation(row, now()), token };
    },
    async revokeInvitation(identity, clinicId, invitationId) {
      const actor = await owner(identity, clinicId);
      if (!uuid.test(invitationId))
        throw new ApiFailure("invalid_invitation", 400);
      await database
        .prepare(
          `UPDATE staff_invitations SET status='revoked' WHERE id=? AND clinic_id=? AND ${ownerGuard}`,
        )
        .bind(invitationId, clinicId, ...actor.bindings)
        .run();
      await owner(identity, clinicId);
      return { done: true };
    },
    async previewInvitation(identity, body) {
      if (!validateAccept(body))
        throw new ApiFailure("invalid_invitation", 400);
      const user = await readUser(identity);
      const recipientHash = await assertActive(identity);
      const digest = await tokenHash(body.token);
      const row = await database
        .prepare(
          "SELECT i.creator_id,a.firebase_uid FROM staff_invitations i JOIN accounts a ON a.id=i.creator_id WHERE i.token_hash=?",
        )
        .bind(digest)
        .first();
      if (!row) throw new ApiFailure("invitation_unavailable", 404);
      let issuerHash;
      try {
        issuerHash = await assertActive({
          uid: row.firebase_uid,
          emailVerified: true,
        });
      } catch (failure) {
        if (failure instanceof ApiFailure)
          throw new ApiFailure("invitation_unavailable", 404);
        throw failure;
      }
      const preview = await database
        .prepare(
          "SELECT i.clinic_id AS clinicId,c.name AS clinicName,i.role,i.expires_at AS expiresAt,i.status FROM staff_invitations i JOIN clinics c ON c.id=i.clinic_id WHERE i.token_hash=? AND i.email=? AND i.expires_at>? AND (i.status='pending' OR (i.status='accepted' AND i.accepted_account_id=? AND EXISTS (SELECT 1 FROM clinic_memberships current WHERE current.clinic_id=i.clinic_id AND current.account_id=?))) AND EXISTS (SELECT 1 FROM clinic_memberships owner WHERE owner.clinic_id=i.clinic_id AND owner.account_id=i.creator_id AND owner.is_owner=1) AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash IN (?,?))",
        )
        .bind(
          digest,
          normalizedEmail(identity.email),
          now(),
          user.id,
          user.id,
          recipientHash,
          issuerHash,
        )
        .first();
      if (!preview) throw new ApiFailure("invitation_unavailable", 404);
      return { ...preview };
    },
    async acceptInvitation(identity, body) {
      if (!validateAccept(body))
        throw new ApiFailure("invalid_invitation", 400);
      const user = await readUser(identity),
        hash = await assertActive(identity),
        digest = await tokenHash(body.token),
        email = normalizedEmail(identity.email),
        time = now();
      const row = await database
        .prepare("SELECT * FROM staff_invitations WHERE token_hash=?")
        .bind(digest)
        .first();
      if (
        !row ||
        row.email !== email ||
        row.status === "revoked" ||
        row.expires_at <= time
      )
        throw new ApiFailure("invitation_unavailable", 404);
      const issuer = await database
        .prepare(
          "SELECT a.firebase_uid FROM accounts a JOIN clinic_memberships m ON m.account_id=a.id WHERE a.id=? AND m.clinic_id=? AND m.is_owner=1",
        )
        .bind(row.creator_id, row.clinic_id)
        .first();
      if (!issuer) throw new ApiFailure("invitation_unavailable", 404);
      let issuerHash;
      try {
        issuerHash = await assertActive({
          uid: issuer.firebase_uid,
          emailVerified: true,
        });
      } catch (failure) {
        if (failure instanceof ApiFailure)
          throw new ApiFailure("invitation_unavailable", 404);
        throw failure;
      }
      if (row.status === "accepted") {
        if (row.accepted_account_id !== user.id)
          throw new ApiFailure("invitation_unavailable", 404);
        return membership(identity, user, row.clinic_id);
      }
      const eligible =
        "token_hash=? AND email=? AND status='pending' AND expires_at>? AND NOT EXISTS (SELECT 1 FROM deleted_identities WHERE identity_hash IN (?,?)) AND EXISTS (SELECT 1 FROM clinic_memberships p WHERE p.clinic_id=staff_invitations.clinic_id AND p.account_id=staff_invitations.creator_id AND p.is_owner=1) AND (staff_invitations.role='practitioner' OR NOT EXISTS(SELECT 1 FROM appointments active WHERE active.clinic_id=staff_invitations.clinic_id AND active.consulting_practitioner_id=? AND active.status='in_consultation'))";
      const bindings = [digest, email, time, hash, issuerHash, user.id];
      await database.batch([
        database
          .prepare(
            `INSERT INTO clinic_memberships (clinic_id,account_id,role,is_owner) SELECT clinic_id,?,role,0 FROM staff_invitations WHERE ${eligible} AND NOT EXISTS (SELECT 1 FROM staff_invitations newer WHERE newer.clinic_id=staff_invitations.clinic_id AND newer.accepted_account_id=? AND newer.status='accepted' AND newer.order_id>staff_invitations.order_id) ON CONFLICT(clinic_id,account_id) DO UPDATE SET role=excluded.role WHERE clinic_memberships.is_owner=0`,
          )
          .bind(user.id, ...bindings, user.id),
        database
          .prepare(
            `UPDATE staff_invitations SET status='accepted',accepted_account_id=? WHERE ${eligible} AND EXISTS (SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=staff_invitations.clinic_id AND m.account_id=?)`,
          )
          .bind(user.id, ...bindings, user.id),
      ]);
      const accepted = await database
        .prepare(
          "SELECT accepted_account_id FROM staff_invitations WHERE token_hash=? AND status='accepted'",
        )
        .bind(digest)
        .first();
      if (accepted?.accepted_account_id !== user.id) {
        if (row.role !== "practitioner") {
          const active = await database
            .prepare(
              "SELECT id FROM appointments WHERE clinic_id=? AND consulting_practitioner_id=? AND status='in_consultation' LIMIT 1",
            )
            .bind(row.clinic_id, user.id)
            .first();
          if (active) throw new ApiFailure("consultation_active", 409);
        }
        throw new ApiFailure("invitation_unavailable", 404);
      }
      return membership(identity, user, row.clinic_id);
    },
    async removeStaff(identity, clinicId, accountId) {
      const actor = await owner(identity, clinicId);
      if (!Number.isSafeInteger(accountId) || accountId < 1)
        throw new ApiFailure("invalid_account", 400);
      const target = await database
        .prepare(
          "SELECT m.is_owner,m.role,a.email FROM clinic_memberships m JOIN accounts a ON a.id=m.account_id WHERE m.clinic_id=? AND m.account_id=?",
        )
        .bind(clinicId, accountId)
        .first();
      if (target?.is_owner === 1)
        throw new ApiFailure("owner_cannot_be_removed", 409);
      if (target?.role === "patient")
        throw new ApiFailure("staff_not_found", 404);
      const noActiveConsultation =
        "NOT EXISTS(SELECT 1 FROM appointments active WHERE active.clinic_id=? AND active.consulting_practitioner_id=? AND active.status='in_consultation')";
      await database.batch([
        database
          .prepare(
            `UPDATE staff_invitations SET status='revoked' WHERE clinic_id=? AND (accepted_account_id=? OR email=? OR email IN (SELECT email FROM staff_invitations WHERE clinic_id=? AND accepted_account_id=?)) AND ${ownerGuard} AND ${noActiveConsultation}`,
          )
          .bind(
            clinicId,
            accountId,
            normalizedEmail(target?.email),
            clinicId,
            accountId,
            ...actor.bindings,
            clinicId,
            accountId,
          ),
        database
          .prepare(
            `DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=? AND is_owner=0 AND role IN ('practitioner','dentist','receptionist') AND ${ownerGuard} AND ${noActiveConsultation}`,
          )
          .bind(clinicId, accountId, ...actor.bindings, clinicId, accountId),
      ]);
      await owner(identity, clinicId);
      const active = await database
        .prepare(
          "SELECT id FROM appointments WHERE clinic_id=? AND consulting_practitioner_id=? AND status='in_consultation' LIMIT 1",
        )
        .bind(clinicId, accountId)
        .first();
      if (active) throw new ApiFailure("consultation_active", 409);
      return { done: true };
    },
  };
}
