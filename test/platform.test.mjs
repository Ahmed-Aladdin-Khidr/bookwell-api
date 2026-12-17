import { createNodeServer } from "../src/node-server.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import {
  d1Platform,
  parseAdminUids,
} from "../src/features/platform/d1-platform.mjs";
import { publicDirectory } from "../src/features/directory/d1-directory.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
const auditKey = "synthetic-platform-audit-key-0000000000";
const admin = who("platform-stakeholder");
const input = (extra = {}) => ({
  status: "paused",
  reason: "quality_review",
  expectedVersion: 0,
  requestId: "synthetic-moderation-request",
  ...extra,
});
async function setup(t) {
  const f = await fixture(t),
    allowed = new Set([admin.uid]);
  return {
    ...f,
    allowed,
    platform: d1Platform(f.database, {
      adminUids: () => allowed,
      auditKey,
      now: f.now,
    }),
  };
}
const request = (path, { method = "GET", body, token = "synthetic" } = {}) =>
  new Request("https://api.example.invalid/v1" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
test("platform UID configuration fails closed and clinic ownership never grants platform authority", async (t) => {
  const f = await setup(t);
  for (const value of [
    undefined,
    "bad",
    "{}",
    '[""]',
    '["a b"]',
    JSON.stringify(Array(11).fill("x")),
  ])
    assert.equal(parseAdminUids(value).size, 0);
  assert.deepEqual(
    [...parseAdminUids('["synthetic-admin"]')],
    ["synthetic-admin"],
  );
  await rejects(
    () => f.platform.getPlatformAccess(who()),
    "platform_admin_required",
  );
  await rejects(
    () => f.platform.getPlatformAccess({ ...admin, emailVerified: false }),
    "platform_admin_required",
  );
  assert.deepEqual(await f.platform.getPlatformAccess(admin), {
    role: "platform_admin",
  });
  f.allowed.clear();
  await rejects(
    () => f.platform.getPlatformOverview(admin),
    "platform_admin_required",
  );
});
test("private platform overview and bounded pages expose no clinic members or identity values", async (t) => {
  const f = await setup(t),
    overview = await f.platform.getPlatformOverview(admin);
  assert.equal(overview.registeredAccounts, 6);
  assert.equal(overview.clinics, 1);
  assert.equal(overview.publishedClinics, 1);
  assert.equal(overview.usageEventsLast24Hours, 0);
  const page = await f.platform.getPlatformClinics(admin, { limit: "1" });
  assert.equal(page.clinics[0].moderationVersion, 0);
  assert.equal(page.clinics[0].published, true);
  assert.equal(page.nextAfter, null);
  for (const forbidden of [
    "email",
    "firebase_uid",
    "patient",
    "phone",
    "password",
  ])
    assert.equal(JSON.stringify(page).includes(forbidden), false);
  for (const options of [
    { limit: 101 },
    { after: -1 },
    { after: "1e2" },
    { after: Number.MAX_SAFE_INTEGER + 1 },
    { uid: admin.uid },
  ])
    await rejects(
      () => f.platform.getPlatformClinics(admin, options),
      "invalid_pagination",
    );
});
test("moderation atomically commits immutable audit and state; retries cannot reverse a later action", async (t) => {
  const f = await setup(t),
    id = f.clinic.clinicId;
  const paused = await f.platform.updatePlatformClinicModeration(
    admin,
    id,
    input(),
  );
  assert.equal(paused.moderationStatus, "paused");
  assert.equal(paused.moderationVersion, 1);
  assert.equal(paused.published, true);
  assert.deepEqual(
    await f.platform.updatePlatformClinicModeration(admin, id, input()),
    paused,
  );
  await rejects(
    () =>
      f.platform.updatePlatformClinicModeration(
        admin,
        id,
        input({ reason: "security_review" }),
      ),
    "moderation_conflict",
  );
  await rejects(
    () =>
      f.platform.updatePlatformClinicModeration(
        admin,
        id,
        input({ requestId: "synthetic-other-request" }),
      ),
    "moderation_conflict",
  );
  const resumed = await f.platform.updatePlatformClinicModeration(
    admin,
    id,
    input({
      status: "active",
      reason: "resolved",
      expectedVersion: 1,
      requestId: "synthetic-resume-request",
    }),
  );
  assert.equal(resumed.moderationVersion, 2);
  assert.deepEqual(
    await f.platform.updatePlatformClinicModeration(admin, id, input()),
    paused,
  );
  assert.equal(
    (await f.platform.getPlatformClinics(admin)).clinics[0].moderationStatus,
    "active",
  );
  const audit = await f.platform.getPlatformAudit(admin, { limit: 1 });
  assert.equal(audit.entries.length, 1);
  assert.equal(audit.nextAfter, 1);
  assert.match(audit.entries[0].actorKey, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(audit).includes(admin.uid), false);
  const rest = await f.platform.getPlatformAudit(admin, {
    after: audit.nextAfter,
  });
  assert.equal(rest.entries.length, 1);
  assert.equal(rest.entries[0].status, "active");
  assert.throws(
    () => f.sqlite.exec("DELETE FROM platform_moderation_audit"),
    /immutable_platform_audit/,
  );
  assert.throws(
    () =>
      f.sqlite.exec("UPDATE platform_moderation_audit SET reason='resolved'"),
    /immutable_platform_audit/,
  );
});
test("simultaneous stale moderation has one winner and a single audit entry", async (t) => {
  const f = await setup(t),
    results = await Promise.allSettled(
      ["first", "second"].map((name) =>
        f.platform.updatePlatformClinicModeration(
          admin,
          f.clinic.clinicId,
          input({ requestId: "synthetic-race-" + name + "-request" }),
        ),
      ),
    );
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(
    results.find((x) => x.status === "rejected").reason.code,
    "moderation_conflict",
  );
  assert.equal((await f.platform.getPlatformAudit(admin)).entries.length, 1);
});
test("an audit/state SQL failure rolls back both halves", async (t) => {
  const f = await setup(t);
  f.sqlite.exec(
    "CREATE TRIGGER synthetic_reject_platform_change BEFORE UPDATE OF platform_paused ON clinics BEGIN SELECT RAISE(ABORT,'synthetic-rejection'); END",
  );
  await assert.rejects(() =>
    f.platform.updatePlatformClinicModeration(
      admin,
      f.clinic.clinicId,
      input(),
    ),
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT COUNT(*) AS n FROM platform_moderation_audit")
      .get().n,
    0,
  );
  assert.equal(
    (await f.platform.getPlatformClinics(admin)).clinics[0].moderationVersion,
    0,
  );
});
test("platform pause blocks public discovery and new booking, preserves owner preference and existing care", async (t) => {
  const f = await setup(t),
    slot = await f.slot(),
    next = await f.slot({ startsAt: f.now() + 7200000 }),
    booked = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  await f.platform.updatePlatformClinicModeration(
    admin,
    f.clinic.clinicId,
    input(),
  );
  f.setNow(slot.startsAt);
  const directory = publicDirectory(f.database);
  assert.equal((await directory.list()).clinics.length, 0);
  await rejects(() => directory.get(f.clinic.slug), "clinic_not_found");
  await rejects(
    () => f.availability.getPublicSlot(f.clinic.slug, next.id),
    "slot_not_found",
  );
  await rejects(
    () => f.accounts.bookAppointment(who("second"), f.input(next.id)),
    "slot_conflict",
  );
  await f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
    published: true,
    profile: (await import("./support/appointment-fixture.mjs")).profile,
    confirmPublic: true,
  });
  assert.equal((await directory.list()).clinics.length, 0);
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), booked.id)).id,
    booked.id,
  );
  assert.equal(
    (
      await f.accounts.requestAppointmentArrival(who("patient"), booked.id, {
        confirmPresent: true,
      })
    ).status,
    "scheduled",
  );
  assert.equal(
    (
      await f.accounts.confirmAppointmentCheckIn(
        who(),
        f.clinic.clinicId,
        booked.id,
        { confirmPresent: true, patientPhone: "+12025550100" },
      )
    ).appointment.status,
    "checked_in",
  );
  assert.equal(
    (await f.accounts.cancelMyAppointment(who("patient"), booked.id)).status,
    "cancelled",
  );
  await f.platform.updatePlatformClinicModeration(
    admin,
    f.clinic.clinicId,
    input({
      status: "active",
      reason: "resolved",
      expectedVersion: 1,
      requestId: "synthetic-resume-request",
    }),
  );
  assert.equal((await directory.list()).clinics.length, 1);
});
test("pause racing the atomic booking INSERT prevents booking and membership", async (t) => {
  const f = await setup(t),
    slot = await f.slot();
  beforeRun(f, "INSERT INTO appointments", () =>
    f.platform.updatePlatformClinicModeration(
      admin,
      f.clinic.clinicId,
      input(),
    ),
  );
  await rejects(
    () => f.accounts.bookAppointment(who("patient"), f.input(slot.id)),
    "slot_conflict",
  );
  assert.equal(
    f.sqlite.prepare("SELECT COUNT(*) AS n FROM appointments").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM clinic_memberships WHERE account_id=?",
      )
      .get(f.users.patient.id).n,
    0,
  );
});
test("identity tombstones and permission loss discard platform reads and deny writes", async (t) => {
  const f = await setup(t),
    original = f.database.prepare;
  f.database.prepare = (sql) => {
    const st = original(sql);
    return {
      bind: (...values) => {
        const bound = st.bind(...values);
        return {
          ...bound,
          all: async () => {
            const result = await bound.all();
            if (sql.startsWith("SELECT id AS clinicId")) f.allowed.clear();
            return result;
          },
        };
      },
    };
  };
  await rejects(
    () => f.platform.getPlatformClinics(admin),
    "platform_admin_required",
  );
  f.allowed.add(admin.uid);
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
    .run(await identityHash(admin.uid));
  await rejects(
    () =>
      f.platform.updatePlatformClinicModeration(
        admin,
        f.clinic.clinicId,
        input(),
      ),
    "identity_revoked",
  );
});
test("platform HTTP remains separate from closed account writes and current identity verification is mandatory", async (t) => {
  const f = await setup(t);
  let verifications = 0;
  const app = createApp({
    platform: f.platform,
    verifyIdentity: async (token) => {
      verifications++;
      if (token === "revoked") throw Error("synthetic");
      return token === "owner" ? who() : admin;
    },
  });
  assert.equal(
    (await app(request("/platform/access", { token: "" }))).status,
    401,
  );
  assert.equal(
    (await app(request("/platform/access", { token: "owner" }))).status,
    403,
  );
  assert.equal(
    (await app(request("/platform/access", { token: "revoked" }))).status,
    401,
  );
  const access = await app(request("/platform/access"));
  assert.equal(access.status, 200);
  assert.equal(access.headers.get("cache-control"), "no-store");
  assert.equal(
    (await app(request("/session", { method: "POST" }))).status,
    503,
  );
  assert.equal(
    (await app(request("/platform/clinics?limit=1&limit=2"))).status,
    400,
  );
  assert.equal((await app(request("/platform/overview?uid=bad"))).status, 400);
  assert.equal(
    (
      await app(
        request("/platform/clinics/" + f.clinic.clinicId + "/moderation", {
          method: "PATCH",
          body: input(),
        }),
      )
    ).status,
    200,
  );
  assert.ok(verifications >= 6);
  const closed = createApp({ verifyIdentity: async () => admin });
  assert.equal((await closed(request("/platform/access"))).status, 503);
});

test("resuming moderation never republishes a clinic withdrawn by its owner", async (t) => {
  const f = await setup(t);
  await f.platform.updatePlatformClinicModeration(
    admin,
    f.clinic.clinicId,
    input(),
  );
  await f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
    published: false,
  });
  const result = await f.platform.updatePlatformClinicModeration(
    admin,
    f.clinic.clinicId,
    input({
      status: "active",
      reason: "resolved",
      expectedVersion: 1,
      requestId: "synthetic-resume-withdrawn",
    }),
  );
  assert.equal(result.published, false);
  assert.equal((await publicDirectory(f.database).list()).clinics.length, 0);
});
test("HTTP owner denial precedes parsing mutation bodies and unrelated identifiers never grant authority", async (t) => {
  const f = await setup(t),
    app = createApp({
      platform: f.platform,
      verifyIdentity: async () => who(),
    });
  const response = await app(
    new Request(
      "https://api.example.invalid/v1/platform/clinics/" +
        f.clinic.clinicId +
        "/moderation",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer synthetic",
          "content-type": "application/json",
        },
        body: "invalid json",
      },
    ),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, "platform_admin_required");
});

test("Node HTTP adapter serves only the verified stakeholder and persists a categorical audit", async (t) => {
  const f = await setup(t),
    server = createNodeServer(
      createApp({
        platform: f.platform,
        verifyIdentity: async (token) =>
          token === "synthetic-admin" ? admin : who(),
      }),
    );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/v1/platform",
    headers = {
      Authorization: "Bearer synthetic-admin",
      "content-type": "application/json",
    };
  assert.equal(
    (
      await fetch(base + "/overview", {
        headers: { Authorization: "Bearer synthetic-owner" },
      })
    ).status,
    403,
  );
  const result = await fetch(
    base + "/clinics/" + f.clinic.clinicId + "/moderation",
    { method: "PATCH", headers, body: JSON.stringify(input()) },
  );
  assert.equal(result.status, 200);
  assert.equal((await result.json()).moderationStatus, "paused");
  const audit = await fetch(base + "/audit", { headers });
  assert.equal(audit.headers.get("cache-control"), "no-store");
  assert.equal((await audit.json()).entries.length, 1);
  const preflight = await fetch(
    base + "/clinics/" + f.clinic.clinicId + "/moderation",
    {
      method: "OPTIONS",
      headers: {
        origin: "https://booking.aladdinpop.com",
        "access-control-request-method": "PATCH",
        "access-control-request-headers": "Authorization, Content-Type",
      },
    },
  );
  assert.equal(preflight.status, 204);
});
