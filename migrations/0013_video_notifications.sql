-- Explicit video readiness updates; never backfill historical calls.
-- Rebuild both related tables together, preserving IDs, acknowledgements and sequences.
DROP TRIGGER notification_events_immutable;
DROP TRIGGER notification_read_immutable;
DROP TRIGGER notify_appointment_booked;
DROP TRIGGER notify_arrival_requested;
DROP TRIGGER notify_patient_checked_in;
DROP TRIGGER notify_consultation_started;
DROP TRIGGER notify_consultation_completed;
DROP TRIGGER notify_appointment_cancelled;

CREATE TABLE notification_events_next (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 appointment_id TEXT NOT NULL REFERENCES appointments(id),
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 kind TEXT NOT NULL CHECK(kind IN ('appointment_booked','arrival_requested','patient_checked_in','consultation_started','consultation_completed','appointment_cancelled','video_requested','video_admitted')),
 occurred_at INTEGER NOT NULL CHECK(occurred_at BETWEEN 1 AND 9007199254740991),
 video_session_id TEXT REFERENCES video_sessions(id),
 CHECK((video_session_id IS NOT NULL)=(kind IN ('video_requested','video_admitted')))
);
CREATE TABLE notification_recipients_next (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 event_id INTEGER NOT NULL REFERENCES notification_events_next(id),
 account_id INTEGER NOT NULL REFERENCES accounts(id),
 read_at INTEGER CHECK(read_at IS NULL OR read_at BETWEEN 1 AND 9007199254740991),
 UNIQUE(event_id,account_id)
);

INSERT INTO notification_events_next(id,appointment_id,clinic_id,kind,occurred_at)
 SELECT id,appointment_id,clinic_id,kind,occurred_at FROM notification_events;
INSERT INTO notification_recipients_next(id,event_id,account_id,read_at)
 SELECT id,event_id,account_id,read_at FROM notification_recipients;
-- Preserve high-water marks even when the highest historical rows were deleted.
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='notification_events'),0)) WHERE name='notification_events_next';
INSERT INTO sqlite_sequence(name,seq) SELECT 'notification_events_next',seq FROM sqlite_sequence WHERE name='notification_events' AND NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='notification_events_next');
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM sqlite_sequence WHERE name='notification_recipients'),0)) WHERE name='notification_recipients_next';
INSERT INTO sqlite_sequence(name,seq) SELECT 'notification_recipients_next',seq FROM sqlite_sequence WHERE name='notification_recipients' AND NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='notification_recipients_next');
DROP TABLE notification_recipients;
DROP TABLE notification_events;
ALTER TABLE notification_events_next RENAME TO notification_events;
ALTER TABLE notification_recipients_next RENAME TO notification_recipients;
CREATE UNIQUE INDEX notification_appointment_kind ON notification_events(appointment_id,kind) WHERE video_session_id IS NULL;
CREATE UNIQUE INDEX notification_video_session_kind ON notification_events(video_session_id,kind) WHERE video_session_id IS NOT NULL;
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
 VALUES(NEW.id,NEW.clinic_id,'appointment_booked',NEW.created_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='appointment_booked'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_arrival_requested AFTER UPDATE OF arrival_requested_at ON appointments WHEN OLD.arrival_requested_at IS NULL AND NEW.arrival_requested_at IS NOT NULL
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'arrival_requested',NEW.arrival_requested_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='arrival_requested'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_patient_checked_in AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='checked_in'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'patient_checked_in',NEW.checked_in_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='patient_checked_in'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_consultation_started AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='in_consultation' AND NEW.kind='clinic'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'consultation_started',NEW.consultation_started_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='consultation_started'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_consultation_completed AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='completed'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'consultation_completed',NEW.consultation_completed_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='consultation_completed'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notify_appointment_cancelled AFTER UPDATE OF status ON appointments WHEN OLD.status IS NOT NEW.status AND NEW.status='cancelled'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at)
 VALUES(NEW.id,NEW.clinic_id,'appointment_cancelled',NEW.cancelled_at) ON CONFLICT(appointment_id,kind) WHERE video_session_id IS NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,r.account_id FROM notification_events e JOIN(SELECT NEW.patient_id AS account_id UNION SELECT m.account_id FROM clinic_memberships m WHERE m.clinic_id=NEW.clinic_id AND(m.is_owner=1 OR m.role='receptionist' OR(m.role IN ('practitioner','dentist')AND m.account_id=(SELECT practitioner_id FROM appointment_slots WHERE id=NEW.slot_id)))) r
 WHERE e.appointment_id=NEW.id AND e.kind='appointment_cancelled'
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=NEW.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;

CREATE TRIGGER notification_video_event_guard BEFORE INSERT ON notification_events
WHEN NEW.video_session_id IS NOT NULL AND NOT EXISTS(
 SELECT 1 FROM video_sessions v JOIN appointments a ON a.id=v.appointment_id
 WHERE v.id=NEW.video_session_id AND a.id=NEW.appointment_id AND a.clinic_id=NEW.clinic_id
 AND((NEW.kind='video_requested' AND v.state='waiting' AND NEW.occurred_at=v.requested_at)
 OR(NEW.kind='video_admitted' AND v.state='admitted' AND NEW.occurred_at=v.admitted_at)))
BEGIN SELECT RAISE(ABORT,'video_notification_conflict'); END;
CREATE TRIGGER notify_video_requested AFTER INSERT ON video_sessions
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at,video_session_id)
 SELECT a.id,a.clinic_id,'video_requested',NEW.requested_at,NEW.id FROM appointments a WHERE a.id=NEW.appointment_id
 ON CONFLICT(video_session_id,kind) WHERE video_session_id IS NOT NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,NEW.clinician_id FROM notification_events e JOIN appointments a ON a.id=e.appointment_id
 WHERE e.video_session_id=NEW.id AND e.kind='video_requested'
 AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=a.clinic_id AND m.account_id=NEW.clinician_id AND m.role IN ('practitioner','dentist'))
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=a.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;
CREATE TRIGGER notify_video_admitted AFTER UPDATE OF state ON video_sessions WHEN OLD.state='waiting' AND NEW.state='admitted'
BEGIN
 INSERT INTO notification_events(appointment_id,clinic_id,kind,occurred_at,video_session_id)
 SELECT a.id,a.clinic_id,'video_admitted',NEW.admitted_at,NEW.id FROM appointments a WHERE a.id=NEW.appointment_id
 ON CONFLICT(video_session_id,kind) WHERE video_session_id IS NOT NULL DO NOTHING;
 INSERT INTO notification_recipients(event_id,account_id)
 SELECT e.id,NEW.patient_id FROM notification_events e JOIN appointments a ON a.id=e.appointment_id
 WHERE e.video_session_id=NEW.id AND e.kind='video_admitted'
 AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=a.patient_identity_hash)
 ON CONFLICT(event_id,account_id) DO NOTHING;
END;
