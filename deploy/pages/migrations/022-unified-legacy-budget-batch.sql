-- All paid calls remain subject to ai_v2_budget_cap, including outstanding reservations.
-- Retain budget_micro only for backward-compatible schema reads; it is no longer a cap.
DROP TRIGGER IF EXISTS legacy_translation_budget;
CREATE TRIGGER legacy_translation_budget BEFORE INSERT ON ai_v2_spend
WHEN NEW.request LIKE 'legacy:%' AND COALESCE((SELECT enabled FROM legacy_translation_settings WHERE id=1),0)<>1
BEGIN SELECT RAISE(ABORT,'legacy_translation_budget'); END;
CREATE TABLE IF NOT EXISTS legacy_batch_slots (
 slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 1 AND 4),
 token TEXT, expires INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO legacy_batch_slots(slot) VALUES(1),(2),(3),(4);
