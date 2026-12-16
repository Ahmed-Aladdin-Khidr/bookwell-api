CREATE TABLE ai_provider_reservations (
 task_id TEXT PRIMARY KEY, logical_task TEXT NOT NULL, route TEXT NOT NULL, provider TEXT NOT NULL,
 budget_day TEXT NOT NULL, provider_day TEXT NOT NULL, created_at INTEGER NOT NULL,
 lease TEXT NOT NULL UNIQUE, state TEXT NOT NULL CHECK(state IN ('reserved','finished','failed','uncertain')),
 reserved_tokens INTEGER NOT NULL DEFAULT 9600
);
CREATE INDEX ai_provider_reservations_day ON ai_provider_reservations(budget_day,created_at);
CREATE INDEX ai_provider_reservations_provider ON ai_provider_reservations(provider,provider_day,created_at);
