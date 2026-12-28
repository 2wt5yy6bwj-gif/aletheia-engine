-- Independent control-plane tables only. The shadow copy already contains them.
CREATE TABLE IF NOT EXISTS ai_v2_quota (
 provider TEXT NOT NULL, period TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0), PRIMARY KEY(provider,period)
);
CREATE TABLE IF NOT EXISTS ai_ops_scheduler (
 id INTEGER PRIMARY KEY CHECK(id=1),started INTEGER NOT NULL DEFAULT 0,finished INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','running','ok','failed')),
 last_code TEXT NOT NULL DEFAULT '',runs INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_ops_scheduler(id) VALUES(1);
