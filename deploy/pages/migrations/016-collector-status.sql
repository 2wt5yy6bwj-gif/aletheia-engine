CREATE TABLE IF NOT EXISTS ai_ops_collector_status (
 id INTEGER PRIMARY KEY CHECK(id=1),
 observed INTEGER NOT NULL,
 config TEXT NOT NULL CHECK(json_valid(config))
);
