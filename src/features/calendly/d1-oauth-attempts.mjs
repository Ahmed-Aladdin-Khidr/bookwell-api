import { ApiFailure } from "../../errors.mjs";
import {
  createAuthorizationAttempt,
  hashOAuthState,
  openSecretRecord,
} from "./oauth-security.mjs";
export function calendlyGuard(allowPaused = false) {
  return `EXISTS(SELECT 1 FROM clinic_memberships m JOIN clinics c ON c.id=m.clinic_id WHERE m.clinic_id=? AND m.account_id=? AND m.role IN ('practitioner','dentist') ${allowPaused ? "" : "AND c.platform_paused=0"}) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)`;
}
const live = calendlyGuard();
const unavailable = () =>
  new ApiFailure("calendly_connection_unavailable", 409);
// Dependency for the future OAuth service. No public route or provider exchange yet.
export function d1CalendlyOAuthAttempts(
  database,
  { readUser, assertActive, clientId, secretKey, now = Date.now },
) {
  async function actor(identity, clinicId, { allowPaused = false } = {}) {
    if (!Number.isSafeInteger(clinicId) || clinicId < 1) throw unavailable();
    const user = await readUser(identity),
      hash = await assertActive(identity);
    const row = await database
      .prepare(`SELECT 1 AS allowed WHERE ${calendlyGuard(allowPaused)}`)
      .bind(clinicId, user.id, hash)
      .first();
    if (!row) throw unavailable();
    return { id: user.id, hash };
  }
  return {
    authorizeScope: actor,
    async begin(identity, clinicId) {
      const user = await actor(identity, clinicId),
        time = now(),
        scope = { clinicId, practitionerId: user.id };
      const attempt = await createAuthorizationAttempt({
        clientId,
        secretKey,
        scope,
        now: time,
      });
      const result = await database
        .prepare(
          `INSERT INTO calendly_oauth_attempts(state_hash,clinic_id,practitioner_id,identity_hash,sealed_verifier,created_at,expires_at) SELECT ?,?,?,?,?,?,? WHERE ${live} AND (SELECT COUNT(*) FROM calendly_oauth_attempts WHERE practitioner_id=? AND consumed_at IS NULL AND expires_at>?)<5`,
        )
        .bind(
          attempt.stateHash,
          clinicId,
          user.id,
          user.hash,
          JSON.stringify(attempt.sealedVerifier),
          time,
          attempt.expiresAt,
          clinicId,
          user.id,
          user.hash,
          user.id,
          time,
        )
        .run();
      if (result.meta?.changes !== 1) throw unavailable();
      await actor(identity, clinicId);
      return {
        authorizationUrl: attempt.authorizationUrl,
        expiresAt: attempt.expiresAt,
      };
    },
    async consume(identity, clinicId, state) {
      const user = await actor(identity, clinicId),
        time = now();
      let hash;
      try {
        hash = await hashOAuthState(state);
      } catch {
        throw unavailable();
      }
      const row = await database
        .prepare(
          `UPDATE calendly_oauth_attempts SET consumed_at=? WHERE state_hash=? AND clinic_id=? AND practitioner_id=? AND identity_hash=? AND consumed_at IS NULL AND created_at<=? AND expires_at>? AND ${live} RETURNING sealed_verifier`,
        )
        .bind(
          time,
          hash,
          clinicId,
          user.id,
          user.hash,
          time,
          time,
          clinicId,
          user.id,
          user.hash,
        )
        .first();
      if (!row) throw unavailable();
      await actor(identity, clinicId);
      try {
        const { verifier } = await openSecretRecord(
          secretKey,
          { clinicId, practitionerId: user.id },
          "oauth_attempt",
          JSON.parse(row.sealed_verifier),
        );
        if (
          typeof verifier !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(verifier)
        )
          throw unavailable();
        return { verifier };
      } catch {
        throw unavailable();
      }
    },
  };
}
