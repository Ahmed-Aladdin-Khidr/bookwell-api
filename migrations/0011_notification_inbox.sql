-- Typed private events and recipient acknowledgements. No historical notifications are invented.
CREATE TABLE notification_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 appointment_id TEXT NOT NULL REFERENCES appointments(id),
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 kind TEXT NOT NULL CHECK(kind IN ('appointment_booked','arrival_requested','patient_checked_in','consultation_started','consultation_completed','appointment_cancelled')),
 occurred_at INTEGER NOT NULL CHECK(occurred_at BETWEEN 1 AND 9007199254740991),
 UNIQUE(appointment_id,kind)
);
CREATE TABLE notification_recipients (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 event_id INTEGER NOT NULL REFERENCES notification_events(id),
 account_id INTEGER NOT NULL REFERENCES accounts(id),
 read_at INTEGER CHECK(read_at IS NULL OR read_at BETWEEN 1 AND 9007199254740991),
 UNIQUE(event_id,account_id)
);
CREATE INDEX notification_recipient_inbox ON notification_recipients(account_id,event_id,id);
CREATE INDEX notification_recipient_unread ON notification_recipients(account_id,event_id) WHERE read_at IS NULL;
CREATE TRIGGER notification_events_immutable BEFORE UPDATE ON notification_events
BEGIN SELECT RAISE(ABORT,'notification_event_immutable'); END;
CREATE TRIGGER notification_read_immutable BEFORE UPDATE ON notification_recipients
WHEN NEW.id IS NOT OLD.id OR NEW.event_id IS NOT OLD.event_id OR NEW.account_id IS NOT OLD.account_id
 OR(OLD.read_at IS NOT NULL AND NEW.read_at IS NOT OLD.read_at)
 OR(NEW.read_at IS NOT NULL AND NEW.read_at<(SELECT occurred_at FROM notification_events WHERE id=NEW.event_id))
BEGIN SELECT RAISE(ABORT,'notification_read_conflict'); END;

CREATE TRIGGER notify_appointment_booked AFTER INSERT ON appointments
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'appointment_booked',NEW.created_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='appointment_booked'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_arrival_requested AFTER UPDATE OF arrival_requested_at ON appointments WHEN OLD.arrival_requested_at IS NULL AND NEW.arrival_requested_at IS NOT NULL
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'arrival_requested',NEW.arrival_requested_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='arrival_requested'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_patient_checked_in AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='checked_in'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'patient_checked_in',NEW.checked_in_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='patient_checked_in'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_consultation_started AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='in_consultation'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'consultation_started',NEW.consultation_started_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='consultation_started'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_consultation_completed AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='completed'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'consultation_completed',NEW.consultation_completed_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='consultation_completed'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_appointment_cancelled AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='cancelled'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'appointment_cancelled',NEW.cancelled_at) ON CONFLICT(appointment_id,kind) DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='appointment_cancelled'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;
