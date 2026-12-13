import {
  notificationJoins,
  notificationEligible,
} from "../notifications/d1-notifications.mjs";
import { openPushDelivery } from "./encryption.mjs";
import { PushDeliveryError } from "./sender.mjs";
// Leased references are reauthorized immediately before generic delivery. No PHI payloads.
export async function dispatchPush(
  database,
  { secret, sender, now = Date.now, limit = 1 } = {},
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 5)
    throw Error("bounded_push_dispatch_required");
  const stamp = now();
  await database
    .prepare(
      `UPDATE push_outbox SET state='pending',lease_id=NULL,leased_at=NULL WHERE state='leased' AND leased_at<?`,
    )
    .bind(stamp - 90000)
    .run();
  await database
    .prepare(
      "UPDATE push_outbox SET state='discarded',lease_id=NULL,leased_at=NULL WHERE state IN('pending','leased') AND(attempts>=5 OR created_at<?)",
    )
    .bind(stamp - 900000)
    .run();
  const rows = (
    await database
      .prepare(
        `SELECT id FROM push_outbox WHERE state='pending' AND next_attempt_at<=? ORDER BY id LIMIT ?`,
      )
      .bind(stamp, limit)
      .all()
  ).results;
  const counts = { accepted: 0, discarded: 0, retry: 0 };
  for (const row of rows) {
    const lease = crypto.randomUUID();
    const claim = await database
      .prepare(
        `UPDATE push_outbox SET state='leased',lease_id=?,leased_at=?,attempts=attempts+1 WHERE id=? AND state='pending' AND attempts<5`,
      )
      .bind(lease, stamp, row.id)
      .run();
    if (claim.meta.changes !== 1) continue;
    const finish = (state) =>
      database
        .prepare(
          `UPDATE push_outbox SET state=?,lease_id=NULL,leased_at=NULL WHERE id=? AND state='leased' AND lease_id=?`,
        )
        .bind(state, row.id, lease)
        .run();
    const item = await database
      .prepare(
        `SELECT o.*,p.account_id,p.identity_hash,p.transport,p.language,p.sealed_credentials,p.version FROM push_outbox o JOIN push_installations p ON p.installation_id=o.installation_id WHERE o.id=? AND o.state='leased' AND o.lease_id=? AND p.enabled=1 AND p.version=o.installation_version AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=p.identity_hash)`,
      )
      .bind(row.id, lease)
      .first();
    if (!item || item.created_at < stamp - 900000) {
      await finish("discarded");
      counts.discarded++;
      continue;
    }
    if (item.notification_id !== null) {
      const authorized = await database
        .prepare(
          `SELECT n.id ${notificationJoins} WHERE ${notificationEligible} AND n.id=?`,
        )
        .bind(
          item.account_id,
          item.identity_hash,
          item.account_id,
          item.account_id,
          item.notification_id,
        )
        .first();
      if (!authorized) {
        await finish("discarded");
        counts.discarded++;
        continue;
      }
    }
    try {
      const credentials = await openPushDelivery(
        secret,
        {
          accountId: item.account_id,
          installationId: item.installation_id,
          transport: item.transport,
          version: item.version,
        },
        item.sealed_credentials,
      );
      const stillCurrent = await database
        .prepare(
          "SELECT 1 FROM push_installations p JOIN push_outbox o ON o.installation_id=p.installation_id WHERE o.id=? AND o.state='leased' AND o.lease_id=? AND p.enabled=1 AND p.version=? AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=p.identity_hash)",
        )
        .bind(row.id, lease, item.version)
        .first();
      const stillAuthorized =
        item.notification_id === null ||
        (await database
          .prepare(
            `SELECT n.id ${notificationJoins} WHERE ${notificationEligible} AND n.id=?`,
          )
          .bind(
            item.account_id,
            item.identity_hash,
            item.account_id,
            item.account_id,
            item.notification_id,
          )
          .first());
      if (!stillCurrent || !stillAuthorized) {
        await finish("discarded");
        counts.discarded++;
        continue;
      }
      if (item.transport === "webpush")
        await sender.web(credentials, item.language);
      else await sender.android(credentials.token, item.language);
      await finish("accepted");
      counts.accepted++;
    } catch (error) {
      if (error instanceof PushDeliveryError && error.invalidSubscription) {
        await database
          .prepare(
            `UPDATE push_installations SET enabled=0,endpoint_hash=NULL,sealed_credentials=NULL,version=MIN(version+1,9007199254740991) WHERE installation_id=? AND account_id=? AND version=? AND enabled=1`,
          )
          .bind(item.installation_id, item.account_id, item.version)
          .run();
        await finish("discarded");
        counts.discarded++;
      } else if (error instanceof PushDeliveryError && item.attempts < 5) {
        await database
          .prepare(
            `UPDATE push_outbox SET state='pending',lease_id=NULL,leased_at=NULL,next_attempt_at=? WHERE id=? AND state='leased' AND lease_id=?`,
          )
          .bind(
            stamp +
              Math.min(
                300,
                Math.max(error.retryAfterSeconds, 2 ** item.attempts),
              ) *
                1000,
            row.id,
            lease,
          )
          .run();
        counts.retry++;
      } else {
        await finish("discarded");
        counts.discarded++;
      }
    }
  }
  return counts;
}
