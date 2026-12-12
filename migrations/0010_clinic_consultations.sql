-- Operational workflow only: never fabricate historical consultation timestamps.
ALTER TABLE appointments ADD COLUMN consultation_started_at INTEGER
 CHECK(consultation_started_at IS NULL OR (consultation_started_at>0 AND (checked_in_at IS NULL OR consultation_started_at>=checked_in_at)));
ALTER TABLE appointments ADD COLUMN consultation_completed_at INTEGER
 CHECK(consultation_completed_at IS NULL OR (consultation_completed_at>0 AND (consultation_started_at IS NULL OR consultation_completed_at>=consultation_started_at)));
ALTER TABLE appointments ADD COLUMN consulting_practitioner_id INTEGER REFERENCES accounts(id);
-- Preserve legacy active state and its known assignment without guessing start times.
-- Conflicting legacy active sessions fail the unique index and require explicit reconciliation.
UPDATE appointments SET consulting_practitioner_id=(SELECT s.practitioner_id FROM appointment_slots s WHERE s.id=appointments.slot_id)
 WHERE status='in_consultation';
CREATE UNIQUE INDEX appointments_one_active_consultation
 ON appointments(consulting_practitioner_id) WHERE status='in_consultation';
CREATE INDEX appointments_queue_state
 ON appointments(clinic_id,kind,status,starts_at,checked_in_at,id);
CREATE TRIGGER appointments_first_consultation_timestamps
BEFORE UPDATE OF consultation_started_at,consultation_completed_at,consulting_practitioner_id,status ON appointments
WHEN (OLD.consultation_started_at IS NOT NULL AND NEW.consultation_started_at IS NOT OLD.consultation_started_at)
 OR (OLD.consultation_completed_at IS NOT NULL AND NEW.consultation_completed_at IS NOT OLD.consultation_completed_at)
 OR (OLD.consulting_practitioner_id IS NOT NULL AND NEW.consulting_practitioner_id IS NOT OLD.consulting_practitioner_id)
 OR (OLD.consultation_started_at IS NULL AND NEW.consultation_started_at IS NOT NULL AND (OLD.status!='checked_in' OR NEW.status!='in_consultation' OR NEW.checked_in_at IS NULL OR NEW.consulting_practitioner_id IS NULL))
 OR (OLD.consultation_completed_at IS NULL AND NEW.consultation_completed_at IS NOT NULL AND (OLD.status!='in_consultation' OR NEW.status!='completed' OR NEW.consulting_practitioner_id IS NULL))
 OR (OLD.consulting_practitioner_id IS NULL AND NEW.consulting_practitioner_id IS NOT NULL AND (OLD.status!='checked_in' OR NEW.status!='in_consultation'))
 OR (OLD.status IN ('completed','cancelled','no_show') AND NEW.status IS NOT OLD.status)
BEGIN
 SELECT RAISE(ABORT,'consultation_transition_conflict');
END;
CREATE TRIGGER appointments_consultation_state_update
BEFORE UPDATE OF status,consulting_practitioner_id ON appointments
WHEN NEW.status='in_consultation' AND
 (NEW.consulting_practitioner_id IS NULL OR
  (OLD.status!='in_consultation' AND (NEW.consultation_started_at IS NULL OR (NEW.kind='clinic' AND (OLD.status!='checked_in' OR NEW.checked_in_at IS NULL)))))
BEGIN
 SELECT RAISE(ABORT,'consultation_state_conflict');
END;
CREATE TRIGGER appointments_consultation_state_insert
BEFORE INSERT ON appointments
WHEN NEW.status='in_consultation' AND (NEW.consulting_practitioner_id IS NULL OR NEW.consultation_started_at IS NULL)
BEGIN
 SELECT RAISE(ABORT,'consultation_state_conflict');
END;
