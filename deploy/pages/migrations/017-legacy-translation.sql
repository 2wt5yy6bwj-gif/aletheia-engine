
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
-- Shared immutable spend ledger; an additional lifetime cap for this queue.
CREATE TRIGGER IF NOT EXISTS legacy_translation_budget BEFORE INSERT ON ai_v2_spend
WHEN NEW.request LIKE 'legacy:%' AND (
 COALESCE((SELECT enabled FROM legacy_translation_settings WHERE id=1),0)<>1
 OR NEW.reserved + COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM ai_v2_spend WHERE request LIKE 'legacy:%'),0)
 > COALESCE((SELECT budget_micro FROM legacy_translation_settings WHERE id=1),0))
BEGIN SELECT RAISE(ABORT,'legacy_translation_budget'); END;
