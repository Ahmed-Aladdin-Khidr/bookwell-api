import validateStart from "@aladdin/bookwell-contract/validators/calendly-connect-start";
import validateComplete from "@aladdin/bookwell-contract/validators/calendly-connect-complete";
import validateDisconnect from "@aladdin/bookwell-contract/validators/calendly-disconnect";
import validateConnection from "@aladdin/bookwell-contract/validators/calendly-connection";
import { ApiFailure } from "../../errors.mjs";
import {
  d1CalendlyOAuthAttempts,
  calendlyGuard,
} from "./d1-oauth-attempts.mjs";
import {
  createAuthorizationAttempt,
  buildAuthorizationUrl,
  openSecretRecord,
  sealSecretRecord,
} from "./oauth-security.mjs";
import {
  calendlyProvider,
  CalendlyProviderFailure,
} from "./provider-client.mjs";
const conflict = () => new ApiFailure("calendly_connection_conflict", 409);
const notReady = () => new ApiFailure("calendly_reconnect_required", 409);
const hashPattern = /^[A-Za-z0-9_-]{43}$/;
export function d1CalendlyConnections(database, options) {
  const {
    readUser,
    assertActive,
    clientId,
    clientSecret,
    secretKey,
    now = Date.now,
  } = options;
  const { authorizeScope: actor } = d1CalendlyOAuthAttempts(database, {
    readUser,
    assertActive,
    clientId,
    secretKey,
    now,
  });
  const remote =
    options.provider || calendlyProvider({ clientId, clientSecret, now });
  const scope = (clinicId, user) => ({ clinicId, practitionerId: user.id });
  const row = (clinicId, id) =>
    database
      .prepare(
        "SELECT * FROM calendly_connections WHERE clinic_id=? AND practitioner_id=?",
      )
      .bind(clinicId, id)
      .first();
  async function pending(clinicId, id) {
    return database
      .prepare(
        "SELECT * FROM calendly_oauth_attempts WHERE clinic_id=? AND practitioner_id=? AND begin_request_id IS NOT NULL ORDER BY rowid DESC LIMIT 1",
      )
      .bind(clinicId, id)
      .first();
  }
  async function revocationPending(clinicId, id) {
    return Boolean(
      await database
        .prepare(
          "SELECT 1 AS pending FROM calendly_revocations WHERE clinic_id=? AND practitioner_id=? LIMIT 1",
        )
        .bind(clinicId, id)
        .first(),
    );
  }
  async function projection(clinicId, user) {
    const current = await row(clinicId, user.id),
      attempt = await pending(clinicId, user.id),
      active =
        attempt &&
        attempt.consumed_at === null &&
        attempt.expires_at > now() &&
        attempt.base_version === (current?.version || 0);
    const status = active
      ? attempt.sealed_code
        ? "pending_confirmation"
        : "authorizing"
      : current?.status || "not_connected";
    const value = {
      status,
      version: current?.version || 0,
      providerName:
        current?.status === "connected" ? current.provider_name : null,
      providerEmail:
        current?.status === "connected" ? current.provider_email : null,
      connectedAt:
        current?.status === "connected" ? current.connected_at : null,
      authorizationExpiresAt: active ? attempt.expires_at : null,
      revocationPending: await revocationPending(clinicId, user.id),
    };
    if (!validateConnection(value))
      throw new ApiFailure("temporarily_unavailable", 503);
    return value;
  }
  async function existingCommand(clinicId, user, requestId, kind) {
    const command = await database
      .prepare(
        "SELECT * FROM calendly_connection_commands WHERE practitioner_id=? AND request_id=?",
      )
      .bind(user.id, requestId)
      .first();
    if (!command) return null;
    if (
      command.clinic_id !== clinicId ||
      command.identity_hash !== user.hash ||
      command.kind !== kind
    )
      throw conflict();
    if (command.phase === "completed") return projection(clinicId, user);
    const current = await row(clinicId, user.id);
    if (
      current?.last_request_id === requestId &&
      current.version === command.expected_version + 1
    )
      return projection(clinicId, user);
    if (command.phase === "processing" && command.lease_expires_at > now())
      throw new ApiFailure("calendly_processing", 409);
    throw new ApiFailure(
      command.failure_code || "calendly_reconnect_required",
      409,
    );
  }
  async function queueGrant(clinicId, userId, tokens, sourceKey) {
    const envelope = await sealSecretRecord(
      secretKey,
      { clinicId, practitionerId: userId },
      "oauth_tokens",
      tokens,
    );
    await database
      .prepare(
        "INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        sourceKey,
        clinicId,
        userId,
        JSON.stringify(envelope),
        now(),
      )
      .run();
  }
  async function drain({ clinicId, practitionerId, limit = 3 } = {}) {
    const time = now(),
      own = clinicId !== undefined;
    const jobs = await database
      .prepare(
        "SELECT id FROM calendly_revocations WHERE retry_at<=?" +
          (own ? " AND clinic_id=? AND practitioner_id=?" : "") +
          " ORDER BY created_at,id LIMIT ?",
      )
      .bind(
        ...[
          time,
          ...(own ? [clinicId, practitionerId] : []),
          Math.min(3, Math.max(1, limit)),
        ],
      )
      .all();
    let completed = 0;
    for (const { id } of jobs.results) {
      const job = await database
        .prepare(
          "UPDATE calendly_revocations SET retry_at=?,attempts=attempts+1 WHERE id=? AND retry_at<=? RETURNING *",
        )
        .bind(time + 45000, id, time)
        .first();
      if (!job) continue;
      try {
        const tokens = await openSecretRecord(
          secretKey,
          { clinicId: job.clinic_id, practitionerId: job.practitioner_id },
          "oauth_tokens",
          JSON.parse(job.sealed_tokens),
        );
        const active = await row(job.clinic_id, job.practitioner_id);
        if (active?.status === "connected" && active.sealed_tokens) {
          const live = await database
            .prepare(`SELECT 1 AS allowed WHERE ${calendlyGuard(true)}`)
            .bind(job.clinic_id, job.practitioner_id, active.identity_hash)
            .first();
          if (live) {
            const current = await openSecretRecord(
              secretKey,
              { clinicId: job.clinic_id, practitionerId: job.practitioner_id },
              "oauth_tokens",
              JSON.parse(active.sealed_tokens),
            );
            if (
              current.accessToken === tokens.accessToken ||
              current.refreshToken === tokens.refreshToken
            ) {
              await database
                .prepare("DELETE FROM calendly_revocations WHERE id=?")
                .bind(id)
                .run();
              completed++;
              continue;
            }
          }
        }
        if (!job.refresh_revoked) {
          await remote.revokeToken(tokens.refreshToken);
          await database
            .prepare(
              "UPDATE calendly_revocations SET refresh_revoked=1 WHERE id=?",
            )
            .bind(id)
            .run();
        }
        if (!job.access_revoked) {
          await remote.revokeToken(tokens.accessToken);
          await database
            .prepare(
              "UPDATE calendly_revocations SET access_revoked=1 WHERE id=?",
            )
            .bind(id)
            .run();
        }
        const removed = await database
          .prepare(
            "DELETE FROM calendly_revocations WHERE id=? AND refresh_revoked=1 AND access_revoked=1",
          )
          .bind(id)
          .run();
        completed += removed.meta?.changes || 0;
      } catch (error) {
        const delay = Math.min(
          3600000,
          Math.max(
            30000,
            error instanceof CalendlyProviderFailure && error.retryAfterSeconds
              ? error.retryAfterSeconds * 1000
              : 30000 * 2 ** Math.min(job.attempts, 7),
          ),
        );
        await database
          .prepare("UPDATE calendly_revocations SET retry_at=? WHERE id=?")
          .bind(now() + delay, id)
          .run();
      }
    }
    return { completed };
  }
  async function restoreAuthorization(
    replay,
    { identity, clinicId, user, bindingHash, base, time },
  ) {
    if (replay) {
      if (
        replay.clinic_id !== clinicId ||
        replay.browser_binding_hash !== bindingHash ||
        replay.identity_hash !== user.hash ||
        replay.consumed_at !== null ||
        replay.expires_at <= time ||
        replay.base_version !== base
      )
        throw conflict();
      if (replay.callback_at !== null)
        throw new ApiFailure("calendly_authorization_staged", 409);
      const saved = await openSecretRecord(
        secretKey,
        scope(clinicId, user),
        "oauth_attempt",
        JSON.parse(replay.sealed_verifier),
      );
      await actor(identity, clinicId);
      return {
        authorizationUrl: await buildAuthorizationUrl({
          clientId,
          state: saved.state,
          verifier: saved.verifier,
        }),
        expiresAt: replay.expires_at,
      };
    }
    return null;
  }
  async function failRefresh(clinicId, userId, version, nonce) {
    const id = "refresh-failed:" + clinicId + ":" + userId + ":" + nonce,
      time = now();
    await database.batch([
      database
        .prepare(
          "INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at) SELECT ?,?,clinic_id,practitioner_id,sealed_tokens,? FROM calendly_connections WHERE clinic_id=? AND practitioner_id=? AND version=? AND refresh_nonce=? AND sealed_tokens IS NOT NULL",
        )
        .bind(id, id, time, clinicId, userId, version, nonce),
      database
        .prepare(
          "UPDATE calendly_connections SET status='reconnect_required',version=version+1,sealed_tokens=NULL,provider_name=NULL,provider_email=NULL,connected_at=NULL,expires_at=NULL,refresh_nonce=NULL,refresh_started_at=NULL,refresh_lease_until=NULL,changed_at=? WHERE clinic_id=? AND practitioner_id=? AND version=? AND refresh_nonce=?",
        )
        .bind(time, clinicId, userId, version, nonce),
    ]);
  }
  async function ensureFresh(clinicId, user) {
    const current = await row(clinicId, user.id),
      time = now();
    if (current?.status !== "connected" || current.expires_at > time + 60000)
      return;
    const permitted = await database
      .prepare(`SELECT 1 AS allowed WHERE ${calendlyGuard()}`)
      .bind(clinicId, user.id, user.hash)
      .first();
    if (!permitted) return;
    if (current.refresh_nonce) {
      if (current.refresh_lease_until > time)
        throw new ApiFailure("calendly_processing", 409);
      await failRefresh(
        clinicId,
        user.id,
        current.version,
        current.refresh_nonce,
      );
      return;
    }
    const nonce = crypto.randomUUID();
    const claimed = await database
      .prepare(
        `UPDATE calendly_connections SET refresh_nonce=?,refresh_started_at=?,refresh_lease_until=? WHERE clinic_id=? AND practitioner_id=? AND version=? AND status='connected' AND refresh_nonce IS NULL AND ${calendlyGuard()} RETURNING sealed_tokens`,
      )
      .bind(
        nonce,
        time,
        time + 45000,
        clinicId,
        user.id,
        current.version,
        clinicId,
        user.id,
        user.hash,
      )
      .first();
    if (!claimed) throw new ApiFailure("calendly_processing", 409);
    let fresh,
      persisted = false;
    try {
      const previous = await openSecretRecord(
        secretKey,
        scope(clinicId, user),
        "oauth_tokens",
        JSON.parse(claimed.sealed_tokens),
      );
      fresh = await remote.refresh(previous.refreshToken);
      if (fresh.ownerUri !== previous.ownerUri) throw notReady();
      const profile = await remote.currentUser({
        accessToken: fresh.accessToken,
        ownerUri: fresh.ownerUri,
      });
      const envelope = await sealSecretRecord(
        secretKey,
        scope(clinicId, user),
        "oauth_tokens",
        fresh,
      );
      const result = await database
        .prepare(
          `UPDATE calendly_connections SET sealed_tokens=?,expires_at=?,provider_name=?,provider_email=?,refresh_nonce=NULL,refresh_started_at=NULL,refresh_lease_until=NULL WHERE clinic_id=? AND practitioner_id=? AND version=? AND refresh_nonce=? AND status='connected' AND ${calendlyGuard()}`,
        )
        .bind(
          JSON.stringify(envelope),
          fresh.expiresAt,
          profile.providerName,
          profile.providerEmail,
          clinicId,
          user.id,
          current.version,
          nonce,
          clinicId,
          user.id,
          user.hash,
        )
        .run();
      if (result.meta?.changes !== 1) throw conflict();
      persisted = true;
    } catch {
      if (fresh && !persisted)
        await queueGrant(
          clinicId,
          user.id,
          fresh,
          "refresh-lost:" + clinicId + ":" + user.id + ":" + nonce,
        );
      await failRefresh(clinicId, user.id, current.version, nonce);
    }
  }
  return {
    async getCalendlyConnection(identity, clinicId) {
      const user = await actor(identity, clinicId, { allowPaused: true });
      await ensureFresh(clinicId, user);
      const result = await projection(clinicId, user);
      await actor(identity, clinicId, { allowPaused: true });
      return result;
    },
    async beginCalendlyAuthorization(identity, clinicId, input, bindingHash) {
      if (!validateStart(input) || !hashPattern.test(bindingHash || ""))
        throw new ApiFailure("invalid_calendly_request", 400);
      const user = await actor(identity, clinicId),
        current = await row(clinicId, user.id),
        base = current?.version || 0,
        time = now();
      if (await revocationPending(clinicId, user.id))
        throw new ApiFailure("calendly_revocation_pending", 409);
      const replay = await database
        .prepare(
          "SELECT * FROM calendly_oauth_attempts WHERE practitioner_id=? AND begin_request_id=?",
        )
        .bind(user.id, input.requestId)
        .first();
      const restored = await restoreAuthorization(replay, {
        identity,
        clinicId,
        user,
        bindingHash,
        base,
        time,
      });
      if (restored) return restored;
      const attempt = await createAuthorizationAttempt({
        clientId,
        secretKey,
        scope: scope(clinicId, user),
        now: time,
      });
      let result;
      try {
        result = await database
          .prepare(
            `INSERT INTO calendly_oauth_attempts(state_hash,clinic_id,practitioner_id,identity_hash,sealed_verifier,created_at,expires_at,browser_binding_hash,begin_request_id,base_version) SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${calendlyGuard()} AND COALESCE((SELECT version FROM calendly_connections WHERE clinic_id=? AND practitioner_id=?),0)=? AND NOT EXISTS(SELECT 1 FROM calendly_revocations WHERE clinic_id=? AND practitioner_id=?) AND(SELECT COUNT(*) FROM calendly_oauth_attempts WHERE practitioner_id=? AND clinic_id<>? AND consumed_at IS NULL AND expires_at>?)<5`,
          )
          .bind(
            attempt.stateHash,
            clinicId,
            user.id,
            user.hash,
            JSON.stringify(attempt.sealedVerifier),
            time,
            attempt.expiresAt,
            bindingHash,
            input.requestId,
            base,
            clinicId,
            user.id,
            user.hash,
            clinicId,
            user.id,
            base,
            clinicId,
            user.id,
            user.id,
            clinicId,
            time,
          )
          .run();
      } catch {
        const existing = await database
          .prepare(
            "SELECT * FROM calendly_oauth_attempts WHERE practitioner_id=? AND begin_request_id=?",
          )
          .bind(user.id, input.requestId)
          .first();
        const restored = await restoreAuthorization(existing, {
          identity,
          clinicId,
          user,
          bindingHash,
          base,
          time,
        });
        if (restored) return restored;
        throw conflict();
      }
      if (result.meta?.changes !== 1) throw conflict();
      await actor(identity, clinicId);
      return {
        authorizationUrl: attempt.authorizationUrl,
        expiresAt: attempt.expiresAt,
      };
    },
    async completeCalendlyAuthorization(
      identity,
      clinicId,
      input,
      bindingHash,
    ) {
      if (!validateComplete(input) || !hashPattern.test(bindingHash || ""))
        throw new ApiFailure("invalid_calendly_request", 400);
      const user = await actor(identity, clinicId),
        replayed = await existingCommand(
          clinicId,
          user,
          input.requestId,
          "complete",
        );
      if (replayed) return replayed;
      if (await revocationPending(clinicId, user.id))
        throw new ApiFailure("calendly_revocation_pending", 409);
      const attempt = await pending(clinicId, user.id),
        time = now();
      if (
        !attempt ||
        attempt.browser_binding_hash !== bindingHash ||
        attempt.consumed_at !== null ||
        !attempt.sealed_code ||
        attempt.expires_at <= time
      )
        throw conflict();
      try {
        await database
          .prepare(
            "INSERT INTO calendly_connection_commands(practitioner_id,request_id,clinic_id,identity_hash,kind,phase,attempt_hash,browser_binding_hash,expected_version,created_at,lease_expires_at) VALUES(?,?,?,?,'complete','processing',?,?,?,?,?)",
          )
          .bind(
            user.id,
            input.requestId,
            clinicId,
            user.hash,
            attempt.state_hash,
            bindingHash,
            attempt.base_version,
            time,
            time + 45000,
          )
          .run();
      } catch {
        const replay = await existingCommand(
          clinicId,
          user,
          input.requestId,
          "complete",
        );
        if (replay) return replay;
        throw conflict();
      }
      let grant,
        persisted = false;
      try {
        const proof = await openSecretRecord(
            secretKey,
            scope(clinicId, user),
            "oauth_attempt",
            JSON.parse(attempt.sealed_verifier),
          ),
          staged = await openSecretRecord(
            secretKey,
            scope(clinicId, user),
            "oauth_attempt",
            JSON.parse(attempt.sealed_code),
          );
        await actor(identity, clinicId);
        grant = await remote.exchangeCode({
          code: staged.code,
          verifier: proof.verifier,
        });
        const profile = await remote.currentUser({
          accessToken: grant.accessToken,
          ownerUri: grant.ownerUri,
        });
        await actor(identity, clinicId);
        const envelope = await sealSecretRecord(
          secretKey,
          scope(clinicId, user),
          "oauth_tokens",
          grant,
        );
        const result = await database
          .prepare(
            `INSERT INTO calendly_connections(clinic_id,practitioner_id,identity_hash,version,status,sealed_tokens,provider_name,provider_email,connected_at,expires_at,changed_at,last_request_id) SELECT ?,?,?,?,'connected',?,?,?,?,?,?,? WHERE ${calendlyGuard()} AND COALESCE((SELECT version FROM calendly_connections WHERE clinic_id=? AND practitioner_id=?),0)=? AND EXISTS(SELECT 1 FROM calendly_connection_commands WHERE practitioner_id=? AND request_id=? AND phase='processing') AND NOT EXISTS(SELECT 1 FROM calendly_oauth_attempts WHERE clinic_id=? AND practitioner_id=? AND begin_request_id IS NOT NULL AND rowid>(SELECT rowid FROM calendly_oauth_attempts WHERE state_hash=?)) ON CONFLICT(clinic_id,practitioner_id) DO UPDATE SET identity_hash=excluded.identity_hash,version=excluded.version,status=excluded.status,sealed_tokens=excluded.sealed_tokens,provider_name=excluded.provider_name,provider_email=excluded.provider_email,connected_at=excluded.connected_at,expires_at=excluded.expires_at,changed_at=excluded.changed_at,last_request_id=excluded.last_request_id,refresh_nonce=NULL,refresh_started_at=NULL,refresh_lease_until=NULL WHERE calendly_connections.version=?`,
          )
          .bind(
            clinicId,
            user.id,
            user.hash,
            attempt.base_version + 1,
            JSON.stringify(envelope),
            profile.providerName,
            profile.providerEmail,
            now(),
            grant.expiresAt,
            now(),
            input.requestId,
            clinicId,
            user.id,
            user.hash,
            clinicId,
            user.id,
            attempt.base_version,
            user.id,
            input.requestId,
            clinicId,
            user.id,
            attempt.state_hash,
            attempt.base_version,
          )
          .run();
        if (result.meta?.changes !== 1) throw conflict();
        persisted = true;
        await database
          .prepare(
            "UPDATE calendly_connection_commands SET phase='completed' WHERE practitioner_id=? AND request_id=? AND phase='processing'",
          )
          .bind(user.id, input.requestId)
          .run();
        await actor(identity, clinicId);
        return projection(clinicId, user);
      } catch (error) {
        if (grant && !persisted)
          await queueGrant(
            clinicId,
            user.id,
            grant,
            "failed:" + clinicId + ":" + user.id + ":" + input.requestId,
          );
        const code =
          error instanceof ApiFailure
            ? error.code
            : error instanceof CalendlyProviderFailure
              ? error.category
              : "calendly_reconnect_required";
        await database
          .prepare(
            "UPDATE calendly_connection_commands SET phase='failed',failure_code=? WHERE practitioner_id=? AND request_id=? AND phase='processing'",
          )
          .bind(code, user.id, input.requestId)
          .run();
        throw error instanceof ApiFailure
          ? error
          : new ApiFailure(
              code,
              error instanceof CalendlyProviderFailure &&
                error.retryAfterSeconds
                ? 503
                : 409,
            );
      }
    },
    async disconnectCalendly(identity, clinicId, input) {
      if (!validateDisconnect(input))
        throw new ApiFailure("invalid_calendly_request", 400);
      const user = await actor(identity, clinicId, { allowPaused: true }),
        replayed = await existingCommand(
          clinicId,
          user,
          input.requestId,
          "disconnect",
        );
      if (replayed) return replayed;
      const time = now();
      try {
        await database
          .prepare(
            "INSERT INTO calendly_connection_commands(practitioner_id,request_id,clinic_id,identity_hash,kind,phase,expected_version,created_at,lease_expires_at) VALUES(?,?,?,?,'disconnect','processing',?,?,?)",
          )
          .bind(
            user.id,
            input.requestId,
            clinicId,
            user.hash,
            input.expectedVersion,
            time,
            time + 45000,
          )
          .run();
      } catch {
        const replay = await existingCommand(
          clinicId,
          user,
          input.requestId,
          "disconnect",
        );
        if (replay) return replay;
        throw conflict();
      }
      await drain({ clinicId, practitionerId: user.id, limit: 1 });
      await actor(identity, clinicId, { allowPaused: true });
      return projection(clinicId, user);
    },
    async maintainCalendlyConnections() {
      const time = now();
      const abandoned = await database
        .prepare(
          "SELECT clinic_id,practitioner_id,version,refresh_nonce FROM calendly_connections WHERE status='connected' AND refresh_nonce IS NOT NULL AND refresh_lease_until<=? LIMIT 3",
        )
        .bind(time)
        .all();
      for (const item of abandoned.results)
        await failRefresh(
          item.clinic_id,
          item.practitioner_id,
          item.version,
          item.refresh_nonce,
        );
      await database
        .prepare(
          "UPDATE calendly_connection_commands SET phase=CASE WHEN EXISTS(SELECT 1 FROM calendly_connections c WHERE c.clinic_id=calendly_connection_commands.clinic_id AND c.practitioner_id=calendly_connection_commands.practitioner_id AND c.last_request_id=calendly_connection_commands.request_id AND c.version=calendly_connection_commands.expected_version+1) THEN 'completed' ELSE 'failed' END,failure_code='calendly_reconnect_required' WHERE rowid IN(SELECT rowid FROM calendly_connection_commands WHERE phase='processing' AND lease_expires_at<=? LIMIT 100)",
        )
        .bind(time)
        .run();
      await database
        .prepare(
          "DELETE FROM calendly_oauth_attempts WHERE state_hash IN(SELECT state_hash FROM calendly_oauth_attempts WHERE expires_at<=? ORDER BY expires_at LIMIT 100)",
        )
        .bind(time - 3600000)
        .run();
      await database
        .prepare(
          "DELETE FROM calendly_connection_commands WHERE rowid IN(SELECT rowid FROM calendly_connection_commands WHERE phase<>'processing' AND created_at<=? ORDER BY created_at LIMIT 100)",
        )
        .bind(time - 30 * 86400000)
        .run();
      return drain();
    },
  };
}
