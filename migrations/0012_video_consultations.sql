-- Ephemeral signaling is separate from retained appointment/audit records.
CREATE TABLE video_sessions (
 id TEXT PRIMARY KEY,
 appointment_id TEXT NOT NULL REFERENCES appointments(id),
 patient_id INTEGER NOT NULL REFERENCES accounts(id),
 clinician_id INTEGER NOT NULL REFERENCES accounts(id),
 request_key TEXT NOT NULL CHECK(length(request_key) BETWEEN 16 AND 64),
 epoch TEXT NOT NULL,
 prior_epoch TEXT,
 admission_request_key TEXT,
 state TEXT NOT NULL CHECK(state IN ('waiting','admitted','ended','expired')),
 requested_at INTEGER NOT NULL CHECK(requested_at>0),
 admitted_at INTEGER,
 ended_at INTEGER,
 expires_at INTEGER NOT NULL CHECK(expires_at>requested_at),
 UNIQUE(patient_id,request_key),
 CHECK((admitted_at IS NULL)=(admission_request_key IS NULL)),
 CHECK((admitted_at IS NULL)=(prior_epoch IS NULL)),
 CHECK(admitted_at IS NULL OR admitted_at>=requested_at),
 CHECK(ended_at IS NULL OR ended_at>=COALESCE(admitted_at,requested_at)),
 CHECK((state IN ('ended','expired'))=(ended_at IS NOT NULL)),
 CHECK(state!='admitted' OR admitted_at IS NOT NULL),
 CHECK(expires_at<=COALESCE(admitted_at+3600000,requested_at+900000))
);
CREATE UNIQUE INDEX video_one_open_appointment ON video_sessions(appointment_id) WHERE state IN ('waiting','admitted');
CREATE INDEX video_expiry ON video_sessions(state,expires_at);
CREATE TABLE video_signals (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 session_id TEXT NOT NULL REFERENCES video_sessions(id),
 epoch TEXT NOT NULL,
 sender_id INTEGER NOT NULL REFERENCES accounts(id),
 client_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('offer','answer','ice')),
 payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB)) BETWEEN 1 AND 65536),
 created_at INTEGER NOT NULL CHECK(created_at>0),
 UNIQUE(session_id,epoch,sender_id,client_id)
);
CREATE INDEX video_signal_delivery ON video_signals(session_id,epoch,sender_id,id);
CREATE UNIQUE INDEX video_single_description ON video_signals(session_id,epoch,kind) WHERE kind IN ('offer','answer');
CREATE TRIGGER video_signal_immutable BEFORE UPDATE ON video_signals
BEGIN SELECT RAISE(ABORT,'video_signal_immutable'); END;
CREATE TRIGGER video_signal_guard BEFORE INSERT ON video_signals
WHEN NOT EXISTS (
 SELECT 1 FROM video_sessions v JOIN appointments a ON a.id=v.appointment_id JOIN appointment_slots s ON s.id=a.slot_id
 WHERE v.id=NEW.session_id AND v.epoch=NEW.epoch AND v.state='admitted' AND NEW.created_at>=v.admitted_at AND v.expires_at>NEW.created_at
 AND a.kind='video' AND a.status='in_consultation' AND a.consulting_practitioner_id=v.clinician_id
 AND a.patient_id=v.patient_id AND s.practitioner_id=v.clinician_id
 AND NEW.sender_id IN (v.patient_id,v.clinician_id)
 AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=v.clinician_id AND m.role IN ('practitioner','dentist'))
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash IN (a.patient_identity_hash,s.practitioner_identity_hash))
 AND ((NEW.kind='offer' AND NEW.sender_id=v.clinician_id)
 OR(NEW.kind='answer' AND NEW.sender_id=v.patient_id AND EXISTS(SELECT 1 FROM video_signals x WHERE x.session_id=v.id AND x.epoch=v.epoch AND x.kind='offer'))
 OR(NEW.kind='ice' AND EXISTS(SELECT 1 FROM video_signals x WHERE x.session_id=v.id AND x.epoch=v.epoch AND x.sender_id=NEW.sender_id AND x.kind IN ('offer','answer'))))
) OR (SELECT COUNT(*) FROM video_signals WHERE session_id=NEW.session_id)>=256
 OR COALESCE((SELECT SUM(length(CAST(payload AS BLOB))) FROM video_signals WHERE session_id=NEW.session_id),0)+length(CAST(NEW.payload AS BLOB))>524288
BEGIN SELECT RAISE(ABORT,'video_signal_conflict'); END;

-- Keep all existing clinic guards while adding a distinct admitted-video transition.
DROP TRIGGER appointments_first_consultation_timestamps;
CREATE TRIGGER appointments_first_consultation_timestamps
BEFORE UPDATE OF consultation_started_at,consultation_completed_at,consulting_practitioner_id,status ON appointments
WHEN (OLD.consultation_started_at IS NOT NULL AND NEW.consultation_started_at IS NOT OLD.consultation_started_at)
 OR (OLD.consultation_completed_at IS NOT NULL AND NEW.consultation_completed_at IS NOT OLD.consultation_completed_at)
 OR (OLD.consulting_practitioner_id IS NOT NULL AND NEW.consulting_practitioner_id IS NOT OLD.consulting_practitioner_id)
 OR (OLD.consultation_started_at IS NULL AND NEW.consultation_started_at IS NOT NULL AND
  (NEW.status!='in_consultation' OR NEW.consulting_practitioner_id IS NULL OR NOT (
   (NEW.kind='clinic' AND OLD.status='checked_in' AND NEW.checked_in_at IS NOT NULL)
   OR(NEW.kind='video' AND OLD.status='scheduled' AND EXISTS(SELECT 1 FROM video_sessions v WHERE v.appointment_id=NEW.id AND v.state='admitted' AND v.clinician_id=NEW.consulting_practitioner_id AND v.admitted_at=NEW.consultation_started_at)))))
 OR (OLD.consultation_completed_at IS NULL AND NEW.consultation_completed_at IS NOT NULL AND (OLD.status!='in_consultation' OR NEW.status!='completed' OR NEW.consulting_practitioner_id IS NULL))
 OR (OLD.consulting_practitioner_id IS NULL AND NEW.consulting_practitioner_id IS NOT NULL AND
  (NEW.status!='in_consultation' OR NOT ((NEW.kind='clinic' AND OLD.status='checked_in') OR(NEW.kind='video' AND OLD.status='scheduled' AND EXISTS(SELECT 1 FROM video_sessions v WHERE v.appointment_id=NEW.id AND v.state='admitted' AND v.clinician_id=NEW.consulting_practitioner_id)))))
 OR (OLD.status IN ('completed','cancelled','no_show') AND NEW.status IS NOT OLD.status)
BEGIN SELECT RAISE(ABORT,'consultation_transition_conflict'); END;
CREATE TRIGGER video_request_guard BEFORE INSERT ON video_sessions
WHEN NEW.state!='waiting' OR NEW.admitted_at IS NOT NULL OR NEW.ended_at IS NOT NULL OR NOT EXISTS(
 SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=NEW.appointment_id
 AND a.patient_id=NEW.patient_id AND s.practitioner_id=NEW.clinician_id AND a.kind='video' AND a.status='scheduled' AND s.status='booked'
 AND NEW.requested_at BETWEEN a.starts_at-900000 AND a.ends_at+900000
 AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=NEW.clinician_id AND m.role IN ('practitioner','dentist'))
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash IN (a.patient_identity_hash,s.practitioner_identity_hash)))
BEGIN SELECT RAISE(ABORT,'video_request_conflict'); END;
CREATE TRIGGER video_admission_guard BEFORE UPDATE OF state ON video_sessions
WHEN OLD.state='waiting' AND NEW.state='admitted' AND NOT EXISTS(
 SELECT 1 FROM appointments a JOIN appointment_slots s ON s.id=a.slot_id WHERE a.id=NEW.appointment_id
 AND a.patient_id=NEW.patient_id AND s.practitioner_id=NEW.clinician_id AND a.kind='video' AND a.status='scheduled'
 AND NEW.admitted_at BETWEEN a.starts_at-900000 AND a.ends_at+900000 AND NEW.expires_at>NEW.admitted_at
 AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=NEW.clinician_id AND m.role IN ('practitioner','dentist'))
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash IN (a.patient_identity_hash,s.practitioner_identity_hash)))
BEGIN SELECT RAISE(ABORT,'video_admission_conflict'); END;
CREATE TRIGGER video_session_immutable BEFORE UPDATE ON video_sessions
WHEN NEW.id IS NOT OLD.id OR NEW.appointment_id IS NOT OLD.appointment_id OR NEW.patient_id IS NOT OLD.patient_id
 OR NEW.clinician_id IS NOT OLD.clinician_id OR NEW.request_key IS NOT OLD.request_key OR NEW.requested_at IS NOT OLD.requested_at
 OR(OLD.state IN ('ended','expired') AND NEW.state IS NOT OLD.state)
 OR(OLD.admitted_at IS NOT NULL AND (NEW.admitted_at IS NOT OLD.admitted_at OR NEW.admission_request_key IS NOT OLD.admission_request_key OR NEW.epoch IS NOT OLD.epoch OR NEW.prior_epoch IS NOT OLD.prior_epoch))
 OR(OLD.ended_at IS NOT NULL AND NEW.ended_at IS NOT OLD.ended_at)
 OR(OLD.state='admitted' AND NEW.state='waiting')
 OR(OLD.state='waiting' AND NEW.state='admitted' AND (NEW.epoch=OLD.epoch OR NEW.prior_epoch IS NOT OLD.epoch OR NEW.admission_request_key IS NULL))
 OR(NOT(OLD.state='waiting' AND NEW.state='admitted') AND (NEW.epoch IS NOT OLD.epoch OR NEW.prior_epoch IS NOT OLD.prior_epoch OR NEW.admission_request_key IS NOT OLD.admission_request_key OR NEW.admitted_at IS NOT OLD.admitted_at OR NEW.expires_at IS NOT OLD.expires_at))
BEGIN SELECT RAISE(ABORT,'video_session_conflict'); END;
CREATE TRIGGER video_admission AFTER UPDATE OF state ON video_sessions WHEN OLD.state='waiting' AND NEW.state='admitted'
BEGIN
 UPDATE appointments SET status='in_consultation',consultation_started_at=NEW.admitted_at,consulting_practitioner_id=NEW.clinician_id
 WHERE id=NEW.appointment_id AND kind='video' AND status='scheduled';
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM appointments WHERE id=NEW.appointment_id AND status='in_consultation' AND consulting_practitioner_id=NEW.clinician_id AND consultation_started_at=NEW.admitted_at) THEN RAISE(ABORT,'video_admission_conflict') END;
 DELETE FROM video_signals WHERE session_id=NEW.id;
END;
CREATE TRIGGER video_end AFTER UPDATE OF state ON video_sessions WHEN OLD.state='admitted' AND NEW.state='ended'
BEGIN
 UPDATE appointments SET status='completed',consultation_completed_at=NEW.ended_at WHERE id=NEW.appointment_id AND status='in_consultation' AND consulting_practitioner_id=NEW.clinician_id;
END;
CREATE TRIGGER video_expired AFTER UPDATE OF state ON video_sessions WHEN OLD.state='admitted' AND NEW.state='expired'
BEGIN
 UPDATE appointments SET status='cancelled',cancelled_at=NEW.ended_at WHERE id=NEW.appointment_id AND status='in_consultation' AND consulting_practitioner_id=NEW.clinician_id;
END;
CREATE TRIGGER video_clear_signals AFTER UPDATE OF state,epoch ON video_sessions WHEN NEW.state IN ('ended','expired') OR NEW.epoch IS NOT OLD.epoch
BEGIN DELETE FROM video_signals WHERE session_id=NEW.id; END;
CREATE TRIGGER video_appointment_terminal AFTER UPDATE OF status ON appointments WHEN NEW.status IN ('cancelled','no_show','completed')
BEGIN
 UPDATE video_sessions SET state=CASE WHEN NEW.status='completed' THEN 'ended' ELSE 'expired' END,ended_at=COALESCE(NEW.consultation_completed_at,NEW.cancelled_at,expires_at)
 WHERE appointment_id=NEW.id AND state IN ('waiting','admitted');
END;
