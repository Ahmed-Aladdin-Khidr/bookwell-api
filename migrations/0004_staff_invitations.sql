-- Raw invitation tokens never enter durable storage.
CREATE TABLE IF NOT EXISTS staff_invitations (
 order_id INTEGER PRIMARY KEY AUTOINCREMENT,
 id TEXT NOT NULL UNIQUE,
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 creator_id INTEGER NOT NULL REFERENCES accounts(id),
 email TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('practitioner','receptionist')),
 request_id TEXT NOT NULL,
 token_hash TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','revoked')),
 accepted_account_id INTEGER REFERENCES accounts(id),
 expires_at INTEGER NOT NULL,
 UNIQUE(clinic_id,creator_id,request_id)
);
CREATE INDEX IF NOT EXISTS staff_invitations_clinic ON staff_invitations(clinic_id,id);
CREATE INDEX IF NOT EXISTS staff_invitations_recipient ON staff_invitations(clinic_id,accepted_account_id,status,order_id);
