-- New workspaces are private until an owner explicitly publishes a directory entry.
CREATE TABLE IF NOT EXISTS clinics (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 creator_id INTEGER NOT NULL REFERENCES accounts(id),
 request_id TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 100),
 slug TEXT NOT NULL UNIQUE,
 timezone TEXT NOT NULL,
 directory_visible INTEGER NOT NULL DEFAULT 0 CHECK(directory_visible IN (0,1)),
 UNIQUE(creator_id, request_id)
);
CREATE TABLE IF NOT EXISTS clinic_memberships (
 clinic_id INTEGER NOT NULL REFERENCES clinics(id),
 account_id INTEGER NOT NULL REFERENCES accounts(id),
 role TEXT NOT NULL CHECK(role IN ('practitioner','dentist','receptionist','patient')),
 is_owner INTEGER NOT NULL DEFAULT 0 CHECK(is_owner IN (0,1)),
 PRIMARY KEY(clinic_id, account_id)
);
CREATE INDEX IF NOT EXISTS clinic_memberships_account ON clinic_memberships(account_id, clinic_id);
