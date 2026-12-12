import test from "node:test";
import assert from "node:assert/strict";
import { fixture, who, rejects } from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
import { createApp } from "../src/app.mjs";
async function setup(t) {
  const f = await fixture(t),
    slot = await f.slot(),
    record = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  return { ...f, record };
}
const read = (f, uid = "doc") =>
  f.accounts.getClinicAppointment(who(uid), f.clinic.clinicId, f.record.id);
test("appointment context uses current staff scope and never treats notification IDs as permission", async (t) => {
  const f = await setup(t);
  for (const uid of ["owner", "reception", "doc"])
    assert.equal((await read(f, uid)).appointment.id, f.record.id);
  assert.equal((await read(f)).canManageConsultation, true);
  assert.equal((await read(f, "owner")).canManageConsultation, false);
  await rejects(() => read(f, "patient"), "staff_required");
  await rejects(() => read(f, "otherOwner"), "staff_required");
  f.sqlite
    .prepare(
      "UPDATE clinics SET directory_visible=0,platform_paused=1 WHERE id=?",
    )
    .run(f.clinic.clinicId);
  assert.equal((await read(f)).appointment.id, f.record.id);
  f.sqlite
    .prepare("INSERT INTO deleted_identities(identity_hash)VALUES(?)")
    .run(await identityHash("patient"));
  await rejects(() => read(f), "appointment_not_found");
});
function intercept(f, action) {
  const prepare = f.database.prepare;
  let ran = false;
  f.database.prepare = (sql) => {
    const stmt = prepare(sql);
    return {
      bind: (...args) => {
        const bound = stmt.bind(...args);
        return {
          ...bound,
          first: async () => {
            const result = await bound.first();
            if (!ran && sql.startsWith("SELECT a.id,a.slot_id AS slotId")) {
              ran = true;
              await action();
            }
            return result;
          },
        };
      },
    };
  };
}
test("offboarding after a contact read discards the private context", async (t) => {
  const f = await setup(t);
  intercept(f, () =>
    f.sqlite
      .prepare(
        "DELETE FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .run(f.clinic.clinicId, f.users.doc.id),
  );
  await rejects(() => read(f), "staff_required");
});
test("assignment changes after a contact read are reauthorized before any details return", async (t) => {
  const f = await setup(t);
  f.sqlite
    .prepare(
      "INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(?,?,'practitioner',0)",
    )
    .run(f.clinic.clinicId, f.users.otherOwner.id);
  intercept(f, () =>
    f.sqlite
      .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
      .run(f.users.otherOwner.id, f.record.slotId),
  );
  await rejects(() => read(f), "appointment_not_found");
});
test("staff context HTTP is authenticated, no-store, query-strict and cross-origin protected", async (t) => {
  const f = await setup(t),
    app = createApp({
      accounts: f.accounts,
      verifyIdentity: async (token) => who(token),
    }),
    path = "/v1/clinics/" + f.clinic.clinicId + "/appointments/" + f.record.id;
  const req = (suffix = "", options = {}) =>
    new Request("https://api.example.invalid" + path + suffix, options);
  assert.equal((await app(req())).status, 401);
  const response = await app(
    req("", { headers: { authorization: "Bearer doc" } }),
  );
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(
    (
      await app(
        req("?patientId=1", { headers: { authorization: "Bearer doc" } }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await app(
        req("", {
          headers: {
            authorization: "Bearer doc",
            origin: "https://untrusted.example.invalid",
          },
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await app(
        req("", {
          method: "OPTIONS",
          headers: {
            origin: "https://booking.aladdinpop.com",
            "access-control-request-method": "GET",
            "access-control-request-headers": "Authorization",
          },
        }),
      )
    ).status,
    204,
  );
});

test("patient notification labels use their consented booking snapshot, while staff workspace names remain private", async (t) => {
  const f = await setup(t);
  f.sqlite
    .prepare("UPDATE clinics SET name='PRIVATE internal workspace' WHERE id=?")
    .run(f.clinic.clinicId);
  const patient = (await f.accounts.getMyNotifications(who("patient")))
      .notifications[0],
    staff = (await f.accounts.getMyNotifications(who("reception")))
      .notifications[0];
  assert.equal(patient.clinic.name, f.record.clinic.name);
  assert.equal(patient.clinic.nameAr, f.record.clinic.nameAr);
  assert.notEqual(patient.clinic.name, "PRIVATE internal workspace");
  assert.equal(staff.clinic.name, "PRIVATE internal workspace");
});

test("owner visibility after reassignment does not retain a stale clinical capability", async (t) => {
  const f = await fixture(t),
    slot = await f.slot({ practitionerId: f.users.owner.id }),
    record = await f.accounts.bookAppointment(who("patient"), f.input(slot.id));
  intercept(f, () =>
    f.sqlite
      .prepare("UPDATE appointment_slots SET practitioner_id=? WHERE id=?")
      .run(f.users.doc.id, record.slotId),
  );
  const current = await f.accounts.getClinicAppointment(
    who("owner"),
    f.clinic.clinicId,
    record.id,
  );
  assert.equal(current.appointment.id, record.id);
  assert.equal(current.canManageConsultation, false);
});
