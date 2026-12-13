import { ApiFailure } from "../../errors.mjs";
import { hashOAuthState, sealSecretRecord } from "./oauth-security.mjs";
export function d1CalendlyCallback(database, { secretKey, now = Date.now }) {
  return async function stageCallback({
    state,
    code,
    denied = false,
    bindingHash,
  }) {
    const failure = () => new ApiFailure("calendly_callback_invalid", 400);
    let hash;
    try {
      hash = await hashOAuthState(state);
    } catch {
      throw failure();
    }
    if (
      typeof bindingHash !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(bindingHash) ||
      typeof denied !== "boolean" ||
      (denied
        ? code != null
        : typeof code !== "string" || !/^[A-Za-z0-9_-]{16,1024}$/.test(code))
    )
      throw failure();
    const time = now();
    const guard = `state_hash=? AND browser_binding_hash=? AND consumed_at IS NULL AND callback_at IS NULL AND created_at<=? AND expires_at>? AND EXISTS(SELECT 1 FROM clinic_memberships m JOIN clinics c ON c.id=m.clinic_id WHERE m.clinic_id=calendly_oauth_attempts.clinic_id AND m.account_id=calendly_oauth_attempts.practitioner_id AND m.role IN ('practitioner','dentist') AND c.platform_paused=0) AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=calendly_oauth_attempts.identity_hash)`;
    const row = await database
      .prepare(
        `SELECT clinic_id,practitioner_id FROM calendly_oauth_attempts WHERE ${guard}`,
      )
      .bind(hash, bindingHash, time, time)
      .first();
    if (!row) throw failure();
    const sealed = denied
      ? null
      : JSON.stringify(
          await sealSecretRecord(
            secretKey,
            { clinicId: row.clinic_id, practitionerId: row.practitioner_id },
            "oauth_attempt",
            { code, state },
          ),
        );
    const result = await database
      .prepare(
        `UPDATE calendly_oauth_attempts SET sealed_code=?,callback_at=?,consumed_at=CASE WHEN ?=1 THEN ? ELSE consumed_at END WHERE ${guard}`,
      )
      .bind(sealed, time, denied ? 1 : 0, time, hash, bindingHash, time, time)
      .run();
    if (result.meta?.changes !== 1) throw failure();
    return { staged: !denied };
  };
}
