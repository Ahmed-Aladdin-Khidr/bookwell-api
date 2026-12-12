import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { sqliteD1 } from "./support/sqlite-d1.mjs";
function legacy(t, statuses = ["in_consultation", "completed"]) {
  const db = sqliteD1([
    "migrations/0002_accounts.sql",
    "migrations/0003_clinic_workspaces.sql",
    "migrations/0005_public_directory.sql",
    "migrations/0006_appointment_slots.sql",
    "migrations/0007_patient_appointments.sql",
    "migrations/0008_clinic_arrival.sql",
    "migrations/0009_platform_administration.sql",
  ]);
  t.after(db.close);
  db.sqlite.exec(
    "INSERT INTO accounts(id,firebase_uid,email)VALUES(1,'synthetic-doc','doc@example.invalid'),(2,'synthetic-one','one@example.invalid'),(3,'synthetic-two','two@example.invalid'); INSERT INTO clinics(id,creator_id,request_id,name,slug,timezone)VALUES(7,1,'synthetic-clinic','Synthetic clinic','clinic-synthetic','Africa/Cairo'); INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)VALUES(7,1,'practitioner',1);",
  );
  statuses.forEach((status, index) => {
    const start = 1800000000000 + index * 3600000;
    db.sqlite
      .prepare(
        "INSERT INTO appointment_slots(id,clinic_id,practitioner_id,practitioner_identity_hash,created_by,request_id,public_name,public_name_ar,starts_at,ends_at,kind,status)VALUES(?,7,1,'synthetic-doc-hash',1,?,'Synthetic clinician','',?,?,'clinic','booked')",
      )
      .run("slot-" + index, "synthetic-slot-" + index, start, start + 1800000);
    db.sqlite
      .prepare(
        "INSERT INTO appointments(id,slot_id,clinic_id,patient_id,patient_identity_hash,request_id,clinic_snapshot,practitioner_snapshot,starts_at,ends_at,kind,status,created_at)VALUES(?,?,7,?,'synthetic-patient-hash',?,'{}','{}',?,?,'clinic',?,?)",
      )
      .run(
        "appointment-" + index,
        "slot-" + index,
        index + 2,
        "synthetic-booking-" + index,
        start,
        start + 1800000,
        status,
        start - 1000,
      );
  });
  return db;
}
const migration = () =>
  fs.readFileSync("migrations/0010_clinic_consultations.sql", "utf8");
test("consultation migration preserves historical states/arrival data and only backfills known active assignment", (t) => {
  const db = legacy(t),
    before = db.sqlite
      .prepare(
        "SELECT id,status,starts_at,ends_at,arrival_requested_at,checked_in_at FROM appointments ORDER BY id",
      )
      .all();
  db.sqlite.exec(migration());
  assert.deepEqual(
    db.sqlite
      .prepare(
        "SELECT id,status,starts_at,ends_at,arrival_requested_at,checked_in_at FROM appointments ORDER BY id",
      )
      .all(),
    before,
  );
  const rows = db.sqlite
    .prepare(
      "SELECT consultation_started_at,consultation_completed_at,consulting_practitioner_id FROM appointments ORDER BY id",
    )
    .all();
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      {
        consultation_started_at: null,
        consultation_completed_at: null,
        consulting_practitioner_id: 1,
      },
      {
        consultation_started_at: null,
        consultation_completed_at: null,
        consulting_practitioner_id: null,
      },
    ],
  );
  assert.equal(
    db.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM appointment_slots WHERE status='booked'",
      )
      .get().n,
    2,
  );
});
test("conflicting legacy active sessions fail and roll back migration rather than silently close or fabricate care", (t) => {
  const db = legacy(t, ["in_consultation", "in_consultation"]);
  db.sqlite.exec("BEGIN");
  assert.throws(() => db.sqlite.exec(migration()), /UNIQUE constraint failed/);
  db.sqlite.exec("ROLLBACK");
  assert.equal(
    db.sqlite
      .prepare(
        "SELECT COUNT(*) AS n FROM appointments WHERE status='in_consultation'",
      )
      .get().n,
    2,
  );
  assert.equal(
    db.sqlite
      .prepare("PRAGMA table_info(appointments)")
      .all()
      .some((row) => row.name === "consultation_started_at"),
    false,
  );
});
