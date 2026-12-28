-- V4.2: metadata-only literature discovery. Never implicitly publishes content.
CREATE TABLE IF NOT EXISTS curation_discoveries (
  doi TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK(provider IN ('crossref','openalex')),
  title TEXT NOT NULL, author TEXT NOT NULL, year INTEGER NOT NULL,
  topic TEXT NOT NULL, url TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'candidate' CHECK(stage IN ('candidate','dismissed')),
  rights TEXT NOT NULL DEFAULT 'unverified' CHECK(rights='unverified'),
  detected INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS curation_discoveries_pending
  ON curation_discoveries(stage,detected DESC,doi);
CREATE TABLE IF NOT EXISTS curation_discovery_runs (
  day INTEGER PRIMARY KEY, started INTEGER NOT NULL,
  status TEXT NOT NULL, report TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
);

-- Bounded retry / quarantine ledger for transient per-document failures.
CREATE TABLE IF NOT EXISTS curation_failures (
  pmcid TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS curation_failures_recent ON curation_failures(updated DESC,pmcid);
