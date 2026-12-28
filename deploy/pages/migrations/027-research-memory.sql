CREATE TABLE IF NOT EXISTS ai_v2_research_runs (
 token TEXT PRIMARY KEY,module TEXT NOT NULL,query TEXT NOT NULL,observed INTEGER NOT NULL,
 searches INTEGER NOT NULL,fetches INTEGER NOT NULL,hints INTEGER NOT NULL,registered INTEGER NOT NULL,failed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_v2_research_runs_module ON ai_v2_research_runs(module,observed DESC);
CREATE TABLE IF NOT EXISTS ai_v2_research_citations (
 module TEXT NOT NULL,parent TEXT NOT NULL,doi TEXT NOT NULL,observed INTEGER NOT NULL,
 PRIMARY KEY(module,parent,doi),CHECK(parent<>doi)
);
CREATE INDEX IF NOT EXISTS ai_v2_research_citations_module ON ai_v2_research_citations(module,observed DESC);
