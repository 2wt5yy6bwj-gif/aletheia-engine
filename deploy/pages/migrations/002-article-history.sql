-- V4.1 Phase 3: additive editorial version history.
CREATE TABLE IF NOT EXISTS article_history (
  article TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  draft TEXT NOT NULL,
  published TEXT,
  action TEXT NOT NULL CHECK(action IN ('baseline','save','publish','withdraw')),
  changed INTEGER NOT NULL,
  PRIMARY KEY(article,revision)
);

CREATE INDEX IF NOT EXISTS article_history_recent ON article_history(article,revision DESC);

CREATE TRIGGER IF NOT EXISTS article_history_insert AFTER INSERT ON articles BEGIN
  INSERT INTO article_history(article,revision,draft,published,action,changed)
  VALUES (NEW.id,NEW.revision,NEW.draft,NEW.published,
    CASE WHEN NEW.published IS NOT NULL THEN 'publish' ELSE 'save' END,unixepoch());
END;

CREATE TRIGGER IF NOT EXISTS article_history_update AFTER UPDATE OF draft,published,revision ON articles BEGIN
  INSERT INTO article_history(article,revision,draft,published,action,changed)
  VALUES (NEW.id,NEW.revision,NEW.draft,NEW.published,
    CASE WHEN NEW.published IS NULL AND OLD.published IS NOT NULL THEN 'withdraw'
      WHEN NEW.published IS NOT NULL AND (OLD.published IS NULL OR NEW.published<>OLD.published) THEN 'publish'
      ELSE 'save' END,unixepoch());
END;

-- Existing articles get a recoverable baseline; replay never overwrites history.
INSERT OR IGNORE INTO article_history(article,revision,draft,published,action,changed)
SELECT id,revision,draft,published,'baseline',unixepoch() FROM articles;
