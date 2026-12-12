-- Availability contains deliberate public labels, never patient or booking details.
CREATE TABLE IF NOT EXISTS appointment_slots (
 id TEXT PRIMARY KEY,
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 practitioner_id INTEGER NOT NULL REFERENCES accounts(id),
 practitioner_identity_hash TEXT NOT NULL,
 created_by INTEGER NOT NULL REFERENCES accounts(id),
 request_id TEXT NOT NULL,
 public_name TEXT NOT NULL CHECK(length(public_name) BETWEEN 2 AND 100),
 public_name_ar TEXT NOT NULL CHECK(length(public_name_ar) <= 100),
 starts_at INTEGER NOT NULL CHECK(starts_at > 0),
 ends_at INTEGER NOT NULL CHECK(ends_at > starts_at AND ends_at-starts_at BETWEEN 300000 AND 10800000 AND (ends_at-starts_at)%300000=0),
 kind TEXT NOT NULL CHECK(kind IN ('clinic','video')),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','booked','cancelled')),
 UNIQUE(clinic_id,created_by,request_id)
);
CREATE INDEX IF NOT EXISTS appointment_slots_clinic_time ON appointment_slots(clinic_id,starts_at,id);
CREATE INDEX IF NOT EXISTS appointment_slots_practitioner_time ON appointment_slots(practitioner_id,starts_at,ends_at) WHERE status IN ('open','booked');
-- Offboarding cannot silently republish an old slot when staff later rejoin.
CREATE TRIGGER IF NOT EXISTS appointment_slots_member_removed
AFTER DELETE ON clinic_memberships
BEGIN
 UPDATE appointment_slots SET status='cancelled'
 WHERE clinic_id=OLD.clinic_id AND practitioner_id=OLD.account_id AND status='open';
END;
CREATE TRIGGER IF NOT EXISTS appointment_slots_practitioner_demoted
AFTER UPDATE OF role ON clinic_memberships
WHEN OLD.role IN ('practitioner','dentist') AND NEW.role NOT IN ('practitioner','dentist')
BEGIN
 UPDATE appointment_slots SET status='cancelled'
 WHERE clinic_id=OLD.clinic_id AND practitioner_id=OLD.account_id AND status='open';
END;
CREATE TRIGGER IF NOT EXISTS appointment_slots_identity_deleted
AFTER INSERT ON deleted_identities
BEGIN
 UPDATE appointment_slots SET status='cancelled'
 WHERE practitioner_identity_hash=NEW.identity_hash AND status='open';
END;
