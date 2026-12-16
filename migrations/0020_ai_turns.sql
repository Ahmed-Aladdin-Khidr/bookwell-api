-- Private, short-lived orchestration state; no general conversation archive.
CREATE TABLE ai_turns (
 id TEXT PRIMARY KEY,
 account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 envelope_json TEXT NOT NULL,
 context_json TEXT NOT NULL,
 access_scope_json TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('awaiting_provider','running','completed','held','expired')),
 claim_token TEXT,
 result_json TEXT,
 hold_code TEXT,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 UNIQUE(account_id,request_id)
);
CREATE INDEX ai_turn_expiry ON ai_turns(expires_at);
