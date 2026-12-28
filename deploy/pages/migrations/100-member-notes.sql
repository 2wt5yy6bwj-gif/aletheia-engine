CREATE TABLE IF NOT EXISTS member_notes (
  id TEXT PRIMARY KEY,
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK(length(body) <= 12000),
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1)
);

CREATE INDEX IF NOT EXISTS member_notes_order ON member_notes(member,updated DESC,id DESC);
