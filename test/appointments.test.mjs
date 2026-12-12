import test from "node:test";
import assert from "node:assert/strict";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
import {
  d1Accounts,
  identityHash,
} from "../src/features/accounts/d1-accounts.mjs";
import { publicAvailability } from "../src/features/availability/d1-availability.mjs";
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
  publicEmail: "desk@example.invalid",
};
const rejects = (action, code) =>
  assert.rejects(action, (error) => error.code === code);
async function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
    "migrations/0007_patient_appointments.sql",
  ]);
  t.after(db.close);
  let stamp = 1800000000000,
    counter = 0;
  const accounts = d1Accounts(db.database, { now: () => stamp }),
    users = {};
  for (const uid of [
    "owner",
    "doc",
    "patient",
    "second",
    "reception",
    "otherOwner",
  ])
    users[uid] = (await accounts.createSession(who(uid))).user;
  const clinic = await accounts.createClinic(who(), {
    name: "PRIVATE workspace",
    timezone: "Africa/Cairo",
    requestId: "synthetic-clinic-request",
  });
  for (const [uid, role] of [
    ["doc", "practitioner"],
    ["reception", "receptionist"],
  ])
    db.sqlite
      .prepare(
        "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,?,0)",
      )
      .run(clinic.clinicId, users[uid].id, role);
  await accounts.updateClinicDirectorySettings(who(), clinic.clinicId, {
    published: true,
    profile,
    confirmPublic: true,
  });
  const slot = (extra = {}) =>
    accounts.createSlot(who(), clinic.clinicId, {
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
  const input = (id, extra = {}) => ({
    slotId: id,
    confirmClinicAccess: true,
    requestId: "synthetic-booking-request-" + ++counter,
    ...extra,
  });
  return {
    ...db,
    accounts,
    users,
    clinic,
    slot,
    input,
    now: () => stamp,
    setNow: (value) => (stamp = value),
    availability: publicAvailability(db.database, { now: () => stamp }),
  };
}
function beforeRun(f, starts, action) {
  const prepare = f.database.prepare;
  let applied = false;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          run: async () => {
            if (!applied && sql.startsWith(starts)) {
              applied = true;
              await action();
            }
            return bound.run();
          },
        };
      },
    };
  };
}
test("booking derives patient identity, claims one slot and creates only a patient membership", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = f.input(slot.id),
    appointment = await f.accounts.bookAppointment(who("patient"), input);
  assert.equal(appointment.status, "scheduled");
  assert.equal(appointment.clinic.name, profile.name);
  assert.equal(appointment.clinic.nameAr, profile.nameAr);
  assert.equal(appointment.clinic.publicEmail, profile.publicEmail);
  assert.equal(appointment.startsAt, slot.startsAt);
  assert.deepEqual(
    {
      ...f.sqlite
        .prepare(
          "SELECT role,is_owner FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
        )
        .get(f.clinic.clinicId, f.users.patient.id),
    },
    { role: "patient", is_owner: 0 },
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
  assert.ok(!JSON.stringify(appointment).includes("PRIVATE"));
  assert.ok(!JSON.stringify(appointment).includes(who("patient").email));
  assert.equal("patientId" in appointment, false);
  assert.equal(
    (await f.availability.listPublicSlots(f.clinic.slug)).slots.length,
    0,
  );
});
test("simultaneous patients get one durable booking and no losing membership", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  const outcomes = await Promise.allSettled(
    ["patient", "second"].map((uid) =>
      f.accounts.bookAppointment(who(uid), f.input(slot.id)),
    ),
  );
  assert.equal(outcomes.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    outcomes.find((r) => r.status === "rejected").reason.code,
    "slot_conflict",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    1,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT count(*) AS n FROM clinic_memberships WHERE role='patient'",
      )
      .get().n,
    1,
  );
});
test("concurrent identical intents and replay after cancellation return the same current record without reopening", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = f.input(slot.id);
  const [first, second] = await Promise.all([
    f.accounts.bookAppointment(who("patient"), input),
    f.accounts.bookAppointment(who("patient"), input),
  ]);
  assert.equal(first.id, second.id);
  await f.accounts.cancelMyAppointment(who("patient"), first.id);
  const replay = await f.accounts.bookAppointment(who("patient"), input);
  assert.equal(replay.id, first.id);
  assert.equal(replay.status, "cancelled");
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    1,
  );
  const other = await f.slot({ startsAt: f.now() + 7200000 });
  await rejects(
    () =>
      f.accounts.bookAppointment(who("patient"), {
        ...input,
        slotId: other.id,
      }),
    "idempotency_conflict",
  );
});
test("same-intent race after the first replay read still returns the committed booking", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = f.input(slot.id),
    prepare = f.database.prepare;
  let intercept = true,
    first;
  f.database.prepare = (sql) => {
    const statement = prepare(sql);
    return {
      bind: (...values) => {
        const bound = statement.bind(...values);
        return {
          ...bound,
          first: async () => {
            const result = await bound.first();
            if (
              intercept &&
              sql ===
                "SELECT id,slot_id FROM appointments WHERE patient_id=? AND request_id=?"
            ) {
              intercept = false;
              first = await f.accounts.bookAppointment(who("patient"), input);
            }
            return result;
          },
        };
      },
    };
  };
  const replay = await f.accounts.bookAppointment(who("patient"), input);
  assert.equal(replay.id, first.id);
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    1,
  );
});
test("patient ownership, explicit consent and server-owned roles reject cross-patient access and injected fields", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = f.input(slot.id);
  for (const extra of [
    { confirmClinicAccess: false },
    { patientId: f.users.second.id },
    { role: "practitioner" },
    { status: "checked_in" },
    { email: "private@example.invalid" },
  ])
    await rejects(
      () => f.accounts.bookAppointment(who("patient"), { ...input, ...extra }),
      "invalid_appointment",
    );
  const booking = await f.accounts.bookAppointment(who("patient"), input);
  await rejects(
    () => f.accounts.getMyAppointment(who("second"), booking.id),
    "appointment_not_found",
  );
  await rejects(
    () => f.accounts.cancelMyAppointment(who("second"), booking.id),
    "appointment_not_found",
  );
  assert.equal(
    (await f.accounts.listMyAppointments(who("second"))).appointments.length,
    0,
  );
  await rejects(
    () =>
      f.accounts.bookAppointment(
        { ...who("patient"), emailVerified: false },
        input,
      ),
    "verification_required",
  );
});
test("booking never replaces an existing owner or receptionist membership", async (t) => {
  const f = await fixture(t),
    one = await f.slot(),
    two = await f.slot({ startsAt: f.now() + 7200000 });
  await f.accounts.bookAppointment(who(), f.input(one.id));
  await f.accounts.bookAppointment(who("reception"), f.input(two.id));
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT is_owner FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.owner.id).is_owner,
    1,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.reception.id).role,
    "receptionist",
  );
});
test("private appointment snapshots survive directory withdrawal, edits and the retired demo expiry window", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    input = f.input(slot.id),
    booking = await f.accounts.bookAppointment(who("patient"), input);
  await f.accounts.updateClinicDirectorySettings(who(), f.clinic.clinicId, {
    published: false,
    profile: { ...profile, name: "Changed draft" },
  });
  f.setNow(f.now() + 3 * 86400000);
  const retained = await f.accounts.getMyAppointment(
    who("patient"),
    booking.id,
  );
  assert.equal(retained.clinic.name, profile.name);
  assert.equal(
    (await f.accounts.listMyAppointments(who("patient"))).appointments.length,
    1,
  );
  assert.equal(
    (await f.accounts.bookAppointment(who("patient"), input)).id,
    booking.id,
  );
  await f.accounts.cancelMyAppointment(who("patient"), booking.id);
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "cancelled",
  );
});
test("offboarded practitioner remains unavailable in private history and cancellation cannot republish its slot", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    booking = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  f.sqlite
    .prepare(
      "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
    )
    .run(f.clinic.clinicId, f.users.doc.id);
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), booking.id))
      .practitionerAvailable,
    false,
  );
  await f.accounts.cancelMyAppointment(who("patient"), booking.id);
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "cancelled",
  );
});
test("cancellation is idempotent and cannot reopen a later booking by a different patient", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    one = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  const cancelled = await Promise.all([
    f.accounts.cancelMyAppointment(who("patient"), one.id),
    f.accounts.cancelMyAppointment(who("patient"), one.id),
  ]);
  assert.ok(cancelled.every((row) => row.status === "cancelled"));
  const two = await f.accounts.bookAppointment(who("second"), f.input(slot.id));
  await f.accounts.cancelMyAppointment(who("patient"), one.id);
  assert.equal(
    (await f.accounts.getMyAppointment(who("second"), two.id)).status,
    "scheduled",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
});
for (const cause of [
  "patient_deleted",
  "practitioner_removed",
  "clinic_withdrawn",
  "profile_changed",
])
  test("booking rechecks " + cause + " inside the write", async (t) => {
    const f = await fixture(t),
      slot = await f.slot();
    beforeRun(f, "INSERT INTO appointments", async () => {
      if (cause === "patient_deleted")
        f.sqlite
          .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
          .run(await identityHash("patient"));
      if (cause === "practitioner_removed")
        f.sqlite
          .prepare(
            "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
          )
          .run(f.clinic.clinicId, f.users.doc.id);
      if (cause === "clinic_withdrawn")
        f.sqlite
          .prepare("UPDATE clinics SET directory_visible=0 WHERE id=?")
          .run(f.clinic.clinicId);
      if (cause === "profile_changed")
        f.sqlite
          .prepare(
            "UPDATE clinic_directory_profiles SET profile_json=? WHERE clinic_id=?",
          )
          .run(
            JSON.stringify({ ...profile, name: "Changed during booking" }),
            f.clinic.clinicId,
          );
    });
    await rejects(
      () => f.accounts.bookAppointment(who("patient"), f.input(slot.id)),
      cause === "patient_deleted" ? "identity_revoked" : "slot_conflict",
    );
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
      0,
    );
    assert.equal(
      f.sqlite
        .prepare(
          "SELECT count(*) AS n FROM clinic_memberships WHERE role='patient'",
        )
        .get().n,
      0,
    );
  });
test("consultation start race cannot be overwritten by stale patient cancellation", async (t) => {
  const f = await fixture(t),
    slot = await f.slot(),
    booking = await f.accounts.bookAppointment(
      who("patient"),
      f.input(slot.id),
    );
  beforeRun(f, "UPDATE appointments SET status='cancelled'", () =>
    f.sqlite
      .prepare("UPDATE appointments SET status='in_consultation' WHERE id=?")
      .run(booking.id),
  );
  await rejects(
    () => f.accounts.cancelMyAppointment(who("patient"), booking.id),
    "appointment_conflict",
  );
  assert.equal(
    (await f.accounts.getMyAppointment(who("patient"), booking.id)).status,
    "in_consultation",
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
});
test("chronological pagination is bounded and rejects malformed/coerced cursors", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) {
    const slot = await f.slot({ startsAt: f.now() + (i + 1) * 3600000 });
    await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  }
  const first = await f.accounts.listMyAppointments(who("patient"), {
      limit: 1,
    }),
    next = await f.accounts.listMyAppointments(who("patient"), {
      limit: 1,
      after: first.nextAfter,
    });
  assert.notEqual(first.appointments[0].id, next.appointments[0].id);
  const bad = btoa(JSON.stringify([1, [first.appointments[0].id]]))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  for (const options of [
    { limit: 0 },
    { limit: 51 },
    { limit: true },
    { after: "https://private.invalid" },
    { after: bad },
    { patientId: 4 },
  ])
    await rejects(
      () => f.accounts.listMyAppointments(who("patient"), options),
      "invalid_pagination",
    );
});
test("one patient cannot concurrently book overlapping slots across clinics, while adjacent times remain valid", async (t) => {
  const f = await fixture(t),
    first = await f.slot();
  const clinic = await f.accounts.createClinic(who("otherOwner"), {
    name: "PRIVATE second workspace",
    timezone: "Asia/Riyadh",
    requestId: "synthetic-other-clinic",
  });
  await f.accounts.updateClinicDirectorySettings(
    who("otherOwner"),
    clinic.clinicId,
    {
      published: true,
      profile: { ...profile, name: "Second public clinic" },
      confirmPublic: true,
    },
  );
  const second = await f.accounts.createSlot(
    who("otherOwner"),
    clinic.clinicId,
    {
      practitionerId: f.users.otherOwner.id,
      publicName: "Second clinician",
      publicNameAr: "",
      startsAt: first.startsAt,
      durationMinutes: 30,
      kind: "clinic",
      confirmPublic: true,
      requestId: "synthetic-other-slot",
    },
  );
  const outcomes = await Promise.allSettled(
    [first, second].map((slot) =>
      f.accounts.bookAppointment(who("patient"), f.input(slot.id)),
    ),
  );
  assert.equal(outcomes.filter((row) => row.status === "fulfilled").length, 1);
  assert.equal(
    outcomes.find((row) => row.status === "rejected").reason.code,
    "slot_conflict",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    1,
  );
  const adjacent = await f.slot({ startsAt: first.endsAt });
  assert.equal(
    (await f.accounts.bookAppointment(who("patient"), f.input(adjacent.id)))
      .status,
    "scheduled",
  );
});
test("membership failure rolls back both appointment and slot claim in the same SQL transaction", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  f.sqlite.exec(
    "CREATE TRIGGER reject_patient_membership BEFORE INSERT ON clinic_memberships WHEN NEW.role='patient' BEGIN SELECT RAISE(ABORT,'synthetic_membership_failure'); END",
  );
  await assert.rejects(() =>
    f.accounts.bookAppointment(who("patient"), f.input(slot.id)),
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
test("malformed source contact snapshots fail before claiming availability", async (t) => {
  const f = await fixture(t),
    slot = await f.slot();
  f.sqlite
    .prepare(
      "UPDATE clinic_directory_profiles SET profile_json=? WHERE clinic_id=?",
    )
    .run(JSON.stringify({ ...profile, name: "" }), f.clinic.clinicId);
  await rejects(
    () => f.accounts.bookAppointment(who("patient"), f.input(slot.id)),
    "temporarily_unavailable",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM appointments").get().n,
    0,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
test("booking routes retain CORS, verified identity and pre-body write limiting", async () => {
  const { createApp } = await import("../src/app.mjs");
  let writes = 0;
  const handler = createApp({
    accounts: { bookAppointment: async () => writes++ },
    verifyIdentity: async () => who("patient"),
    accountLimiter: async (_r, phase) => phase === "request",
  });
  const response = await handler(
    new Request("https://api.example.invalid/v1/appointments", {
      method: "POST",
      headers: {
        origin: "https://booking.aladdinpop.com",
        authorization: "Bearer synthetic",
        "content-type": "application/json",
      },
      body: "private-unparsed-input",
    }),
  );
  assert.equal(response.status, 429);
  assert.equal(writes, 0);
  assert.equal(
    response.headers.get("access-control-allow-origin"),
    "https://booking.aladdinpop.com",
  );
  for (const [path, method] of [
    ["/appointments", "POST"],
    ["/me/appointments", "GET"],
    ["/me/appointments/11111111-1111-4111-8111-111111111111", "DELETE"],
  ]) {
    const preflight = await handler(
      new Request("https://api.example.invalid/v1" + path, {
        method: "OPTIONS",
        headers: {
          origin: "https://booking.aladdinpop.com",
          "access-control-request-method": method,
          "access-control-request-headers": "Authorization, Content-Type",
        },
      }),
    );
    assert.equal(preflight.status, 204);
  }
});
test("Node HTTP adapter executes actual patient booking/list/detail/cancel requests with isolated storage", async (t) => {
  const { createApp } = await import("../src/app.mjs"),
    { createNodeServer } = await import("../src/node-server.mjs");
  const f = await fixture(t),
    slot = await f.slot(),
    server = createNodeServer(
      createApp({
        accounts: f.accounts,
        verifyIdentity: async (token) => who(token),
      }),
    );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port + "/v1",
    headers = {
      authorization: "Bearer patient",
      "content-type": "application/json",
      origin: "https://booking.aladdinpop.com",
    };
  assert.equal(
    (await fetch(base + "/appointments", { method: "POST" })).status,
    401,
  );
  const booked = await fetch(base + "/appointments", {
    method: "POST",
    headers,
    body: JSON.stringify(f.input(slot.id)),
  });
  assert.equal(booked.status, 201);
  const appointment = await booked.json();
  assert.equal(booked.headers.get("cache-control"), "no-store");
  assert.match(booked.headers.get("x-robots-tag"), /noindex/);
  assert.equal(
    booked.headers.get("access-control-allow-origin"),
    "https://booking.aladdinpop.com",
  );
  const listing = await fetch(base + "/me/appointments", { headers });
  assert.equal((await listing.json()).appointments[0].id, appointment.id);
  assert.equal(
    (
      await fetch(base + "/me/appointments/" + appointment.id, {
        headers: { authorization: "Bearer second" },
      })
    ).status,
    404,
  );
  const cancelled = await fetch(base + "/me/appointments/" + appointment.id, {
    method: "DELETE",
    headers,
  });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).status, "cancelled");
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "open",
  );
});
