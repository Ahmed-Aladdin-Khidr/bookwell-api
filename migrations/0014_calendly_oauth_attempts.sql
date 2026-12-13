-- Private OAuth attempts only; no provider connection or patient data is created.
CREATE TABLE calendly_oauth_attempts (
 state_hash TEXT PRIMARY KEY CHECK(length(state_hash)=43),
 clinic_id INTEGER NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
 practitioner_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 identity_hash TEXT NOT NULL CHECK(length(identity_hash)=64),
 sealed_verifier TEXT NOT NULL CHECK(json_valid(sealed_verifier) AND length(sealed_verifier)<=24000),
 created_at INTEGER NOT NULL CHECK(created_at>0),
 expires_at INTEGER NOT NULL CHECK(expires_at>created_at AND expires_at<=created_at+600000),
 consumed_at INTEGER CHECK(consumed_at IS NULL OR consumed_at>=created_at)
);
CREATE INDEX calendly_oauth_attempts_owner ON calendly_oauth_attempts(practitioner_id,clinic_id,expires_at);
