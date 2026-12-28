CREATE TABLE IF NOT EXISTS member_longtable_access (
  member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
  approved_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS member_suspensions (
  member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE,
  suspended_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS member_permission_audit (
  id INTEGER PRIMARY KEY,
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('adult','longtable','suspend','logout','decline-adult','decline-longtable')),
  granted INTEGER NOT NULL CHECK(granted IN (0,1)),
  created INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS member_permission_audit_member ON member_permission_audit(member,id DESC);

CREATE TABLE IF NOT EXISTS member_permission_migration (
  id INTEGER PRIMARY KEY CHECK(id=1)
);

INSERT OR IGNORE INTO member_longtable_access(member,approved_at)
SELECT member,approved_at FROM club_desire_access
WHERE NOT EXISTS(SELECT 1 FROM member_permission_migration WHERE id=1);

INSERT OR IGNORE INTO member_permission_migration VALUES (1);

CREATE TABLE IF NOT EXISTS member_access_requests (
  member INTEGER NOT NULL REFERENCES club_members(id) ON DELETE CASCADE,
  space TEXT NOT NULL CHECK(space IN ('adult','longtable')),
  status TEXT NOT NULL CHECK(status IN ('pending','approved','declined','revoked')),
  requested INTEGER NOT NULL,
  decided INTEGER,
  PRIMARY KEY(member,space)
);

CREATE INDEX IF NOT EXISTS member_access_request_queue ON member_access_requests(status,requested);
