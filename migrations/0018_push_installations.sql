-- Delivery capabilities are encrypted; API projections never contain endpoints/tokens.
CREATE TABLE push_installations (
 installation_id TEXT PRIMARY KEY,
 account_id INTEGER NOT NULL REFERENCES accounts(id),
 identity_hash TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
 enabled INTEGER NOT NULL CHECK(enabled IN(0,1)),
 transport TEXT CHECK(transport IN('webpush','fcm')),
 language TEXT NOT NULL CHECK(language IN('en','ar')),
 endpoint_hash TEXT UNIQUE,
 sealed_credentials TEXT,
 last_request_id TEXT NOT NULL,
 last_command_hash TEXT NOT NULL,
 updated_at INTEGER NOT NULL,
 CHECK((enabled=1 AND transport IS NOT NULL AND endpoint_hash IS NOT NULL AND sealed_credentials IS NOT NULL) OR(enabled=0 AND endpoint_hash IS NULL AND sealed_credentials IS NULL))
);
CREATE INDEX push_by_account ON push_installations(account_id,enabled);
CREATE TRIGGER push_revoke_identity AFTER INSERT ON deleted_identities
BEGIN
 UPDATE push_installations SET enabled=0,endpoint_hash=NULL,sealed_credentials=NULL,version=MIN(version+1,9007199254740991) WHERE identity_hash=NEW.identity_hash AND enabled=1;
END;

-- Durable outbox contains references only. New opt-ins do not replay historical inbox rows.
CREATE TABLE push_outbox (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 installation_id TEXT NOT NULL REFERENCES push_installations(installation_id),
 installation_version INTEGER NOT NULL,
 notification_id INTEGER REFERENCES notification_recipients(id),
 request_id TEXT,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','leased','accepted','discarded')),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
 next_attempt_at INTEGER NOT NULL,
 lease_id TEXT,
 leased_at INTEGER,
 created_at INTEGER NOT NULL,
 UNIQUE(installation_id,installation_version,notification_id),
 UNIQUE(installation_id,request_id),
 CHECK((notification_id IS NULL AND request_id IS NOT NULL) OR(notification_id IS NOT NULL AND request_id IS NULL))
);
CREATE INDEX push_due ON push_outbox(state,next_attempt_at);
CREATE TRIGGER push_enqueue_notification AFTER INSERT ON notification_recipients
BEGIN
 INSERT INTO push_outbox(installation_id,installation_version,notification_id,next_attempt_at,created_at)
 SELECT p.installation_id,p.version,NEW.id,e.occurred_at,e.occurred_at
 FROM push_installations p JOIN notification_events e ON e.id=NEW.event_id
 WHERE p.account_id=NEW.account_id AND p.enabled=1
 AND NOT EXISTS(SELECT 1 FROM deleted_identities WHERE identity_hash=p.identity_hash);
END;
CREATE TRIGGER push_discard_disabled AFTER UPDATE OF version,enabled ON push_installations
BEGIN
 UPDATE push_outbox SET state='discarded',lease_id=NULL,leased_at=NULL
 WHERE installation_id=NEW.installation_id AND state IN('pending','leased')
 AND(NEW.enabled=0 OR installation_version<>NEW.version);
END;
