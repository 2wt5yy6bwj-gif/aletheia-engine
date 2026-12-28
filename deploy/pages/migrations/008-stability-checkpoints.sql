-- V4.2.5: additive, replay legacy cursors from the beginning without deleting them.
CREATE TABLE IF NOT EXISTS curation_checkpoints (
  group_index INTEGER PRIMARY KEY, cursor TEXT NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS publication_inspections (
  item TEXT PRIMARY KEY REFERENCES library_items(id),
  revision INTEGER NOT NULL, policy_version INTEGER NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('quarantined','retry')),
  checked INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS publication_inspections_checked ON publication_inspections(checked,item);
