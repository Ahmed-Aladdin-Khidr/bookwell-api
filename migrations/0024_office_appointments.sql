-- Clinic-owned desk records have no Firebase identity or global account linkage.
CREATE TABLE office_appointments (
 id TEXT PRIMARY KEY,
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 slot_id TEXT NOT NULL REFERENCES appointment_slots(id),
 contact_name TEXT NOT NULL CHECK(length(trim(contact_name)) BETWEEN 1 AND 100),
 contact_phone TEXT NOT NULL CHECK(length(contact_phone) BETWEEN 8 AND 16 AND substr(contact_phone,1,1)='+'),
 source TEXT NOT NULL CHECK(source IN ('office','walk_in')),
 practitioner_snapshot TEXT NOT NULL CHECK(json_valid(practitioner_snapshot)),
 starts_at INTEGER NOT NULL,
 ends_at INTEGER NOT NULL CHECK(ends_at>starts_at),
 timezone TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('scheduled','checked_in','in_consultation','completed','cancelled','no_show')),
 booking_confirmed_at INTEGER,
 checked_in_at INTEGER,
 created_at INTEGER NOT NULL,
 created_by INTEGER NOT NULL REFERENCES accounts(id),
 request_id TEXT NOT NULL,
 intent_json TEXT NOT NULL CHECK(json_valid(intent_json)),
 replacement_source TEXT CHECK(replacement_source IS NULL OR replacement_source IN ('patient','office')),
 replacement_id TEXT,
 cancelled_at INTEGER,
 cancellation_reason TEXT CHECK(cancellation_reason IS NULL OR cancellation_reason IN ('clinic_rejected','slot_reassigned')),
 phone_follow_up_required INTEGER NOT NULL DEFAULT 0 CHECK(phone_follow_up_required IN (0,1)),
 consultation_started_at INTEGER,
 consultation_completed_at INTEGER,
 consulting_practitioner_id INTEGER REFERENCES accounts(id),
 UNIQUE(clinic_id,created_by,request_id),
 CHECK((replacement_source IS NULL)=(replacement_id IS NULL)),
 CHECK((status='cancelled')=(cancelled_at IS NOT NULL)),
 CHECK(checked_in_at IS NULL OR booking_confirmed_at IS NOT NULL)
);
CREATE UNIQUE INDEX office_active_slot ON office_appointments(slot_id) WHERE status IN ('scheduled','checked_in','in_consultation');
CREATE UNIQUE INDEX office_one_consultation ON office_appointments(consulting_practitioner_id) WHERE status='in_consultation';
CREATE INDEX office_clinic_time ON office_appointments(clinic_id,starts_at,id);
CREATE INDEX office_clinic_phone ON office_appointments(clinic_id,contact_phone,starts_at);

-- Validation, cancellation and the replacement insert share one transaction.
-- A subsequent constraint/trigger failure rolls the original cancellation back.
CREATE TRIGGER office_reservation_guard BEFORE INSERT ON office_appointments BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM appointment_slots s JOIN clinics c ON c.id=s.clinic_id
  WHERE s.id=NEW.slot_id AND s.clinic_id=NEW.clinic_id AND s.kind='clinic' AND c.platform_paused=0
   AND s.starts_at=NEW.starts_at AND s.ends_at=NEW.ends_at AND c.timezone=NEW.timezone
   AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=s.clinic_id AND m.account_id=s.practitioner_id AND m.role IN ('practitioner','dentist'))
   AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=s.practitioner_identity_hash))
 THEN RAISE(ABORT,'office_slot_unavailable') END;
 SELECT CASE WHEN NEW.replacement_source='patient' AND NOT EXISTS(SELECT 1 FROM appointments a
  WHERE a.id=NEW.replacement_id AND a.clinic_id=NEW.clinic_id AND a.slot_id=NEW.slot_id AND a.status='scheduled' AND a.checked_in_at IS NULL)
 THEN RAISE(ABORT,'office_replacement_conflict') END;
 SELECT CASE WHEN NEW.replacement_source='office' AND NOT EXISTS(SELECT 1 FROM office_appointments a
  WHERE a.id=NEW.replacement_id AND a.clinic_id=NEW.clinic_id AND a.slot_id=NEW.slot_id AND a.status='scheduled' AND a.checked_in_at IS NULL)
 THEN RAISE(ABORT,'office_replacement_conflict') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM appointments a WHERE a.slot_id=NEW.slot_id AND a.status IN ('scheduled','checked_in','in_consultation')
  AND NOT(NEW.replacement_source IS 'patient' AND a.id=NEW.replacement_id))
  OR EXISTS(SELECT 1 FROM office_appointments a WHERE a.slot_id=NEW.slot_id AND a.status IN ('scheduled','checked_in','in_consultation')
  AND NOT(NEW.replacement_source IS 'office' AND a.id=NEW.replacement_id))
 THEN RAISE(ABORT,'office_slot_conflict') END;
 SELECT CASE WHEN NEW.replacement_source IS NULL AND NOT EXISTS(SELECT 1 FROM appointment_slots WHERE id=NEW.slot_id AND status='open')
 THEN RAISE(ABORT,'office_slot_conflict') END;
 UPDATE appointments SET status='cancelled',cancelled_at=NEW.created_at,cancellation_reason='slot_reassigned',phone_follow_up_required=1
 WHERE NEW.replacement_source='patient' AND id=NEW.replacement_id AND clinic_id=NEW.clinic_id AND slot_id=NEW.slot_id AND status='scheduled' AND checked_in_at IS NULL;
 UPDATE office_appointments SET status='cancelled',cancelled_at=NEW.created_at,cancellation_reason='slot_reassigned',phone_follow_up_required=1
 WHERE NEW.replacement_source='office' AND id=NEW.replacement_id AND clinic_id=NEW.clinic_id AND slot_id=NEW.slot_id AND status='scheduled' AND checked_in_at IS NULL;
END;
CREATE TRIGGER office_claim_slot AFTER INSERT ON office_appointments BEGIN
 UPDATE appointment_slots SET status='booked' WHERE id=NEW.slot_id;
END;
CREATE TRIGGER office_cancel_slot AFTER UPDATE OF status ON office_appointments
WHEN NEW.status='cancelled' AND OLD.status IN ('scheduled','checked_in') BEGIN
 UPDATE appointment_slots SET status=CASE WHEN starts_at>NEW.cancelled_at
  AND EXISTS(SELECT 1 FROM clinic_memberships m WHERE m.clinic_id=appointment_slots.clinic_id AND m.account_id=appointment_slots.practitioner_id AND m.role IN ('practitioner','dentist'))
  AND NOT EXISTS(SELECT 1 FROM deleted_identities d WHERE d.identity_hash=appointment_slots.practitioner_identity_hash)
  THEN 'open' ELSE 'cancelled' END
 WHERE id=NEW.slot_id AND status='booked'
  AND NOT EXISTS(SELECT 1 FROM appointments a WHERE a.slot_id=NEW.slot_id AND a.status IN ('scheduled','checked_in','in_consultation'))
  AND NOT EXISTS(SELECT 1 FROM office_appointments a WHERE a.slot_id=NEW.slot_id AND a.status IN ('scheduled','checked_in','in_consultation'));
END;
-- Guard both directions of a simultaneous regular/office consultation start.
CREATE TRIGGER office_clinician_busy BEFORE UPDATE OF status ON office_appointments
WHEN NEW.status='in_consultation' AND OLD.status!='in_consultation' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM appointments WHERE consulting_practitioner_id=NEW.consulting_practitioner_id AND status='in_consultation')
 THEN RAISE(ABORT,'office_clinician_busy') END;
END;
CREATE TRIGGER patient_office_clinician_busy BEFORE UPDATE OF status ON appointments
WHEN NEW.status='in_consultation' AND OLD.status!='in_consultation' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM office_appointments WHERE consulting_practitioner_id=NEW.consulting_practitioner_id AND status='in_consultation')
 THEN RAISE(ABORT,'office_clinician_busy') END;
END;
