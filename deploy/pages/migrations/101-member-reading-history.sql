CREATE TABLE IF NOT EXISTS member_reading_history (
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  article TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0 CHECK(position BETWEEN 0 AND 1000),
  opened INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  generation TEXT NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(member,article)
);

CREATE INDEX IF NOT EXISTS member_reading_history_order ON member_reading_history(member,updated DESC,article);
