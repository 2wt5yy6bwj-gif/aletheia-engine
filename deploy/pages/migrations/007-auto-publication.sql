-- V4.2.2 automatic publication is OFF until an owner enables this environment.
-- Only new verified ordinary works may be auto-published; historic drafts are untouched.
CREATE TABLE IF NOT EXISTS publication_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  sample_percent INTEGER NOT NULL DEFAULT 5 CHECK(sample_percent=5),
  adult_requires_review INTEGER NOT NULL DEFAULT 1 CHECK(adult_requires_review=1),
  updated INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO publication_policy(id,enabled,sample_percent,adult_requires_review,updated)
VALUES(1,0,5,1,0);
CREATE TABLE IF NOT EXISTS publication_auto_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  item TEXT NOT NULL UNIQUE REFERENCES library_items(id),
  source TEXT NOT NULL REFERENCES library_sources(id),
  fingerprint TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  sampled INTEGER NOT NULL DEFAULT 0 CHECK(sampled IN (0,1)),
  policy_version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS publication_auto_recent ON publication_auto_history(published_at DESC,seq DESC);
CREATE TABLE IF NOT EXISTS publication_reviews (
  item TEXT PRIMARY KEY REFERENCES library_items(id),
  reason TEXT NOT NULL CHECK(reason IN ('sample','quality','adult','rights','translation','uncertain')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','resolved')),
  issues TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS publication_reviews_open ON publication_reviews(status,created DESC,item);
