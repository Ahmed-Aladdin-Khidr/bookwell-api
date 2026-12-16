import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  who,
  profile,
  rejects,
  beforeRun,
} from "./support/appointment-fixture.mjs";
import { publicQueue } from "../src/features/queue/d1-queue.mjs";
import { clinicDayRange } from "../src/features/queue/day-range.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
import { d1Platform } from "../src/features/platform/d1-platform.mjs";
import { createApp } from "../src/app.mjs";
import { createNodeServer } from "../src/node-server.mjs";
async function setup(t) {
  const f = await fixture(t);
  f.setNow(Date.UTC(2027, 0, 15, 8));
  return { ...f, queue: publicQueue(f.database, { now: f.now }) };
}
async function book(
  f,
  uid,
  { start = f.now() + 3600000, practitionerId = f.users.doc.id, ...extra } = {},
) {
  const slot = await f.slot({ startsAt: start, practitionerId, ...extra });
  return f.accounts.bookAppointment(who(uid), f.input(slot.id));
}
async function check(f, record) {
  return f.accounts.confirmAppointmentCheckIn(
    who("reception"),
    record.clinic.clinicId,
    record.id,
    { confirmPresent: true, patientPhone: "+12025550100" },
  );
}
function interceptRead(f, prefix, action) {
  const prepare = f.database.prepare;
  let applied = false;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          first: async () => {
            const row = await bound.first();
            if (!applied && sql.startsWith(prefix)) {
              applied = true;
              await action();
            }
            return row;
          },
        };
      },
    };
  };
}
const start = (f, record, uid = "doc") =>
  f.accounts.startClinicConsultation(
    who(uid),
    record.clinic.clinicId,
    record.id,
    { confirmStart: true },
  );
const complete = (f, record, uid = "doc") =>
  f.accounts.completeClinicConsultation(
    who(uid),
    record.clinic.clinicId,
    record.id,
    { confirmComplete: true },
  );
test("public queue counts only actual check-in/consultation; own position contains no other identity", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient"),
    b = await book(f, "second", { start: f.now() + 7200000 });
  assert.equal((await f.queue.getPublicClinicQueue(f.clinic.slug)).waiting, 0);
  await f.accounts.requestAppointmentArrival(who("patient"), a.id, {
    confirmPresent: true,
  });
  assert.equal((await f.queue.getPublicClinicQueue(f.clinic.slug)).waiting, 0);
  await check(f, a);
  f.setNow(f.now() + 1000);
  await check(f, b);
  const totals = await f.queue.getPublicClinicQueue(f.clinic.slug),
    mine = await f.accounts.getMyAppointmentQueue(who("second"), b.id);
  assert.equal(totals.waiting, 2);
  assert.equal(totals.inConsultation, 0);
  assert.equal(mine.position, 2);
  assert.equal(mine.clinicianInConsultation, false);
  for (const value of [
    "PRIVATE",
    "@example",
    a.id,
    b.id,
    "phone",
    "patientId",
    "clinicId",
    "practitionerId",
  ])
    assert.equal(JSON.stringify([totals, mine]).includes(value), false);
  await start(f, a);
  const next = await f.accounts.getMyAppointmentQueue(who("second"), b.id);
  assert.equal(next.position, 1);
  assert.equal(next.queue.waiting, 1);
  assert.equal(next.queue.inConsultation, 1);
  assert.equal(next.clinicianInConsultation, true);
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), a.id)).position,
    null,
  );
  await complete(f, a);
  assert.equal(
    (await f.queue.getPublicClinicQueue(f.clinic.slug)).inConsultation,
    0,
  );
  await start(f, b);
  await complete(f, b);
  assert.equal((await f.queue.getPublicClinicQueue(f.clinic.slug)).waiting, 0);
});
test("equal check-in timestamps order by appointment ID and positions stay clinician-specific", async (t) => {
  const f = await setup(t),
    other = (await f.accounts.createSession(who("another-doc"))).user,
    third = (await f.accounts.createSession(who("third-patient"))).user;
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,'practitioner',0)",
    )
    .run(f.clinic.clinicId, other.id);
  const a = await book(f, "patient"),
    b = await book(f, "second", { start: f.now() + 7200000 }),
    c = await book(f, "third-patient", { practitionerId: other.id });
  await check(f, a);
  await check(f, b);
  await check(f, c);
  const one = await f.accounts.getMyAppointmentQueue(who("patient"), a.id),
    two = await f.accounts.getMyAppointmentQueue(who("second"), b.id),
    three = await f.accounts.getMyAppointmentQueue(who("third-patient"), c.id);
  assert.deepEqual([one.position, two.position], a.id < b.id ? [1, 2] : [2, 1]);
  assert.equal(three.position, 1);
  assert.equal(three.queue.waiting, 3);
  assert.ok(third.id);
  await start(f, c, "another-doc");
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), a.id))
      .clinicianInConsultation,
    false,
  );
});
test("video, deleted patients and terminal records do not enter the physical waiting queue", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient"),
    b = await book(f, "second", { start: f.now() + 7200000 }),
    video = await book(f, "otherOwner", {
      start: f.now() + 10800000,
      kind: "video",
    });
  await check(f, a);
  await check(f, b);
  await f.accounts.cancelMyAppointment(who("patient"), a.id);
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), a.id)).position,
    null,
  );
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("otherOwner"), video.id))
      .position,
    null,
  );
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
    .run(await identityHash("second"));
  assert.equal((await f.queue.getPublicClinicQueue(f.clinic.slug)).waiting, 0);
  await rejects(
    () => f.accounts.getMyAppointmentQueue(who("second"), b.id),
    "identity_revoked",
  );
});
test("publication withdrawal and platform pause hide public queue while preserving private care", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient");
  await check(f, a);
  await f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
    published: false,
  });
  await rejects(
    () => f.queue.getPublicClinicQueue(f.clinic.slug),
    "clinic_not_found",
  );
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), a.id)).position,
    1,
  );
  await f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
    published: true,
    profile,
    confirmPublic: true,
  });
  const platform = d1Platform(f.database, {
    adminUids: () => new Set(["stakeholder"]),
    auditKey: "synthetic-platform-audit-key-0000000000",
    now: f.now,
  });
  await platform.updatePlatformClinicModeration(
    who("stakeholder"),
    f.clinic.clinicId,
    {
      status: "paused",
      reason: "quality_review",
      expectedVersion: 0,
      requestId: "synthetic-queue-pause",
    },
  );
  await rejects(
    () => f.queue.getPublicClinicQueue(f.clinic.slug),
    "clinic_not_found",
  );
  await start(f, a);
  await complete(f, a);
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("patient"), a.id)).status,
    "completed",
  );
});
test("private queue enforces ownership, current identity and clinician handover", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient");
  await check(f, a);
  for (const uid of ["owner", "doc", "reception", "second"])
    await rejects(
      () => f.accounts.getMyAppointmentQueue(who(uid), a.id),
      "appointment_not_found",
    );
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(f.clinic.clinicId, f.users.doc.id);
  const mine = await f.accounts.getMyAppointmentQueue(who("patient"), a.id);
  assert.equal(mine.practitionerAvailable, false);
  assert.equal(mine.position, null);
});
test("queue reads use one state/count snapshot and recheck revocation before returning", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient");
  await check(f, a);
  interceptRead(f, "SELECT a.starts_at,json_extract", () => start(f, a));
  const mine = await f.accounts.getMyAppointmentQueue(who("patient"), a.id);
  assert.equal(mine.status, "in_consultation");
  assert.equal(mine.position, null);
  assert.equal(mine.queue.waiting, 0);
  assert.equal(mine.queue.inConsultation, 1);
});
test("revocation after a private queue read discards the already-read projection", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient");
  await check(f, a);
  interceptRead(f, "SELECT a.status,CASE", async () =>
    f.sqlite
      .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
      .run(await identityHash("patient")),
  );
  await rejects(
    () => f.accounts.getMyAppointmentQueue(who("patient"), a.id),
    "identity_revoked",
  );
});
test("public withdrawal between discovery and count read cannot return a stale published queue", async (t) => {
  const f = await setup(t);
  interceptRead(f, "SELECT c.id,c.timezone", () =>
    f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
      published: false,
    }),
  );
  await rejects(
    () => f.queue.getPublicClinicQueue(f.clinic.slug),
    "clinic_not_found",
  );
});
test("clinic-day windows cover DST, midnight gaps, skipped dates and UTC differences", () => {
  for (const [stamp, zone, hours, day] of [
    [Date.UTC(2027, 2, 14, 12), "America/New_York", 23, "2027-03-14"],
    [Date.UTC(2027, 10, 7, 12), "America/New_York", 25, "2027-11-07"],
    [Date.UTC(2018, 10, 4, 12), "America/Sao_Paulo", 23, "2018-11-04"],
    [Date.UTC(2011, 11, 29, 12), "Pacific/Apia", 24, "2011-12-29"],
    [Date.UTC(2027, 0, 15, 23), "Pacific/Kiritimati", 24, "2027-01-16"],
  ]) {
    const range = clinicDayRange(stamp, zone);
    assert.equal(range.until - range.from, hours * 3600000);
    assert.equal(range.day, day);
    assert.ok(range.from <= stamp && stamp < range.until);
  }
});
test("past/future appointments have no current position and overnight consultations remain visible until completed", async (t) => {
  const f = await setup(t),
    a = await book(f, "patient"),
    b = await book(f, "second", { start: f.now() + 86400000 });
  await check(f, a);
  assert.equal(
    (await f.accounts.getMyAppointmentQueue(who("second"), b.id)).position,
    null,
  );
  await start(f, a);
  f.setNow(f.now() + 86400000);
  const current = await f.queue.getPublicClinicQueue(f.clinic.slug);
  assert.equal(current.inConsultation, 1);
  assert.equal(current.waiting, 0);
  const mine = await f.accounts.getMyAppointmentQueue(who("patient"), a.id);
  assert.equal(mine.isCurrentClinicDay, false);
  assert.equal(mine.position, null);
  assert.equal(mine.queue.clinicDay, current.clinicDay);
  await complete(f, a);
  assert.equal(
    (await f.queue.getPublicClinicQueue(f.clinic.slug)).inConsultation,
    0,
  );
});
