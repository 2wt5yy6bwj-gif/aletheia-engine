-- Version-specific authorization; migration grants no new rights.
CREATE TABLE IF NOT EXISTS library_classic_editions (
 id TEXT PRIMARY KEY,provider TEXT NOT NULL,version_hash TEXT NOT NULL,
 evidence TEXT NOT NULL, approved_at INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','paused')),
 next_part INTEGER NOT NULL DEFAULT 1 CHECK(next_part BETWEEN 1 AND 13)
);
