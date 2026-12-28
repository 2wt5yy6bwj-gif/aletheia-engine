-- Phase 4 quality and quarantine observability. Additive; never changes existing live rows.
CREATE TABLE IF NOT EXISTS curation_rejections (
  pmcid TEXT PRIMARY KEY,
  doi TEXT,
  title TEXT NOT NULL,
  stage TEXT NOT NULL,
  reason TEXT NOT NULL,
  checked INTEGER NOT NULL,
  CHECK(length(title) <= 200),
  CHECK(length(reason) <= 260)
);
CREATE INDEX IF NOT EXISTS curation_rejections_recent ON curation_rejections(checked DESC,pmcid);
CREATE INDEX IF NOT EXISTS library_items_stage_recent ON library_items(stage,changed DESC);
