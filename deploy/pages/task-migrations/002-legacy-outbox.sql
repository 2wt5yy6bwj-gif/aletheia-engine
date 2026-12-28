-- TASK_DB only. Existing legacy_translation_jobs and article ID references
-- were copied from production; this migration never enables routing.
CREATE TABLE IF NOT EXISTS legacy_publish_outbox (
 id TEXT PRIMARY KEY,
 article TEXT NOT NULL REFERENCES legacy_translation_jobs(article),
 source_revision INTEGER NOT NULL,
 source_hash TEXT NOT NULL,
 progress_hash TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','acknowledged','held')),
 created INTEGER NOT NULL,
 finished INTEGER NOT NULL DEFAULT 0,
 reason TEXT NOT NULL DEFAULT '',
 UNIQUE(article,source_revision)
);
CREATE INDEX IF NOT EXISTS legacy_publish_outbox_pending ON legacy_publish_outbox(state,created,id);
CREATE TRIGGER IF NOT EXISTS legacy_publish_outbox_immutable BEFORE UPDATE ON legacy_publish_outbox
WHEN NEW.id<>OLD.id OR NEW.article<>OLD.article OR NEW.source_revision<>OLD.source_revision OR NEW.source_hash<>OLD.source_hash OR NEW.progress_hash<>OLD.progress_hash OR NEW.content_hash<>OLD.content_hash OR NEW.created<>OLD.created OR OLD.state<>'pending' OR NEW.state NOT IN ('acknowledged','held')
BEGIN SELECT RAISE(ABORT,'legacy_outbox_immutable'); END;
CREATE TRIGGER IF NOT EXISTS legacy_publish_outbox_no_delete BEFORE DELETE ON legacy_publish_outbox BEGIN SELECT RAISE(ABORT,'legacy_outbox_immutable'); END;
