-- V4.2.1 retains source texts within existing library_sources and library_items
-- pending drafts. Fingerprints, source original hash and revision history are
-- preserved in their existing schema. An explicit additive audit index makes
-- private owner imports efficiently inspectable without altering live articles.
CREATE INDEX IF NOT EXISTS library_sources_publicdomain_imports
  ON library_sources(result,checked DESC,id);
