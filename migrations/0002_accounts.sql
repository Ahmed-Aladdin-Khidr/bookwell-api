-- Accounts map only a verified Firebase UID; email never links two identities.
CREATE TABLE IF NOT EXISTS accounts (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 firebase_uid TEXT NOT NULL UNIQUE,
 email TEXT NOT NULL,
 name TEXT NOT NULL DEFAULT '',
 phone TEXT NOT NULL DEFAULT '',
 language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en','ar'))
);
-- A minimal revocation marker prevents an old token recreating a deleted identity.
CREATE TABLE IF NOT EXISTS deleted_identities (identity_hash TEXT PRIMARY KEY);
