CREATE TABLE IF NOT EXISTS member_profiles (
  member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
  joined INTEGER,
  bio TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT 'linen' CHECK (avatar IN ('linen','clay','olive','ink'))
);

CREATE TRIGGER IF NOT EXISTS member_profile_on_registration
AFTER INSERT ON club_members
BEGIN
  INSERT INTO member_profiles(member,joined) VALUES (NEW.id,unixepoch());
END;

CREATE TABLE IF NOT EXISTS member_bookmarks (
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  article TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  saved INTEGER NOT NULL,
  PRIMARY KEY(member,article)
);

CREATE INDEX IF NOT EXISTS member_bookmark_order ON member_bookmarks(member,saved DESC,article);

CREATE TABLE IF NOT EXISTS member_xp (
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('read','comment','publish')),
  target TEXT NOT NULL,
  earned INTEGER NOT NULL,
  PRIMARY KEY(member,action,target)
);

CREATE UNIQUE INDEX IF NOT EXISTS member_xp_one_publication ON member_xp(target) WHERE action='publish';

CREATE INDEX IF NOT EXISTS member_xp_daily ON member_xp(member,action,earned);

CREATE TABLE IF NOT EXISTS member_read_timer (
  member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
  article TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  started INTEGER NOT NULL
);
