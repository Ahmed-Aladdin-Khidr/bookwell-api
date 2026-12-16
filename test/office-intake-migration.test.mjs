import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fixture, who, profile } from "./support/appointment-fixture.mjs";
import { identityHash } from "../src/features/accounts/d1-accounts.mjs";
test("intake migrations preserve legacy reservations, membership and contact fallback", async (t) => {
  const f = await fixture(t, { officeIntake: false }),
    slot = await f.slot();
  const id = crypto.randomUUID(),
    clinic = {
      clinicId: f.clinic.clinicId,
      slug: f.clinic.slug,
      name: profile.name,
      nameAr: profile.nameAr,
      location: profile.location,
      locationAr: profile.locationAr,
      publicPhone: profile.publicPhone,
      publicEmail: profile.publicEmail,
      timezone: "Africa/Cairo",
    };
  f.sqlite
    .prepare("UPDATE accounts SET name=?,phone=? WHERE id=?")
    .run("Legacy Patient", "+12025550100", f.users.patient.id);
  f.sqlite
    .prepare(
      "INSERT INTO appointments(id,slot_id,clinic_id,patient_id,patient_identity_hash,request_id,clinic_snapshot,practitioner_snapshot,starts_at,ends_at,kind,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    )
    .run(
      id,
      slot.id,
      f.clinic.clinicId,
      f.users.patient.id,
      await identityHash("patient"),
      "synthetic-legacy-booking-01",
      JSON.stringify(clinic),
      JSON.stringify({
        publicName: "Synthetic clinician",
        publicNameAr: "ممارس تجريبي",
      }),
      slot.startsAt,
      slot.endsAt,
      "clinic",
      f.now(),
    );
  for (const migration of [
    "0023_office_intake.sql",
    "0024_office_appointments.sql",
    "0025_clinic_queue_controls.sql",
  ])
    f.sqlite.exec(fs.readFileSync("migrations/" + migration, "utf8"));
  const patient = await f.accounts.getMyAppointment(who("patient"), id),
    staff = await f.accounts.getClinicAppointment(
      who("reception"),
      f.clinic.clinicId,
      id,
    );
  assert.equal(patient.status, "scheduled");
  assert.equal(patient.id, id);
  assert.equal(staff.patient.name, "Legacy Patient");
  assert.equal(staff.patient.phone, "+12025550100");
  assert.equal(
    f.sqlite
      .prepare("SELECT status FROM appointment_slots WHERE id=?")
      .get(slot.id).status,
    "booked",
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT role FROM clinic_memberships WHERE clinic_id=? AND account_id=?",
      )
      .get(f.clinic.clinicId, f.users.patient.id).role,
    "patient",
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) n FROM office_appointments").get().n,
    0,
  );
  assert.equal(f.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
});
