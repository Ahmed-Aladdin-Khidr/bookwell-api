-- Durable patient-owned bookings; never apply the retired demo's24h expiry.
CREATE TABLE IF NOT EXISTS appointments (
 id TEXT PRIMARY KEY,
 slot_id TEXT NOT NULL REFERENCES appointment_slots(id),
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 patient_id INTEGER NOT NULL REFERENCES accounts(id),
 patient_identity_hash TEXT NOT NULL,
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 16 AND 64),
 clinic_snapshot TEXT NOT NULL CHECK(json_valid(clinic_snapshot)),
 practitioner_snapshot TEXT NOT NULL CHECK(json_valid(practitioner_snapshot)),
 starts_at INTEGER NOT NULL CHECK(starts_at>0),
 ends_at INTEGER NOT NULL CHECK(ends_at>starts_at AND ends_at-starts_at BETWEEN 300000 AND 10800000 AND (ends_at-starts_at)%300000=0),
 kind TEXT NOT NULL CHECK(kind IN ('clinic','video')),
 status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','checked_in','in_consultation','completed','cancelled','no_show')),
 created_at INTEGER NOT NULL,
 cancelled_at INTEGER,
 CHECK((status='cancelled')=(cancelled_at IS NOT NULL)),
 UNIQUE(patient_id,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS appointments_active_slot ON appointments(slot_id)
 WHERE status IN ('scheduled','checked_in','in_consultation');
CREATE INDEX IF NOT EXISTS appointments_patient_time ON appointments(patient_id,starts_at,id);
CREATE INDEX IF NOT EXISTS appointments_clinic_time ON appointments(clinic_id,starts_at,id);
-- Triggers share the INSERT transaction: no claimed slot without its booking/membership.
CREATE TRIGGER IF NOT EXISTS appointments_claim_slot
AFTER INSERT ON appointments
WHEN NEW.status IN ('scheduled','checked_in','in_consultation')
BEGIN
 UPDATE appointment_slots SET status='booked' WHERE id=NEW.slot_id AND status='open';
 INSERT INTO clinic_memberships(clinic_id,account_id,role,is_owner)
 VALUES(NEW.clinic_id,NEW.patient_id,'patient',0)
 ON CONFLICT(clinic_id,account_id) DO NOTHING;
END;
-- Only future availability for a still-authorized practitioner may reopen.
CREATE TRIGGER IF NOT EXISTS appointments_cancel_slot
AFTER UPDATE OF status ON appointments
WHEN NEW.status='cancelled' AND OLD.status IN ('scheduled','checked_in')
BEGIN
 UPDATE appointment_slots SET status=CASE
  WHEN starts_at>NEW.cancelled_at
   AND EXISTS (SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=appointment_slots.clinic_id AND m.account_id=appointment_slots.practitioner_id AND m.role IN ('practitioner','dentist'))
   AND NOT EXISTS (SELECT 1 FROM deleted_identities d WHERE d.identity_hash=appointment_slots.practitioner_identity_hash)
  THEN 'open' ELSE 'cancelled' END
 WHERE id=NEW.slot_id AND status='booked'
  AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id=NEW.slot_id AND a.status IN ('scheduled','checked_in','in_consultation'));
END;
