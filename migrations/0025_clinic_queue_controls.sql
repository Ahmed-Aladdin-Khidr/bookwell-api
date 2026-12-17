ALTER TABLE clinics ADD COLUMN queue_policy TEXT NOT NULL DEFAULT 'arrival' CHECK(queue_policy IN ('arrival','managed'));
ALTER TABLE clinics ADD COLUMN queue_revision INTEGER NOT NULL DEFAULT 0 CHECK(queue_revision BETWEEN 0 AND 9007199254740990);
ALTER TABLE appointments ADD COLUMN queue_rank INTEGER CHECK(queue_rank IS NULL OR queue_rank BETWEEN -9007199254740991 AND 9007199254740991);
ALTER TABLE office_appointments ADD COLUMN queue_rank INTEGER CHECK(queue_rank IS NULL OR queue_rank BETWEEN -9007199254740991 AND 9007199254740991);
-- This view contains ordering/count identifiers, never contact or health data.
CREATE VIEW clinic_queue_entries AS
 SELECT a.id,'patient' AS source,a.clinic_id,a.slot_id,a.status,a.starts_at,a.checked_in_at,a.arrival_requested_at,a.consultation_started_at,a.consulting_practitioner_id,s.practitioner_id,
  CASE WHEN c.queue_policy='managed' THEN COALESCE(a.queue_rank,a.checked_in_at) ELSE a.checked_in_at END AS effective_rank
 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN clinics c ON c.id=a.clinic_id
 WHERE a.kind='clinic' AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=a.patient_identity_hash)
 UNION ALL
 SELECT a.id,'office',a.clinic_id,a.slot_id,a.status,a.starts_at,a.checked_in_at,NULL,a.consultation_started_at,a.consulting_practitioner_id,s.practitioner_id,
  CASE WHEN c.queue_policy='managed' THEN COALESCE(a.queue_rank,a.checked_in_at) ELSE a.checked_in_at END
 FROM office_appointments a JOIN appointment_slots s ON s.id=a.slot_id JOIN clinics c ON c.id=a.clinic_id;
CREATE TRIGGER patient_queue_insert AFTER INSERT ON appointments WHEN NEW.status IN ('checked_in','in_consultation') BEGIN
 UPDATE clinics SET queue_revision=queue_revision+1 WHERE id=NEW.clinic_id;
END;
CREATE TRIGGER patient_queue_transition AFTER UPDATE OF status,checked_in_at ON appointments
WHEN (NEW.status IS NOT OLD.status OR NEW.checked_in_at IS NOT OLD.checked_in_at) AND (NEW.status IN ('checked_in','in_consultation') OR OLD.status IN ('checked_in','in_consultation')) BEGIN
 UPDATE clinics SET queue_revision=queue_revision+1 WHERE id=NEW.clinic_id;
END;
CREATE TRIGGER office_queue_insert AFTER INSERT ON office_appointments WHEN NEW.status IN ('checked_in','in_consultation') BEGIN
 UPDATE clinics SET queue_revision=queue_revision+1 WHERE id=NEW.clinic_id;
END;
CREATE TRIGGER office_queue_transition AFTER UPDATE OF status,checked_in_at ON office_appointments
WHEN (NEW.status IS NOT OLD.status OR NEW.checked_in_at IS NOT OLD.checked_in_at) AND (NEW.status IN ('checked_in','in_consultation') OR OLD.status IN ('checked_in','in_consultation')) BEGIN
 UPDATE clinics SET queue_revision=queue_revision+1 WHERE id=NEW.clinic_id;
END;
CREATE TABLE clinic_queue_commands (
 id TEXT PRIMARY KEY,
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 actor_id INTEGER NOT NULL REFERENCES accounts(id),
 actor_hash TEXT NOT NULL,
 request_id TEXT NOT NULL,
 intent_json TEXT NOT NULL CHECK(json_valid(intent_json)),
 kind TEXT NOT NULL CHECK(kind IN ('settings','next')),
 policy TEXT CHECK(policy IS NULL OR policy IN ('arrival','managed')),
 source TEXT CHECK(source IS NULL OR source IN ('patient','office')),
 appointment_id TEXT,
 expected_revision INTEGER NOT NULL,
 clinic_timezone TEXT NOT NULL,
 day_from INTEGER NOT NULL,
 day_until INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 UNIQUE(clinic_id,actor_id,request_id)
);
CREATE TRIGGER clinic_queue_command_guard BEFORE INSERT ON clinic_queue_commands BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND m.account_id=NEW.actor_id
   AND (m.is_owner=1 OR (NEW.kind='next' AND m.role='receptionist')))
  OR EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=NEW.actor_hash)
 THEN RAISE(ABORT,'queue_permission_revoked') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM clinics WHERE id=NEW.clinic_id AND queue_revision=NEW.expected_revision AND queue_revision<9007199254740990 AND timezone=NEW.clinic_timezone)
 THEN RAISE(ABORT,'queue_stale_revision') END;
 SELECT CASE WHEN NEW.kind='next' AND (
  NOT EXISTS(SELECT 1 FROM clinics WHERE id=NEW.clinic_id AND queue_policy='managed')
  OR NOT EXISTS(SELECT 1 FROM clinic_queue_entries q WHERE q.clinic_id=NEW.clinic_id AND q.source=NEW.source AND q.id=NEW.appointment_id AND q.status='checked_in' AND q.checked_in_at IS NOT NULL AND q.starts_at>=NEW.day_from AND q.starts_at<NEW.day_until)
  OR (SELECT MIN(effective_rank) FROM clinic_queue_entries WHERE clinic_id=NEW.clinic_id AND status='checked_in' AND checked_in_at IS NOT NULL AND starts_at>=NEW.day_from AND starts_at<NEW.day_until)<=-9007199254740990)
 THEN RAISE(ABORT,'queue_move_unavailable') END;
END;
CREATE TRIGGER clinic_queue_command_apply AFTER INSERT ON clinic_queue_commands BEGIN
 UPDATE appointments SET queue_rank=(SELECT MIN(effective_rank)-1 FROM clinic_queue_entries WHERE clinic_id=NEW.clinic_id AND status='checked_in' AND checked_in_at IS NOT NULL AND starts_at>=NEW.day_from AND starts_at<NEW.day_until)
 WHERE NEW.kind='next' AND NEW.source='patient' AND id=NEW.appointment_id AND clinic_id=NEW.clinic_id AND status='checked_in';
 UPDATE office_appointments SET queue_rank=(SELECT MIN(effective_rank)-1 FROM clinic_queue_entries WHERE clinic_id=NEW.clinic_id AND status='checked_in' AND checked_in_at IS NOT NULL AND starts_at>=NEW.day_from AND starts_at<NEW.day_until)
 WHERE NEW.kind='next' AND NEW.source='office' AND id=NEW.appointment_id AND clinic_id=NEW.clinic_id AND status='checked_in';
 UPDATE clinics SET queue_policy=CASE WHEN NEW.kind='settings' THEN NEW.policy ELSE queue_policy END,queue_revision=queue_revision+1 WHERE id=NEW.clinic_id;
END;
