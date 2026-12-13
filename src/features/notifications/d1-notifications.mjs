import validatePage from "@aladdin/bookwell-contract/validators/notification-page";
import validateItem from "@aladdin/bookwell-contract/validators/inbox-notification";
import validateRead from "@aladdin/bookwell-contract/validators/notification-read";
import { ApiFailure } from "../../errors.mjs";
export const notificationJoins = `FROM notification_recipients n JOIN notification_events e ON e.id=n.event_id JOIN appointments a ON a.id=e.appointment_id JOIN appointment_slots s ON s.id=a.slot_id JOIN clinics c ON c.id=a.clinic_id LEFT JOIN clinic_directory_profiles p ON p.clinic_id=c.id`;
export const notificationEligible = `n.account_id=? AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=?) AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=a.patient_identity_hash) AND(e.kind NOT IN ('video_requested','video_admitted') OR(e.kind='video_admitted' AND n.account_id=a.patient_id) OR(e.kind='video_requested' AND n.account_id=s.practitioner_id AND EXISTS(SELECT 1 FROM clinic_memberships current WHERE current.clinic_id=a.clinic_id AND current.account_id=n.account_id AND current.role IN ('practitioner','dentist')))) AND(a.patient_id=? OR EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.account_id=? AND m.clinic_id=a.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=s.practitioner_id))))`;
const joins = notificationJoins,
  eligible = notificationEligible;
const columns = `n.id,e.kind,e.occurred_at AS occurredAt,n.read_at AS readAt,e.appointment_id AS appointmentId,c.id AS clinicId,CASE WHEN a.patient_id=n.account_id THEN json_extract(a.clinic_snapshot,'$.name') ELSE c.name END AS clinicName,CASE WHEN a.patient_id=n.account_id THEN COALESCE(json_extract(a.clinic_snapshot,'$.nameAr'),'') ELSE COALESCE(json_extract(p.profile_json,'$.nameAr'),'') END AS clinicNameAr`;
const encode = (value) =>
  btoa(JSON.stringify(value))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
function paging(options) {
  if (
    Object.keys(options).some(
      (key) => !["limit", "after", "unreadOnly"].includes(key),
    )
  )
    throw new ApiFailure("invalid_pagination", 400);
  const raw = options.limit ?? 20,
    limit = Number(raw);
  if (
    !["string", "number"].includes(typeof raw) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    (typeof raw === "string" && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(raw))
  )
    throw new ApiFailure("invalid_pagination", 400);
  const unread = options.unreadOnly ?? false;
  if (![true, false, "true", "false"].includes(unread))
    throw new ApiFailure("invalid_pagination", 400);
  let after = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
  if (options.after != null) {
    try {
      if (
        typeof options.after !== "string" ||
        options.after.length > 128 ||
        !/^[A-Za-z0-9_-]+$/.test(options.after)
      )
        throw Error();
      after = JSON.parse(
        atob(options.after.replaceAll("-", "+").replaceAll("_", "/")),
      );
      if (
        !Array.isArray(after) ||
        after.length !== 2 ||
        !after.every((value) => Number.isSafeInteger(value) && value > 0) ||
        encode(after) !== options.after
      )
        throw Error();
    } catch {
      throw new ApiFailure("invalid_pagination", 400);
    }
  }
  return { limit, after, unread: unread === true || unread === "true" };
}
function project(row) {
  const item = {
    id: row.id,
    kind: row.kind,
    occurredAt: row.occurredAt,
    readAt: row.readAt,
    clinic: {
      clinicId: row.clinicId,
      name: row.clinicName,
      nameAr: row.clinicNameAr,
    },
    appointmentId: row.appointmentId,
  };
  if (!validateItem(item)) throw new ApiFailure("temporarily_unavailable", 503);
  return item;
}
export function d1Notifications(
  database,
  { readUser, assertActive, now = Date.now },
) {
  async function signature(id) {
    return JSON.stringify(
      (
        await database
          .prepare(
            "SELECT clinic_id,role,is_owner FROM clinic_memberships WHERE account_id=? ORDER BY clinic_id",
          )
          .bind(id)
          .all()
      ).results,
    );
  }
  async function actor(identity) {
    const user = await readUser(identity),
      hash = await assertActive(identity);
    return { id: user.id, hash, signature: await signature(user.id) };
  }
  const args = (actor) => [actor.id, actor.hash, actor.id, actor.id];
  async function recheck(identity, current, rows) {
    await assertActive(identity);
    if ((await signature(current.id)) !== current.signature)
      throw new ApiFailure("notification_access_changed", 403);
    if (rows.length) {
      const { results } = await database
        .prepare(
          `SELECT n.id ${joins} WHERE ${eligible} AND n.id IN (${rows.map(() => "?").join(",")})`,
        )
        .bind(...args(current), ...rows.map((row) => row.id))
        .all();
      if (results.length !== rows.length)
        throw new ApiFailure("notification_access_changed", 403);
    }
  }
  return {
    async getMyNotifications(identity, options = {}) {
      const current = await actor(identity),
        p = paging(options),
        stamp = now();
      const { results } = await database
        .prepare(
          `WITH accessible AS(SELECT ${columns} ${joins} WHERE ${eligible}), totals AS(SELECT COUNT(CASE WHEN readAt IS NULL THEN 1 END) AS unreadCount FROM accessible), entries AS(SELECT * FROM accessible WHERE (?=0 OR readAt IS NULL) AND(occurredAt<? OR(occurredAt=? AND id<?)) ORDER BY occurredAt DESC,id DESC LIMIT ?) SELECT t.unreadCount,v.* FROM totals t LEFT JOIN entries v ON 1=1 ORDER BY v.occurredAt DESC,v.id DESC`,
        )
        .bind(
          ...args(current),
          p.unread ? 1 : 0,
          p.after[0],
          p.after[0],
          p.after[1],
          p.limit + 1,
        )
        .all();
      const rows = results.filter((row) => row.id != null),
        visible = rows.slice(0, p.limit),
        last = visible.at(-1);
      await recheck(identity, current, rows);
      const result = {
        notifications: visible.map(project),
        unreadCount: results[0]?.unreadCount ?? 0,
        nextAfter:
          rows.length > p.limit ? encode([last.occurredAt, last.id]) : null,
        generatedAt: stamp,
        refreshAfterSeconds: 30,
      };
      if (!validatePage(result))
        throw new ApiFailure("temporarily_unavailable", 503);
      return result;
    },
    async markMyNotificationRead(identity, id, body) {
      if (!Number.isSafeInteger(id) || id < 1)
        throw new ApiFailure("notification_not_found", 404);
      if (!validateRead(body))
        throw new ApiFailure("invalid_notification_read", 400);
      const current = await actor(identity);
      await database
        .prepare(
          `UPDATE notification_recipients SET read_at=COALESCE(read_at,MAX(?,(SELECT occurred_at FROM notification_events WHERE id=event_id))) WHERE id=? AND id IN(SELECT n.id ${joins} WHERE ${eligible})`,
        )
        .bind(now(), id, ...args(current))
        .run();
      const row = await database
        .prepare(`SELECT ${columns} ${joins} WHERE ${eligible} AND n.id=?`)
        .bind(...args(current), id)
        .first();
      if (!row) throw new ApiFailure("notification_not_found", 404);
      await recheck(identity, current, [row]);
      if (row.readAt == null) throw new ApiFailure("notification_changed", 409);
      return project(row);
    },
  };
}
