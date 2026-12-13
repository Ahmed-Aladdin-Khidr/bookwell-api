import validateTest from "@aladdin/bookwell-contract/validators/push-test";
import validateWeb from "@aladdin/bookwell-contract/validators/web-push-registration";
import validateAndroid from "@aladdin/bookwell-contract/validators/android-push-registration";
import validateDisable from "@aladdin/bookwell-contract/validators/push-disable";
import validateResult from "@aladdin/bookwell-contract/validators/push-installation";
import { ApiFailure } from "../../errors.mjs";
import { checkedWebSubscription, checkedAndroidToken } from "./policy.mjs";
import { sealPushDelivery } from "./encryption.mjs";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const conflict = () => new ApiFailure("push_installation_changed", 409);
export function d1PushInstallations(
  database,
  { readUser, assertActive, secret, sender, now = Date.now },
) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret))
    throw Error("push_storage_key_required");
  async function hash(value) {
    const bytes = Uint8Array.from(secret.match(/../g), (x) => parseInt(x, 16));
    const key = await crypto.subtle.importKey(
      "raw",
      bytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return Array.from(
      new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)),
      ),
      (x) => x.toString(16).padStart(2, "0"),
    ).join("");
  }
  async function actor(identity) {
    const user = await readUser(identity),
      identityHash = await assertActive(identity);
    return { id: user.id, identityHash };
  }
  async function row(id, account) {
    return database
      .prepare(
        "SELECT * FROM push_installations WHERE installation_id=? AND account_id=?",
      )
      .bind(id, account)
      .first();
  }
  function project(id, value) {
    const result = value
      ? {
          installationId: id,
          version: value.version,
          enabled: value.enabled === 1,
          transport: value.transport,
          language: value.language,
          updatedAt: value.updated_at,
        }
      : {
          installationId: id,
          version: 0,
          enabled: false,
          transport: null,
          language: "en",
          updatedAt: null,
        };
    if (!validateResult(result))
      throw new ApiFailure("temporarily_unavailable", 503);
    return result;
  }
  async function apply(identity, id, body, transport) {
    if (!uuid.test(id)) throw new ApiFailure("invalid_push_registration", 400);
    const current = await actor(identity),
      existing = await row(id, current.id),
      commandHash = await hash(
        JSON.stringify([
          transport,
          Object.fromEntries(
            Object.entries(body).sort(([a], [b]) => a.localeCompare(b)),
          ),
        ]),
      );
    if (existing?.last_request_id === body.requestId) {
      if (existing.last_command_hash !== commandHash) throw conflict();
      return project(id, existing);
    }
    if (
      (existing?.version ?? 0) !== body.expectedVersion ||
      body.expectedVersion >= Number.MAX_SAFE_INTEGER
    )
      throw conflict();
    const version = body.expectedVersion + 1,
      enabled = transport !== null;
    let credentials = null;
    if (transport === "webpush")
      credentials = await checkedWebSubscription({
        endpoint: body.endpoint,
        keys: { p256dh: body.p256dh, auth: body.auth },
      });
    if (transport === "fcm")
      credentials = { token: checkedAndroidToken(body.token) };
    const endpointHash = enabled
      ? await hash(
          transport + ":" + (credentials.endpoint ?? credentials.token),
        )
      : null;
    const sealed = enabled
      ? await sealPushDelivery(
          secret,
          { accountId: current.id, installationId: id, transport, version },
          credentials,
        )
      : null;
    await assertActive(identity);
    let changed;
    try {
      changed = await database
        .prepare(
          `INSERT INTO push_installations(installation_id,account_id,identity_hash,version,enabled,transport,language,endpoint_hash,sealed_credentials,last_request_id,last_command_hash,updated_at)
   SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?)
   ON CONFLICT(installation_id) DO UPDATE SET version=excluded.version,enabled=excluded.enabled,transport=excluded.transport,language=excluded.language,endpoint_hash=excluded.endpoint_hash,sealed_credentials=excluded.sealed_credentials,last_request_id=excluded.last_request_id,last_command_hash=excluded.last_command_hash,updated_at=excluded.updated_at
   WHERE push_installations.account_id=excluded.account_id AND push_installations.version=? AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=excluded.identity_hash)`,
        )
        .bind(
          id,
          current.id,
          current.identityHash,
          version,
          enabled ? 1 : 0,
          transport ?? existing?.transport ?? null,
          body.language ?? existing?.language ?? "en",
          endpointHash,
          sealed,
          body.requestId,
          commandHash,
          now(),
          current.identityHash,
          body.expectedVersion,
        )
        .run();
    } catch {
      throw conflict();
    }
    await assertActive(identity);
    const saved = await row(id, current.id);
    if (changed.meta.changes !== 1) {
      if (
        saved?.last_request_id === body.requestId &&
        saved.last_command_hash === commandHash
      )
        return project(id, saved);
      throw conflict();
    }
    return project(id, saved);
  }
  return {
    async getMyPushConfiguration(identity) {
      await actor(identity);
      return {
        webAvailable: sender.webAvailable,
        androidAvailable: sender.androidAvailable,
        vapidPublicKey: sender.vapidPublicKey,
      };
    },
    async getMyPushInstallation(identity, id) {
      if (!uuid.test(id))
        throw new ApiFailure("invalid_push_registration", 400);
      const current = await actor(identity);
      return project(id, await row(id, current.id));
    },
    async registerMyWebPush(identity, body) {
      if (!validateWeb(body))
        throw new ApiFailure("invalid_push_registration", 400);
      if (!sender.webAvailable)
        throw new ApiFailure("push_not_configured", 503);
      return apply(identity, body.installationId, body, "webpush");
    },
    async registerMyAndroidPush(identity, body) {
      if (!validateAndroid(body))
        throw new ApiFailure("invalid_push_registration", 400);
      if (!sender.androidAvailable)
        throw new ApiFailure("push_not_configured", 503);
      return apply(identity, body.installationId, body, "fcm");
    },
    async testMyPushInstallation(identity, id, body) {
      if (!uuid.test(id) || !validateTest(body))
        throw new ApiFailure("invalid_push_registration", 400);
      const current = await actor(identity),
        stamp = now(),
        existing = await row(id, current.id);
      if (!existing || existing.enabled !== 1)
        throw new ApiFailure("push_installation_disabled", 409);
      if (
        (existing.transport === "webpush" && !sender.webAvailable) ||
        (existing.transport === "fcm" && !sender.androidAvailable)
      )
        throw new ApiFailure("push_not_configured", 503);
      const replay = await database
        .prepare(
          "SELECT installation_version FROM push_outbox WHERE installation_id=? AND request_id=?",
        )
        .bind(id, body.requestId)
        .first();
      if (replay) {
        if (replay.installation_version !== existing.version) throw conflict();
        return { queued: true };
      }
      const result = await database
        .prepare(
          `INSERT INTO push_outbox(installation_id,installation_version,request_id,next_attempt_at,created_at)
       SELECT installation_id,version,?,?,? FROM push_installations WHERE installation_id=? AND account_id=? AND version=? AND enabled=1
       AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=push_installations.identity_hash)
       AND NOT EXISTS(SELECT 1 FROM push_outbox WHERE installation_id=? AND request_id IS NOT NULL AND created_at>?)
       AND(SELECT COUNT(*) FROM push_outbox WHERE installation_id=? AND request_id IS NOT NULL AND created_at>?)<10
       ON CONFLICT(installation_id,request_id) DO NOTHING`,
        )
        .bind(
          body.requestId,
          stamp,
          stamp,
          id,
          current.id,
          existing.version,
          id,
          stamp - 60000,
          id,
          stamp - 86400000,
        )
        .run();
      await assertActive(identity);
      if (result.meta.changes !== 1) {
        const saved = await database
          .prepare(
            "SELECT installation_version FROM push_outbox WHERE installation_id=? AND request_id=?",
          )
          .bind(id, body.requestId)
          .first();
        if (saved?.installation_version !== existing.version)
          throw new ApiFailure("push_rate_limited", 429);
      }
      return { queued: true };
    },
    async disableMyPushInstallation(identity, id, body) {
      if (!validateDisable(body))
        throw new ApiFailure("invalid_push_registration", 400);
      return apply(identity, id, body, null);
    },
  };
}
