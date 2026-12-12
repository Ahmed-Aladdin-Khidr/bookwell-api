-- Arrival is requested by the patient and independently confirmed by reception.
-- Additive columns preserve rollback compatibility with pre-arrival API versions.
ALTER TABLE appointments ADD COLUMN arrival_requested_at INTEGER
 CHECK(arrival_requested_at IS NULL OR arrival_requested_at>0);
ALTER TABLE appointments ADD COLUMN checked_in_at INTEGER
 CHECK(checked_in_at IS NULL OR checked_in_at>0);
CREATE INDEX IF NOT EXISTS appointments_clinic_arrival
 ON appointments(clinic_id,status,starts_at,id);
-- First recorded timestamps survive retries and later status changes.
CREATE TRIGGER IF NOT EXISTS appointments_first_arrival_timestamp
BEFORE UPDATE OF arrival_requested_at,checked_in_at ON appointments
WHEN (OLD.arrival_requested_at IS NOT NULL AND NEW.arrival_requested_at IS NOT OLD.arrival_requested_at)
 OR (OLD.checked_in_at IS NOT NULL AND NEW.checked_in_at IS NOT OLD.checked_in_at)
 OR (OLD.arrival_requested_at IS NULL AND NEW.arrival_requested_at IS NOT NULL AND (OLD.status!='scheduled' OR NEW.status!='scheduled'))
 OR (OLD.checked_in_at IS NULL AND NEW.checked_in_at IS NOT NULL AND (OLD.status!='scheduled' OR NEW.status!='checked_in'))
BEGIN
 SELECT RAISE(ABORT,'arrival_timestamp_conflict');
END;
