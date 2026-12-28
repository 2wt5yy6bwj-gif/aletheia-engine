-- Operational telemetry; no secrets or source bodies.
CREATE TABLE IF NOT EXISTS ai_ops_providers (
 id TEXT PRIMARY KEY CHECK(id IN ('gemini-lite','gemini-red','groq-blue','cf-blue','cf-guard','deepseek')),
 paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)),
 last_ok INTEGER NOT NULL DEFAULT 0,last_failure INTEGER NOT NULL DEFAULT 0,
 failures INTEGER NOT NULL DEFAULT 0,open_until INTEGER NOT NULL DEFAULT 0,
 last_code TEXT NOT NULL DEFAULT '',calls_ok INTEGER NOT NULL DEFAULT 0,calls_failed INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_ops_providers(id) VALUES ('gemini-lite'),('gemini-red'),('groq-blue'),('cf-blue'),('cf-guard'),('deepseek');
CREATE TABLE IF NOT EXISTS ai_ops_scheduler (
 id INTEGER PRIMARY KEY CHECK(id=1),started INTEGER NOT NULL DEFAULT 0,finished INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','running','ok','failed')),
 last_code TEXT NOT NULL DEFAULT '',runs INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_ops_scheduler(id) VALUES(1);
CREATE TABLE IF NOT EXISTS ai_ops_actions (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL,target TEXT NOT NULL,changed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_ops_actions_changed ON ai_ops_actions(changed);
