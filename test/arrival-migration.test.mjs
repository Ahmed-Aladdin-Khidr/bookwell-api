import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
function fixture(t) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0009_platform_administration.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
    "migrations/0007_patient_appointments.sql",
  ]);
  t.after(db.close);
  db.sqlite
    .exec(`INSERT INTO accounts(id,firebase_uid,email) VALUES(1,'synthetic-doc','doc@example.invalid'),(2,'synthetic-patient','patient@example.invalid');
 INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone) VALUES(7,1,'synthetic-clinic-request','Private synthetic clinic','clinic-synthetic','Africa/Cairo');
 INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner) VALUES(7,1,'practitioner',1);
 INSERT INTO appointment_slots(id,clinic_id,practitioner_id,practitioner_identity_hash,created_by,request_id,public_name,public_name_ar,starts_at,ends_at,kind) VALUES('synthetic-slot',7,1,'synthetic-hash',1,'synthetic-slot-request','Public clinician','',1800000000000,1800001800000,'clinic');
 INSERT INTO appointments(id,slot_id,clinic_id,patient_id,patient_identity_hash,request_id,clinic_snapshot,practitioner_snapshot,starts_at,ends_at,kind,created_at) VALUES('synthetic-appointment','synthetic-slot',7,2,'synthetic-patient-hash','synthetic-booking-request','{}','{}',1800000000000,1800001800000,'clinic',1799999900000);`);
  db.sqlite.exec(fs.readFileSync("migrations/0008_clinic_arrival.sql", "utf8"));
  return db.sqlite;
}
test("arrival migration preserves existing bookings and pre-arrival cancellation rollback behavior", (t) => {
  const db = fixture(t);
  const before = db
    .prepare(
      "SELECT status,arrival_requested_at,checked_in_at FROM appointments",
    )
    .get();
  assert.deepEqual(
    { ...before },
    { status: "scheduled", arrival_requested_at: null, checked_in_at: null },
  );
  db.prepare(
    "UPDATE appointments SET status='cancelled',cancelled_at=? WHERE id=?",
  ).run(1799999999999, "synthetic-appointment");
  assert.equal(
    db.prepare("SELECT status FROM appointment_slots").get().status,
    "open",
  );
});
test("first requested and confirmed arrival timestamps are immutable and survive cancellation history", (t) => {
  const db = fixture(t);
  db.prepare("UPDATE appointments SET arrival_requested_at=?").run(
    1800000000100,
  );
  db.prepare("UPDATE appointments SET arrival_requested_at=?").run(
    1800000000100,
  );
  assert.throws(
    () =>
      db
        .prepare("UPDATE appointments SET arrival_requested_at=?")
        .run(1800000000200),
    /arrival_timestamp_conflict/,
  );
  assert.throws(
    () => db.exec("UPDATE appointments SET arrival_requested_at=NULL"),
    /arrival_timestamp_conflict/,
  );
  assert.throws(
    () => db.exec("UPDATE appointments SET checked_in_at=1800000000200"),
    /arrival_timestamp_conflict/,
  );
  db.exec(
    "UPDATE appointments SET status='checked_in',checked_in_at=1800000000200",
  );
  assert.throws(
    () => db.exec("UPDATE appointments SET checked_in_at=1800000000300"),
    /arrival_timestamp_conflict/,
  );
  db.exec(
    "UPDATE appointments SET status='cancelled',cancelled_at=1800000000300",
  );
  const history = db
    .prepare("SELECT arrival_requested_at,checked_in_at FROM appointments")
    .get();
  assert.equal(history.arrival_requested_at, 1800000000100);
  assert.equal(history.checked_in_at, 1800000000200);
});
test("arrival timestamps cannot turn a completed or cancelled appointment into a new check-in", (t) => {
  const db = fixture(t);
  db.exec("UPDATE appointments SET status='completed'");
  assert.throws(
    () => db.exec("UPDATE appointments SET arrival_requested_at=1800000000100"),
    /arrival_timestamp_conflict/,
  );
  assert.throws(
    () =>
      db.exec(
        "UPDATE appointments SET status='checked_in',checked_in_at=1800000000200",
      ),
    /arrival_timestamp_conflict/,
  );
  assert.equal(
    db.prepare("SELECT status FROM appointments").get().status,
    "completed",
  );
});
