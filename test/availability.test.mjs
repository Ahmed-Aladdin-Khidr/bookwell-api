import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { publicAvailability } from "../src/features/availability/d1-availability.mjs";
import { createApp } from "../src/app.mjs";
const who = (uid = "owner") => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
  name: "PRIVATE " + uid,
});
const profile = {
  name: "Synthetic public clinic",
  nameAr: "عيادة تجريبية",
  specialty: "General medicine",
  specialtyAr: "طب عام",
  location: "Synthetic city",
  locationAr: "مدينة تجريبية",
  description: "",
  descriptionAr: "",
  publicPhone: "",
  publicEmail: "",
};
async function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
  ]);
  t.after(db.close);
  let stamp = 1800000000000;
  const accounts = d1Accounts(db.database, { now: () => stamp }),
    users = {};
  for (const uid of [
    "owner",
    "doc",
    "second",
    "reception",
    "patient",
    "outsider",
  ])
    users[uid] = (await accounts.createSession(who(uid))).user;
  const clinic = await accounts.createClinic(who(), {
    name: "PRIVATE workspace",
    timezone: "Africa/Cairo",
    requestId: "synthetic-clinic-request",
  });
  for (const [uid, role] of [
    ["doc", "practitioner"],
    ["second", "dentist"],
    ["reception", "receptionist"],
    ["patient", "patient"],
  ])
    db.sqlite
      .prepare(
        "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(?,?,?,0)",
      )
      .run(clinic.clinicId, users[uid].id, role);
  let counter = 0;
  const input = (extra = {}) => ({
    practitionerId: users.doc.id,
    publicName: "Synthetic clinician",
    publicNameAr: "ممارس تجريبي",
    startsAt: stamp + 3600000,
    durationMinutes: 30,
    kind: "clinic",
    confirmPublic: true,
    requestId: "synthetic-slot-request-" + ++counter,
    ...extra,
  });
  return {
    ...db,
    accounts,
    users,
    clinic,
    input,
    now: () => stamp,
    setNow: (value) => (stamp = value),
    availability: publicAvailability(db.database, { now: () => stamp }),
    publish: () =>
      accounts.updateClinicDirectorySettings(who(), clinic.clinicId, {
        published: true,
        profile,
        confirmPublic: true,
      }),
  };
}
const reject = (action, code) =>
  assert.rejects(action, (error) => error.code === code);
test("availability roles are server-owned: practitioner own, owner assign, receptionist read only", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  const ownerSlot = await f.accounts.createSlot(who(), cid, f.input());
  assert.equal(ownerSlot.practitionerId, f.users.doc.id);
  const own = await f.accounts.createSlot(
    who("doc"),
    cid,
    f.input({ startsAt: f.now() + 7200000 }),
  );
  await f.accounts.createSlot(
    who("second"),
    cid,
    f.input({ practitionerId: f.users.second.id }),
  );
  await reject(
    () =>
      f.accounts.createSlot(
        who("doc"),
        cid,
        f.input({ practitionerId: f.users.second.id }),
      ),
    "practitioner_required",
  );
  for (const uid of ["reception", "patient", "outsider"])
    await reject(
      () => f.accounts.createSlot(who(uid), cid, f.input()),
      "staff_required",
    );
  assert.equal(
    (await f.accounts.listManagedSlots(who("doc"), cid)).slots.length,
    2,
  );
  assert.equal(
    (await f.accounts.listManagedSlots(who("second"), cid)).slots.length,
    1,
  );
  assert.equal(
    (await f.accounts.listManagedSlots(who("reception"), cid)).slots.length,
    3,
  );
  assert.equal((await f.accounts.listManagedSlots(who(), cid)).slots.length, 3);
  for (const uid of ["patient", "outsider"])
    await reject(
      () => f.accounts.listManagedSlots(who(uid), cid),
      "staff_required",
    );
  await reject(
    () => f.accounts.cancelSlot(who("second"), cid, own.id),
    "slot_not_found",
  );
  await reject(
    () => f.accounts.cancelSlot(who("reception"), cid, own.id),
    "staff_required",
  );
});
test("creation validates publication consent, times, bounded duration and practitioner membership before storage", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  for (const extra of [
    { confirmPublic: false },
    { durationMinutes: 6 },
    { durationMinutes: 185 },
    { publicName: " " },
    { patientEmail: "private@example.invalid" },
  ])
    await reject(
      () => f.accounts.createSlot(who(), cid, f.input(extra)),
      "invalid_slot",
    );
  for (const startsAt of [f.now() - 1, f.now() + 90 * 86400000 + 1])
    await reject(
      () => f.accounts.createSlot(who(), cid, f.input({ startsAt })),
      "invalid_slot_time",
    );
  await reject(
    () =>
      f.accounts.createSlot(
        who(),
        cid,
        f.input({ practitionerId: f.users.outsider.id }),
      ),
    "practitioner_required",
  );
  await reject(
    () =>
      f.accounts.createSlot(
        who(),
        cid,
        f.input({ practitionerId: f.users.reception.id }),
      ),
    "practitioner_required",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointment_slots").get().n,
    0,
  );
  const input = f.input({
    publicName: " Synthetic clinician ",
    publicNameAr: " ممارس تجريبي ",
  });
  const slot = await f.accounts.createSlot(who(), cid, input);
  assert.equal(slot.publicName, "Synthetic clinician");
  assert.equal(slot.publicNameAr, "ممارس تجريبي");
});
test("idempotent retries retain one slot, reject changed input and never reopen cancellation", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId,
    input = f.input();
  const first = await f.accounts.createSlot(who(), cid, input);
  assert.deepEqual(await f.accounts.createSlot(who(), cid, input), first);
  await reject(
    () =>
      f.accounts.createSlot(who(), cid, {
        ...input,
        publicName: "Different public label",
      }),
    "idempotency_conflict",
  );
  await f.accounts.cancelSlot(who("doc"), cid, first.id);
  assert.equal(
    (await f.accounts.createSlot(who(), cid, input)).status,
    "cancelled",
  );
  f.setNow(input.startsAt + 1);
  assert.equal(
    (await f.accounts.createSlot(who(), cid, input)).status,
    "cancelled",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointment_slots").get().n,
    1,
  );
});
test("competing and cross-clinic practitioner overlaps are rejected atomically; adjacent slots remain valid", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  const competing = await Promise.allSettled([
    f.accounts.createSlot(who(), cid, f.input()),
    f.accounts.createSlot(who(), cid, f.input({ startsAt: f.now() + 4200000 })),
  ]);
  assert.equal(competing.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    competing.find((r) => r.status === "rejected").reason.code,
    "slot_conflict",
  );
  const first = competing.find((r) => r.status === "fulfilled").value;
  await f.accounts.createSlot(who(), cid, f.input({ startsAt: first.endsAt }));
  const other = await f.accounts.createClinic(who(), {
    name: "Other private clinic",
    timezone: "UTC",
    requestId: "another-clinic-request",
  });
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(?,?,'practitioner',0)",
    )
    .run(other.clinicId, f.users.doc.id);
  await reject(
    () =>
      f.accounts.createSlot(
        who(),
        other.clinicId,
        f.input({ startsAt: first.startsAt }),
      ),
    "slot_conflict",
  );
  await f.accounts.cancelSlot(who(), cid, first.id);
  await f.accounts.createSlot(
    who(),
    other.clinicId,
    f.input({ startsAt: first.startsAt }),
  );
});
test("public availability is opt-in, open/future only and never includes account, patient or private names", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  const a = await f.accounts.createSlot(who(), cid, f.input());
  const b = await f.accounts.createSlot(
    who(),
    cid,
    f.input({ startsAt: a.endsAt }),
  );
  const c = await f.accounts.createSlot(
    who(),
    cid,
    f.input({ startsAt: b.endsAt }),
  );
  await reject(
    () => f.availability.listPublicSlots(f.clinic.slug),
    "clinic_not_found",
  );
  await f.publish();
  await f.accounts.cancelSlot(who(), cid, b.id);
  f.sqlite
    .prepare("UPDATE appointment_slots SET status='booked' WHERE id=?")
    .run(c.id);
  const page = await f.availability.listPublicSlots(f.clinic.slug);
  assert.deepEqual(page, {
    slots: [
      {
        id: a.id,
        publicName: a.publicName,
        publicNameAr: a.publicNameAr,
        startsAt: a.startsAt,
        endsAt: a.endsAt,
        kind: "clinic",
      },
    ],
    nextAfter: null,
  });
  assert.doesNotMatch(
    JSON.stringify(page),
    /practitionerId|patient|@example|PRIVATE|requestId/,
  );
  f.setNow(a.startsAt + 1);
  assert.deepEqual(await f.availability.listPublicSlots(f.clinic.slug), {
    slots: [],
    nextAfter: null,
  });
  await f.accounts.updateClinicDirectorySettings(who(), cid, {
    published: false,
  });
  await reject(
    () => f.availability.listPublicSlots(f.clinic.slug),
    "clinic_not_found",
  );
});
test("withdrawn practitioner membership and identity revocation immediately hide public slots", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  await f.publish();
  await f.accounts.createSlot(who(), cid, f.input());
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(cid, f.users.doc.id);
  assert.equal(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots.length,
    0,
  );
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(?,?,'practitioner',0)",
    )
    .run(cid, f.users.doc.id);
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash) VALUES(?)")
    .run(await identityHash("doc"));
  assert.equal(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots.length,
    0,
  );
  await reject(
    () =>
      f.accounts.createSlot(
        who(),
        cid,
        f.input({ startsAt: f.now() + 7200000 }),
      ),
    "practitioner_required",
  );
  await reject(
    () => f.accounts.listManagedSlots(who("doc"), cid),
    "identity_revoked",
  );
});
test("a removed or demoted owner cannot use a stale authorization check to create for another clinician", async (t) => {
  for (const revoke of ["membership", "owner", "identity"]) {
    const f = await fixture(t),
      cid = f.clinic.clinicId,
      prepare = f.database.prepare;
    f.database.prepare = (sql) => {
      const statement = prepare(sql);
      if (!sql.startsWith("INSERT INTO appointment_slots")) return statement;
      return {
        bind: (...args) => {
          const bound = statement.bind(...args);
          return {
            ...bound,
            run: async () => {
              if (revoke === "membership")
                f.sqlite
                  .prepare(
                    "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
                  )
                  .run(cid, f.users.owner.id);
              if (revoke === "owner")
                f.sqlite
                  .prepare(
                    "UPDATE clinic_memberships SET is_owner=0 WHERE clinic_id=? AND account_id=?",
                  )
                  .run(cid, f.users.owner.id);
              if (revoke === "identity")
                f.sqlite
                  .prepare(
                    "INSERT INTO deleted_identities(identity_hash) VALUES(?)",
                  )
                  .run(await identityHash("owner"));
              return bound.run();
            },
          };
        },
      };
    };
    await assert.rejects(() => f.accounts.createSlot(who(), cid, f.input()));
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM appointment_slots").get().n,
      0,
    );
  }
});
test("cancellation is idempotent and cannot overwrite an already booked slot, including a write race", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  const first = await f.accounts.createSlot(who(), cid, f.input());
  assert.equal(
    (await f.accounts.cancelSlot(who("doc"), cid, first.id)).status,
    "cancelled",
  );
  assert.equal(
    (await f.accounts.cancelSlot(who("doc"), cid, first.id)).status,
    "cancelled",
  );
  const booked = await f.accounts.createSlot(who(), cid, f.input());
  const prepare = f.database.prepare;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("UPDATE appointment_slots")) return statement;
    return {
      bind: (...args) => {
        const bound = statement.bind(...args);
        return {
          ...bound,
          run: async () => {
            f.sqlite
              .prepare(
                "UPDATE appointment_slots SET status='booked' WHERE id=?",
              )
              .run(booked.id);
            return bound.run();
          },
        };
      },
    };
  };
  await reject(
    () => f.accounts.cancelSlot(who(), cid, booked.id),
    "slot_conflict",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(booked.id).status,
    "booked",
  );
});
test("chronological cursor pagination is bounded and rejects malformed or identity-bearing query input", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  await f.publish();
  const slots = [];
  for (let i = 0; i < 3; i++)
    slots.push(
      await f.accounts.createSlot(
        who(),
        cid,
        f.input({ startsAt: f.now() + 3600000 + i * 1800000 }),
      ),
    );
  const first = await f.availability.listPublicSlots(f.clinic.slug, {
    limit: "1",
  });
  const second = await f.availability.listPublicSlots(f.clinic.slug, {
    limit: 1,
    after: first.nextAfter,
  });
  assert.equal(first.slots[0].id, slots[0].id);
  assert.equal(second.slots[0].id, slots[1].id);
  assert.equal(
    (
      await f.availability.listPublicSlots(f.clinic.slug, {
        limit: 1,
        after: second.nextAfter,
      })
    ).nextAfter,
    null,
  );
  for (const query of [
    { limit: 0 },
    { limit: 51 },
    { limit: "1.2" },
    { from: "-1" },
    { from: 9007199254740992 },
    { after: "not-json" },
    { after: "x".repeat(129) },
    { token: "private" },
    { after: btoa('[1,"not-a-uuid"]') },
    {
      after: btoa(
        JSON.stringify([
          1800000000000,
          ["11111111-1111-4111-8111-111111111111"],
        ]),
      )
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, ""),
    },
  ])
    await reject(
      () => f.availability.listPublicSlots(f.clinic.slug, query),
      "invalid_pagination",
    );
  assert.deepEqual(
    await f.availability.listPublicSlots(f.clinic.slug, {
      from: Number.MAX_SAFE_INTEGER,
    }),
    { slots: [], nextAfter: null },
  );
});
test("HTTP public browsing requires no identity; private routes keep auth, method and CORS boundaries", async (t) => {
  const f = await fixture(t);
  await f.publish();
  let checks = 0;
  const app = createApp({
    availability: f.availability,
    accounts: f.accounts,
    verifyIdentity: async () => {
      checks++;
      return who();
    },
  });
  const path =
    "https://api.booking.aladdinpop.com/v1/directory/" +
    f.clinic.slug +
    "/availability";
  const response = await app(new Request(path));
  assert.equal(response.status, 200);
  assert.equal(checks, 0);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("x-robots-tag"), /noindex/);
  assert.equal((await app(new Request(path, { method: "POST" }))).status, 405);
  const privatePath =
    "https://api.booking.aladdinpop.com/v1/clinics/" +
    f.clinic.clinicId +
    "/slots";
  assert.equal((await app(new Request(privatePath))).status, 401);
  assert.equal(
    (
      await createApp({ availability: f.availability })(
        new Request(privatePath, {
          headers: { authorization: "Bearer synthetic" },
        }),
      )
    ).status,
    503,
  );
  assert.equal(
    (
      await app(
        new Request(privatePath, {
          headers: { authorization: "Bearer synthetic" },
        }),
      )
    ).status,
    200,
  );
  const preflight = await app(
    new Request(privatePath, {
      method: "OPTIONS",
      headers: {
        origin: "https://booking.aladdinpop.com",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(
    (
      await app(
        new Request(path, { headers: { origin: "https://foreign.invalid" } }),
      )
    ).status,
    403,
  );
  const bad = await app(
    new Request(privatePath + "?token=private", {
      method: "POST",
      headers: {
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: "{}",
    }),
  );
  assert.equal(bad.status, 400);
});
test("practitioner offboarding during slot creation cannot leave an active orphan slot", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId,
    prepare = f.database.prepare;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("INSERT INTO appointment_slots")) return statement;
    return {
      bind: (...args) => {
        const bound = statement.bind(...args);
        return {
          ...bound,
          run: async () => {
            f.sqlite
              .prepare(
                "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
              )
              .run(cid, f.users.doc.id);
            return bound.run();
          },
        };
      },
    };
  };
  await reject(
    () => f.accounts.createSlot(who(), cid, f.input()),
    "slot_conflict",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointment_slots").get().n,
    0,
  );
});
test("slot cancellation rechecks owner membership in the write itself", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId,
    slot = await f.accounts.createSlot(who(), cid, f.input()),
    prepare = f.database.prepare;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    if (!sql.startsWith("UPDATE appointment_slots")) return statement;
    return {
      bind: (...args) => {
        const bound = statement.bind(...args);
        return {
          ...bound,
          run: async () => {
            f.sqlite
              .prepare(
                "UPDATE clinic_memberships SET is_owner=0 WHERE clinic_id=? AND account_id=?",
              )
              .run(cid, f.users.owner.id);
            return bound.run();
          },
        };
      },
    };
  };
  await reject(
    () => f.accounts.cancelSlot(who(), cid, slot.id),
    "slot_not_found",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
test("rejoining or regaining practitioner role never republishes previously withdrawn availability", async (t) => {
  const f = await fixture(t),
    cid = f.clinic.clinicId;
  await f.publish();
  const first = await f.accounts.createSlot(who(), cid, f.input());
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(cid, f.users.doc.id);
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(?,?,'practitioner',0)",
    )
    .run(cid, f.users.doc.id);
  assert.equal(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots.length,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(first.id).status,
    "cancelled",
  );
  const second = await f.accounts.createSlot(who(), cid, f.input());
  f.sqlite
    .prepare(
      "UPDATE clinic_memberships SET role='receptionist' WHERE clinic_id=? AND account_id=?",
    )
    .run(cid, f.users.doc.id);
  f.sqlite
    .prepare(
      "UPDATE clinic_memberships SET role='practitioner' WHERE clinic_id=? AND account_id=?",
    )
    .run(cid, f.users.doc.id);
  assert.equal(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots.length,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(second.id).status,
    "cancelled",
  );
});

test("exact public slot lookup rechecks publication, time, assignment and revocation without identity access", async (t) => {
  for (const unavailable of [
    "private",
    "booked",
    "cancelled",
    "past",
    "horizon",
    "membership",
    "revoked",
    "wrong-clinic",
  ]) {
    const f = await fixture(t),
      cid = f.clinic.clinicId;
    await f.publish();
    const slot = await f.accounts.createSlot(who(), cid, f.input());
    const publicSlot = await f.availability.getPublicSlot(
      f.clinic.slug,
      slot.id,
    );
    assert.equal(publicSlot.id, slot.id);
    assert.doesNotMatch(
      JSON.stringify(publicSlot),
      /practitionerId|patient|@example|PRIVATE|requestId/,
    );
    if (unavailable === "private")
      await f.accounts.updateClinicDirectorySettings(who(), cid, {
        published: false,
      });
    if (["booked", "cancelled"].includes(unavailable))
      f.sqlite
        .prepare("UPDATE appointment_slots SET status=? WHERE id=?")
        .run(unavailable, slot.id);
    if (unavailable === "past") f.setNow(slot.startsAt + 1);
    if (unavailable === "horizon") f.setNow(slot.startsAt - 90 * 86400000 - 1);
    if (unavailable === "membership")
      f.sqlite
        .prepare(
          "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
        )
        .run(cid, f.users.doc.id);
    if (unavailable === "revoked")
      f.sqlite
        .prepare("INSERT INTO deleted_identities(identity_hash) VALUES(?)")
        .run(await identityHash("doc"));
    const slug =
      unavailable === "wrong-clinic"
        ? "clinic-11111111-1111-4111-8111-111111111111"
        : f.clinic.slug;
    await reject(
      () => f.availability.getPublicSlot(slug, slot.id),
      "slot_not_found",
    );
  }
});

test("exact public slot HTTP route is bearer-free, no-store and rejects query injection", async (t) => {
  const f = await fixture(t);
  await f.publish();
  const slot = await f.accounts.createSlot(who(), f.clinic.clinicId, f.input());
  let identityReads = 0;
  const app = createApp({
    availability: f.availability,
    verifyIdentity: async () => {
      identityReads++;
      throw Error("must not authenticate public lookup");
    },
  });
  const url = `https://api.booking.aladdinpop.com/v1/directory/${f.clinic.slug}/availability/${slot.id}`;
  const response = await app(
    new Request(url, { headers: { origin: "https://booking.aladdinpop.com" } }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    "https://booking.aladdinpop.com",
  );
  assert.equal((await response.json()).id, slot.id);
  assert.equal((await app(new Request(url + "?patientId=7"))).status, 400);
  assert.equal((await app(new Request(url, { method: "POST" }))).status, 405);
  assert.equal(identityReads, 0);
});
