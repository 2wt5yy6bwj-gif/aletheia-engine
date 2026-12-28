-- DOI discovery history, separate from first-touch publishing attribution.
CREATE TABLE IF NOT EXISTS ai_v2_discovery_touches (
 track TEXT NOT NULL CHECK(track IN ('fixed','active')), doi TEXT NOT NULL,
 first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, hits INTEGER NOT NULL CHECK(hits>0),
 PRIMARY KEY(track,doi)
);
CREATE INDEX IF NOT EXISTS ai_v2_discovery_touches_doi ON ai_v2_discovery_touches(doi);
