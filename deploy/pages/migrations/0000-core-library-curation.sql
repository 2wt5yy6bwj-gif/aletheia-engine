-- ALETHEIA V4.1 schema baseline (idempotent, additive).
-- Applies to both initialized V4 D1 databases and a completely empty D1.
-- Seed content remains owned by the existing Worker initialization routine.
CREATE TABLE IF NOT EXISTS app_meta (id INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, draft TEXT NOT NULL, published TEXT, revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS club_members (id INTEGER PRIMARY KEY, handle TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS club_topics (id INTEGER PRIMARY KEY, author INTEGER NOT NULL REFERENCES club_members(id), title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT 'idea');
CREATE TABLE IF NOT EXISTS club_replies (id INTEGER PRIMARY KEY, topic INTEGER NOT NULL REFERENCES club_topics(id), author INTEGER NOT NULL REFERENCES club_members(id), body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS club_settings (id INTEGER PRIMARY KEY CHECK(id=1), featured_topic INTEGER NOT NULL REFERENCES club_topics(id));
CREATE TABLE IF NOT EXISTS club_desire_access (member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE, approved_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS desire_chapters (slug TEXT PRIMARY KEY, draft TEXT NOT NULL, published TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, kind TEXT NOT NULL, member INTEGER REFERENCES club_members(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS rate_limits (kind TEXT NOT NULL, client TEXT NOT NULL, minute INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(kind, client));
CREATE INDEX IF NOT EXISTS club_reply_order ON club_replies (topic, hidden, id);
CREATE INDEX IF NOT EXISTS session_expiry ON sessions (expires);

CREATE TABLE IF NOT EXISTS library_sources (
  id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, evidence TEXT NOT NULL, rights TEXT NOT NULL,
  label TEXT NOT NULL, author TEXT NOT NULL, edition TEXT NOT NULL, topic TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active', checked INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES library_sources(id), fingerprint TEXT NOT NULL,
  draft TEXT NOT NULL, live TEXT, stage TEXT NOT NULL DEFAULT 'pending',
  revision INTEGER NOT NULL DEFAULT 1, action TEXT NOT NULL DEFAULT 'collect', changed INTEGER NOT NULL,
  UNIQUE(source, fingerprint)
);
CREATE TABLE IF NOT EXISTS library_history (
  item TEXT NOT NULL, revision INTEGER NOT NULL, draft TEXT NOT NULL, live TEXT,
  stage TEXT NOT NULL, action TEXT NOT NULL, changed INTEGER NOT NULL, PRIMARY KEY(item,revision)
);
CREATE TRIGGER IF NOT EXISTS library_history_insert AFTER INSERT ON library_items BEGIN
  INSERT INTO library_history VALUES (new.id,new.revision,new.draft,new.live,new.stage,new.action,new.changed);
END;
CREATE TRIGGER IF NOT EXISTS library_history_update AFTER UPDATE ON library_items BEGIN
  INSERT INTO library_history VALUES (new.id,new.revision,new.draft,new.live,new.stage,new.action,new.changed);
END;
CREATE TRIGGER IF NOT EXISTS library_replace_live BEFORE UPDATE OF live ON library_items
WHEN new.live IS NOT NULL AND new.action IN ('publish','restore') BEGIN
  UPDATE library_items SET live=NULL,stage='withdrawn',revision=revision+1,
    action='supersede',changed=new.changed
  WHERE source=new.source AND id<>new.id AND live IS NOT NULL;
END;
CREATE INDEX IF NOT EXISTS library_items_live ON library_items(changed DESC) WHERE live IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS library_one_live ON library_items(source) WHERE live IS NOT NULL;
CREATE INDEX IF NOT EXISTS library_sources_due ON library_sources(state,checked);
CREATE TABLE IF NOT EXISTS library_home_features (
  item TEXT PRIMARY KEY REFERENCES library_items(id), selected INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS library_home_unfeature AFTER UPDATE OF live ON library_items
WHEN new.live IS NULL BEGIN
  DELETE FROM library_home_features WHERE item=new.id;
END;

CREATE TABLE IF NOT EXISTS curation_settings (id INTEGER PRIMARY KEY CHECK(id=1), enabled INTEGER NOT NULL);
INSERT OR IGNORE INTO curation_settings VALUES (1,0);
CREATE TABLE IF NOT EXISTS curation_seen (
  pmcid TEXT PRIMARY KEY, doi TEXT UNIQUE, fingerprint TEXT UNIQUE, status TEXT NOT NULL, slot INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS curation_runs (
  slot INTEGER PRIMARY KEY, calls INTEGER NOT NULL DEFAULT 0, report TEXT NOT NULL
);
