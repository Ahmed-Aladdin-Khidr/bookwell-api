-- Separate platform moderation preserves the owner's publication preference and existing care.
ALTER TABLE clinics ADD COLUMN platform_paused INTEGER NOT NULL DEFAULT 0 CHECK(platform_paused IN (0,1));
ALTER TABLE clinics ADD COLUMN moderation_version INTEGER NOT NULL DEFAULT 0 CHECK(moderation_version>=0);
CREATE TABLE platform_moderation_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 actor_key TEXT NOT NULL CHECK(length(actor_key)=64),
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 16 AND 64),
 status TEXT NOT NULL CHECK(status IN ('active','paused')),
 reason TEXT NOT NULL CHECK(reason IN ('quality_review','owner_request','security_review','resolved')),
 expected_version INTEGER NOT NULL CHECK(expected_version>=0),
 version INTEGER NOT NULL CHECK(version=expected_version+1),
 result_json TEXT NOT NULL CHECK(json_valid(result_json)),
 occurred_at INTEGER NOT NULL CHECK(occurred_at>0),
 UNIQUE(actor_key,request_id),
 UNIQUE(clinic_id,version)
);
CREATE TRIGGER platform_audit_immutable_update BEFORE UPDATE ON platform_moderation_audit
 BEGIN SELECT RAISE(ABORT,'immutable_platform_audit'); END;
CREATE TRIGGER platform_audit_immutable_delete BEFORE DELETE ON platform_moderation_audit
 BEGIN SELECT RAISE(ABORT,'immutable_platform_audit'); END;
CREATE TRIGGER platform_moderation_monotonic BEFORE UPDATE OF moderation_version ON clinics
 WHEN NEW.moderation_version<>OLD.moderation_version+1
 BEGIN SELECT RAISE(ABORT,'invalid_moderation_version'); END;
CREATE INDEX clinics_platform_page ON clinics(platform_paused,id);

-- One INSERT transaction commits both audit and state, or neither.
CREATE TRIGGER platform_audit_apply AFTER INSERT ON platform_moderation_audit
BEGIN
 UPDATE clinics SET platform_paused=CASE NEW.status WHEN 'paused' THEN 1 ELSE 0 END,
  moderation_version=NEW.version WHERE id=NEW.clinic_id AND moderation_version=NEW.expected_version;
 SELECT CASE WHEN (SELECT moderation_version FROM clinics WHERE id=NEW.clinic_id)<>NEW.version
  THEN RAISE(ABORT,'stale_moderation_version') END;
END;
