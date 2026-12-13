-- Server-only connections and durable revocation. No patient data is mirrored.
ALTER TABLE calendly_oauth_attempts ADD COLUMN begin_request_id TEXT CHECK(begin_request_id IS NULL OR length(begin_request_id) BETWEEN 16 AND 64);
ALTER TABLE calendly_oauth_attempts ADD COLUMN base_version INTEGER NOT NULL DEFAULT 0 CHECK(base_version>=0);
CREATE UNIQUE INDEX calendly_begin_request ON calendly_oauth_attempts(practitioner_id,begin_request_id) WHERE begin_request_id IS NOT NULL;
CREATE TABLE calendly_connections (
 clinic_id INTEGER NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
 practitioner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 identity_hash TEXT NOT NULL CHECK(length(identity_hash)=64),
 version INTEGER NOT NULL CHECK(version>=1),
 status TEXT NOT NULL CHECK(status IN ('not_connected','connected','reconnect_required')),
 sealed_tokens TEXT CHECK(sealed_tokens IS NULL OR(json_valid(sealed_tokens) AND length(sealed_tokens)<=24000)),
 provider_name TEXT, provider_email TEXT, connected_at INTEGER, expires_at INTEGER,
 changed_at INTEGER NOT NULL CHECK(changed_at>0),
 last_request_id TEXT NOT NULL CHECK(length(last_request_id) BETWEEN 16 AND 64),
 PRIMARY KEY(clinic_id,practitioner_id)
);
CREATE TABLE calendly_connection_commands (
 practitioner_id INTEGER NOT NULL,
 request_id TEXT NOT NULL CHECK(length(request_id) BETWEEN 16 AND 64),
 clinic_id INTEGER NOT NULL,
 identity_hash TEXT NOT NULL CHECK(length(identity_hash)=64),
 kind TEXT NOT NULL CHECK(kind IN ('complete','disconnect')),
 phase TEXT NOT NULL CHECK(phase IN ('processing','completed','failed')),
 attempt_hash TEXT, browser_binding_hash TEXT,
 expected_version INTEGER NOT NULL CHECK(expected_version>=0),
 created_at INTEGER NOT NULL CHECK(created_at>0),
 lease_expires_at INTEGER NOT NULL CHECK(lease_expires_at>created_at),
 failure_code TEXT,
 PRIMARY KEY(practitioner_id,request_id)
);
-- Deliberately survives account/clinic deletion until provider credentials are revoked.
CREATE TABLE calendly_revocations (
 id TEXT PRIMARY KEY,
 source_key TEXT NOT NULL UNIQUE,
 clinic_id INTEGER NOT NULL, practitioner_id INTEGER NOT NULL,
 sealed_tokens TEXT NOT NULL CHECK(json_valid(sealed_tokens) AND length(sealed_tokens)<=24000),
 access_revoked INTEGER NOT NULL DEFAULT 0 CHECK(access_revoked IN (0,1)),
 refresh_revoked INTEGER NOT NULL DEFAULT 0 CHECK(refresh_revoked IN (0,1)),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
 retry_at INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL CHECK(created_at>0)
);
CREATE INDEX calendly_revocation_due ON calendly_revocations(retry_at,created_at);
CREATE TRIGGER calendly_begin_supersedes AFTER INSERT ON calendly_oauth_attempts
 WHEN NEW.begin_request_id IS NOT NULL
BEGIN
 UPDATE calendly_oauth_attempts SET consumed_at=NEW.created_at
 WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND state_hash<>NEW.state_hash AND consumed_at IS NULL;
 UPDATE calendly_connection_commands SET phase='failed',failure_code='calendly_attempt_superseded'
 WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND kind='complete' AND phase='processing';
END;
CREATE TRIGGER calendly_command_authorize BEFORE INSERT ON calendly_connection_commands
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM clinic_memberships m JOIN clinics c ON c.id=m.clinic_id WHERE m.clinic_id=NEW.clinic_id AND m.account_id=NEW.practitioner_id AND m.role IN ('practitioner','dentist') AND(NEW.kind='disconnect' OR c.platform_paused=0))
  OR EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=NEW.identity_hash)
  OR COALESCE((SELECT version FROM calendly_connections WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id),0)<>NEW.expected_version
  THEN RAISE(ABORT,'calendly_command_conflict') END;
END;
CREATE TRIGGER calendly_complete_claim AFTER INSERT ON calendly_connection_commands
 WHEN NEW.kind='complete'
BEGIN
 UPDATE calendly_oauth_attempts SET consumed_at=NEW.created_at
 WHERE state_hash=NEW.attempt_hash AND clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND identity_hash=NEW.identity_hash
 AND browser_binding_hash=NEW.browser_binding_hash AND base_version=NEW.expected_version AND sealed_code IS NOT NULL
 AND consumed_at IS NULL AND created_at<=NEW.created_at AND expires_at>NEW.created_at
 AND NOT EXISTS(SELECT 1 FROM calendly_oauth_attempts newer WHERE newer.clinic_id=NEW.clinic_id AND newer.practitioner_id=NEW.practitioner_id AND newer.begin_request_id IS NOT NULL AND newer.rowid>calendly_oauth_attempts.rowid);
 SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'calendly_attempt_conflict') END;
END;
CREATE TRIGGER calendly_disconnect_apply AFTER INSERT ON calendly_connection_commands
 WHEN NEW.kind='disconnect'
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'disconnect:'||NEW.clinic_id||':'||NEW.practitioner_id||':'||version,'disconnect:'||NEW.clinic_id||':'||NEW.practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,NEW.created_at
 FROM calendly_connections WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND sealed_tokens IS NOT NULL;
 INSERT INTO calendly_connections(clinic_id,practitioner_id,identity_hash,version,status,changed_at,last_request_id)
 VALUES(NEW.clinic_id,NEW.practitioner_id,NEW.identity_hash,NEW.expected_version+1,'not_connected',NEW.created_at,NEW.request_id)
 ON CONFLICT(clinic_id,practitioner_id) DO UPDATE SET version=excluded.version,status='not_connected',sealed_tokens=NULL,provider_name=NULL,provider_email=NULL,connected_at=NULL,expires_at=NULL,changed_at=excluded.changed_at,last_request_id=excluded.last_request_id;
 UPDATE calendly_oauth_attempts SET consumed_at=MAX(NEW.created_at,created_at) WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND consumed_at IS NULL;
 UPDATE calendly_connection_commands SET phase='failed',failure_code='calendly_attempt_superseded' WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.practitioner_id AND kind='complete' AND phase='processing';
 UPDATE calendly_connection_commands SET phase='completed' WHERE practitioner_id=NEW.practitioner_id AND request_id=NEW.request_id;
END;
-- Revocation survives cascades and happens without relying on a future HTTP request.
CREATE TRIGGER calendly_account_before_delete BEFORE DELETE ON accounts
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'cleanup:'||clinic_id||':'||practitioner_id||':'||version,'cleanup:'||clinic_id||':'||practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,MAX(changed_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 FROM calendly_connections WHERE practitioner_id=OLD.id AND sealed_tokens IS NOT NULL;
END;
CREATE TRIGGER calendly_clinic_before_delete BEFORE DELETE ON clinics
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'cleanup:'||clinic_id||':'||practitioner_id||':'||version,'cleanup:'||clinic_id||':'||practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,MAX(changed_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 FROM calendly_connections WHERE clinic_id=OLD.id AND sealed_tokens IS NOT NULL;
END;
CREATE TRIGGER calendly_role_before_delete BEFORE DELETE ON clinic_memberships
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'cleanup:'||clinic_id||':'||practitioner_id||':'||version,'cleanup:'||clinic_id||':'||practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,MAX(changed_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 FROM calendly_connections WHERE clinic_id=OLD.clinic_id AND practitioner_id=OLD.account_id AND sealed_tokens IS NOT NULL;
 UPDATE calendly_connections SET status='not_connected',version=version+1,sealed_tokens=NULL,provider_name=NULL,provider_email=NULL,connected_at=NULL,expires_at=NULL
 WHERE clinic_id=OLD.clinic_id AND practitioner_id=OLD.account_id;
END;
CREATE TRIGGER calendly_role_after_change AFTER UPDATE OF role ON clinic_memberships
 WHEN NEW.role NOT IN ('practitioner','dentist')
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'cleanup:'||clinic_id||':'||practitioner_id||':'||version,'cleanup:'||clinic_id||':'||practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,MAX(changed_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 FROM calendly_connections WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.account_id AND sealed_tokens IS NOT NULL;
 UPDATE calendly_connections SET status='not_connected',version=version+1,sealed_tokens=NULL,provider_name=NULL,provider_email=NULL,connected_at=NULL,expires_at=NULL
 WHERE clinic_id=NEW.clinic_id AND practitioner_id=NEW.account_id;
END;
CREATE TRIGGER calendly_identity_after_revoke AFTER INSERT ON deleted_identities
BEGIN
 INSERT OR IGNORE INTO calendly_revocations(id,source_key,clinic_id,practitioner_id,sealed_tokens,created_at)
 SELECT 'cleanup:'||clinic_id||':'||practitioner_id||':'||version,'cleanup:'||clinic_id||':'||practitioner_id||':'||version,clinic_id,practitioner_id,sealed_tokens,MAX(changed_at,CAST(strftime('%s','now') AS INTEGER)*1000)
 FROM calendly_connections WHERE identity_hash=NEW.identity_hash AND sealed_tokens IS NOT NULL;
 UPDATE calendly_connections SET status='not_connected',version=version+1,sealed_tokens=NULL,provider_name=NULL,provider_email=NULL,connected_at=NULL,expires_at=NULL
 WHERE identity_hash=NEW.identity_hash;
END;
