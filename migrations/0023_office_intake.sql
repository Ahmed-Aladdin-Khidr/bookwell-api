-- Preserve existing appointments and their account-based contact fallback.
-- New bookings snapshot only the contact reviewed for that reservation.
ALTER TABLE appointments ADD COLUMN patient_contact_name TEXT
  CHECK(patient_contact_name IS NULL OR (length(trim(patient_contact_name)) BETWEEN 1 AND 100));
ALTER TABLE appointments ADD COLUMN patient_contact_phone TEXT
  CHECK(patient_contact_phone IS NULL OR (length(patient_contact_phone) BETWEEN 8 AND 16 AND substr(patient_contact_phone,1,1)='+'));
ALTER TABLE appointments ADD COLUMN booking_confirmed_at INTEGER;
ALTER TABLE appointments ADD COLUMN booking_confirmed_by INTEGER REFERENCES accounts(id);
ALTER TABLE appointments ADD COLUMN cancellation_reason TEXT
  CHECK(cancellation_reason IS NULL OR cancellation_reason IN ('clinic_rejected','slot_reassigned'));
ALTER TABLE appointments ADD COLUMN phone_follow_up_required INTEGER NOT NULL DEFAULT 0
  CHECK(phone_follow_up_required IN (0,1));
