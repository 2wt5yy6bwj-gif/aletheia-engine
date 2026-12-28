CREATE TABLE IF NOT EXISTS ai_v2_research_sources (
 host TEXT PRIMARY KEY,first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL,
 found INTEGER NOT NULL DEFAULT 0,reads INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_v2_research_outcomes (
 host TEXT NOT NULL,doi TEXT NOT NULL,outcome TEXT NOT NULL CHECK(outcome IN ('resolved','unresolved','registered','duplicate','preflight_rejected')),
 observed INTEGER NOT NULL,PRIMARY KEY(host,doi,outcome)
);
CREATE INDEX IF NOT EXISTS ai_v2_research_outcomes_host ON ai_v2_research_outcomes(host,observed);
