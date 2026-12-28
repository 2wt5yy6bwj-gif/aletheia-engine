-- TASK_DB stores article identifiers only. The content DB owns article bodies and AI spend.
CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY);

-- Independent, opt-in history translation queue; no legacy article mutations.
CREATE TABLE IF NOT EXISTS legacy_translation_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 budget_micro INTEGER NOT NULL DEFAULT 0 CHECK(budget_micro BETWEEN 0 AND 20000000)
);
INSERT OR IGNORE INTO legacy_translation_settings(id) VALUES(1);
CREATE TABLE IF NOT EXISTS legacy_translation_jobs (
 article TEXT PRIMARY KEY REFERENCES articles(id),
 source_revision INTEGER NOT NULL,
 source_hash TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','held','published')),
 cursor INTEGER NOT NULL DEFAULT 0 CHECK(cursor>=0),
 total INTEGER NOT NULL CHECK(total>0),
 progress TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progress)),
 pending TEXT CHECK(pending IS NULL OR json_valid(pending)),
 attempts INTEGER NOT NULL DEFAULT 0,
 quality_retries INTEGER NOT NULL DEFAULT 0 CHECK(quality_retries BETWEEN 0 AND 1),
 next_attempt INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT,
 lease_until INTEGER NOT NULL DEFAULT 0,
 changed INTEGER NOT NULL,
 reason TEXT NOT NULL DEFAULT '',
 sampled INTEGER NOT NULL DEFAULT 0 CHECK(sampled IN (0,1))
);
CREATE INDEX IF NOT EXISTS legacy_translation_queue ON legacy_translation_jobs(state,next_attempt,changed);
CREATE TABLE IF NOT EXISTS legacy_batch_slots (
 slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 1 AND 4),
 token TEXT, expires INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO legacy_batch_slots(slot) VALUES(1),(2),(3),(4);
