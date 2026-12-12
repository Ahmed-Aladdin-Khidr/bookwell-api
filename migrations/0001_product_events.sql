-- Only categorical usage data belongs here; no user/clinic IDs or input values.
CREATE TABLE IF NOT EXISTS product_events (
 id TEXT PRIMARY KEY,
 session_hash TEXT NOT NULL,
 event TEXT NOT NULL,
 screen TEXT NOT NULL,
 outcome TEXT NOT NULL,
 duration INTEGER NOT NULL CHECK(duration BETWEEN 0 AND 300000),
 platform TEXT NOT NULL CHECK(platform IN ('web','android','ios')),
 device TEXT NOT NULL CHECK(device IN ('mobile','tablet','desktop')),
 language TEXT NOT NULL CHECK(language IN ('en','ar')),
 mode TEXT NOT NULL CHECK(mode IN ('browser','pwa','native')),
 action TEXT,
 step INTEGER CHECK(step BETWEEN 1 AND 12),
 received_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS product_events_retention ON product_events(received_at);
CREATE INDEX IF NOT EXISTS product_events_engagement ON product_events(platform,screen,event,received_at);
