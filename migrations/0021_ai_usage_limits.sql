-- Account-bound, durable AI cost reservations. No IP/device fingerprint, prompt
-- or provider secret is stored here. A VPN, new session or app reinstall cannot
-- change the verified account's quota key.
CREATE TABLE ai_usage_reservations (
 account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL,
 reserved_tokens INTEGER NOT NULL CHECK(reserved_tokens > 0),
 budget_day TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 lease_until INTEGER NOT NULL,
 lease_token TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('reserved','finished','uncertain')),
 PRIMARY KEY(account_id,request_id)
);
CREATE INDEX ai_usage_account_time ON ai_usage_reservations(account_id,created_at);
CREATE INDEX ai_usage_account_day ON ai_usage_reservations(account_id,budget_day);
