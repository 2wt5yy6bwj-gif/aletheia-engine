-- Additive only. No updates/deletes against existing publication tables.
CREATE TABLE IF NOT EXISTS ai_v2_anchors (
  id TEXT PRIMARY KEY, passage TEXT NOT NULL, model TEXT, vector TEXT,
  CHECK(vector IS NULL OR json_valid(vector))
);
INSERT OR IGNORE INTO ai_v2_anchors(id,passage) VALUES
('self','How does a person become a self through memory, bodily experience, language and social recognition? Personal identity is neither a fixed essence nor merely a collection of preferences. Examine the limits of autonomy, self-deception, selfhood and the relation between lived experience and the story we tell about ourselves.'),
('other','We see ourselves through the eyes of others. Recognition, shame, intimacy and the desire for approval shape the subject. Examine how relationships create, constrain and transform identity, and how we can recognize others without reducing them to instruments.'),
('desire','What does desire reveal about the human subject? Examine unconscious conflict, fantasy, repression, lack, repetition, attachment, ambivalence and the difference between wanting an object and wanting recognition. Consider how desire is structured by language, culture and social relations.'),
('alienation','Modern work, consumption, technologies and institutions can estrange people from their own activity, relationships and needs. Examine ideology, power, commodification, freedom and alienation, and the conflict between a meaningful life and socially imposed measures of success.'),
('existence','Human existence is finite, uncertain and situated. Examine anxiety, death, freedom, choice, responsibility, absurdity, authenticity, embodied experience, temporality and the construction or discovery of meaning in ordinary life.'),
('aesthetics','Aesthetic experience changes the way the world appears. Examine beauty, taste, art, architecture, attention, perception, atmosphere, memory and modernity, and how material surroundings and cultural forms shape lived experience and judgments of value.'),
('ethics','What makes a good life and how should one live with others? Examine ethical responsibility, dignity, care, practical wisdom, moral conflict, justice, vulnerability and the tension between individual freedom and social obligation.'),
('mind','Examine consciousness, interpretation, knowledge, language, intentionality and the limits of self-knowledge. How do experience and concepts shape reality as we understand it? Distinguish philosophical argument from empirical description and examine competing accounts of meaning.');
CREATE TABLE IF NOT EXISTS ai_v2_vectors (
  item TEXT PRIMARY KEY, revision INTEGER NOT NULL, model TEXT NOT NULL, vector TEXT NOT NULL CHECK(json_valid(vector))
);
CREATE TABLE IF NOT EXISTS ai_v2_candidates (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
  abstract TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL CHECK(json_valid(payload)),
  status TEXT NOT NULL CHECK(status IN ('queued','running','deferred','rejected','accepted','metadata','rights','adult')),
  anchor_score REAL, duplicate_score REAL, implicit_proposition TEXT, red_score INTEGER,
  feedback_reason TEXT, evidence TEXT CHECK(evidence IS NULL OR json_valid(evidence)),
  attempts INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0, lease_token TEXT, changed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_v2_candidates_queue ON ai_v2_candidates(status,next_attempt,changed);
CREATE TABLE IF NOT EXISTS ai_v2_sources (
  provider TEXT PRIMARY KEY, checked INTEGER NOT NULL DEFAULT 0, accepted INTEGER NOT NULL DEFAULT 0,
  accept_rate REAL NOT NULL DEFAULT 0 CHECK(accept_rate BETWEEN 0 AND 1), slowed_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_v2_feedback (
  item TEXT PRIMARY KEY, verdict TEXT NOT NULL CHECK(verdict IN ('selected','blacklisted')),
  excerpt TEXT NOT NULL, feedback_reason TEXT NOT NULL, changed INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_v2_quota (
  provider TEXT NOT NULL, period TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0), PRIMARY KEY(provider,period)
);
CREATE TABLE IF NOT EXISTS ai_v2_daily_admissions (
  day TEXT NOT NULL, candidate TEXT NOT NULL, PRIMARY KEY(day,candidate)
);
CREATE TRIGGER IF NOT EXISTS ai_v2_daily_cap BEFORE INSERT ON ai_v2_daily_admissions
WHEN NOT EXISTS(SELECT 1 FROM ai_v2_daily_admissions WHERE day=NEW.day AND candidate=NEW.candidate)
AND (SELECT count(*) FROM ai_v2_daily_admissions WHERE day=NEW.day)>=4
BEGIN SELECT RAISE(ABORT,'ai_v2_daily_cap'); END;
-- Integer micro-CNY: 20 CNY = 20,000,000. Reserve before any paid request.
CREATE TABLE IF NOT EXISTS ai_v2_spend (
  request TEXT PRIMARY KEY, month TEXT NOT NULL, model TEXT NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved>=0), actual INTEGER CHECK(actual>=0 AND actual<=reserved),
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_v2_spend_month ON ai_v2_spend(month);
CREATE TRIGGER IF NOT EXISTS ai_v2_budget_cap BEFORE INSERT ON ai_v2_spend
WHEN NOT EXISTS(SELECT 1 FROM ai_v2_spend WHERE request=NEW.request)
AND NEW.reserved + COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM ai_v2_spend WHERE month=NEW.month),0)>20000000
BEGIN SELECT RAISE(ABORT,'ai_v2_budget_cap'); END;
-- A conservative ledger retains reservations when provider usage is unknown.
CREATE TRIGGER IF NOT EXISTS ai_v2_spend_immutable BEFORE UPDATE ON ai_v2_spend
WHEN NEW.request<>OLD.request OR NEW.month<>OLD.month OR NEW.model<>OLD.model OR NEW.reserved<>OLD.reserved OR NEW.created<>OLD.created OR OLD.actual IS NOT NULL
BEGIN SELECT RAISE(ABORT,'ai_v2_spend_immutable'); END;
CREATE TABLE IF NOT EXISTS ai_v2_cursors (provider TEXT PRIMARY KEY,cursor TEXT NOT NULL, changed INTEGER NOT NULL);
-- Phase 2: durable work state, no legacy rows modified by migration.
CREATE TABLE IF NOT EXISTS ai_v2_translation_jobs (
 candidate TEXT PRIMARY KEY REFERENCES ai_v2_candidates(id),
 state TEXT NOT NULL CHECK(state IN ('queued','running','deferred','rejected','ready','published')),
 source_hash TEXT NOT NULL, progress TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(progress)),
 lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0, next_attempt INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0, reason TEXT, item TEXT, changed INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_v2_translation_queue ON ai_v2_translation_jobs(state,next_attempt,changed);
CREATE TABLE IF NOT EXISTS ai_v2_usage_events (
 request TEXT PRIMARY KEY REFERENCES ai_v2_spend(request), prompt_tokens INTEGER NOT NULL,
 completion_tokens INTEGER NOT NULL, cache_hit_tokens INTEGER NOT NULL, created INTEGER NOT NULL
);
-- Budget anomalies fail closed for the rest of that Beijing month.
CREATE TABLE IF NOT EXISTS ai_v2_budget_faults (month TEXT PRIMARY KEY, reason TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TRIGGER IF NOT EXISTS ai_v2_budget_fault BEFORE INSERT ON ai_v2_spend
WHEN EXISTS(SELECT 1 FROM ai_v2_budget_faults WHERE month=NEW.month)
BEGIN SELECT RAISE(ABORT,'ai_v2_budget_fault'); END;
CREATE TRIGGER IF NOT EXISTS ai_v2_pro_soft_cap BEFORE INSERT ON ai_v2_spend
WHEN NEW.model='deepseek-v4-pro' AND COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM ai_v2_spend WHERE month=NEW.month),0)>=15000000
BEGIN SELECT RAISE(ABORT,'ai_v2_pro_soft_cap'); END;
-- Reuse the existing authenticated withdrawal operation; do not change its UI.
-- The legacy records stay untouched; only V2 feedback is captured.
CREATE TRIGGER IF NOT EXISTS ai_v2_withdraw_feedback AFTER UPDATE OF stage ON library_items
WHEN OLD.live IS NOT NULL AND NEW.live IS NULL AND NEW.stage='withdrawn' AND NEW.action='withdraw'
AND json_valid(OLD.live) AND json_extract(OLD.live,'$.acquisition.quality.pipeline')=2
BEGIN
 INSERT INTO ai_v2_feedback(item,verdict,excerpt,feedback_reason,changed)
 VALUES(NEW.id,'blacklisted',substr(COALESCE(json_extract(OLD.live,'$.acquisition.original.body'),json_extract(OLD.live,'$.body'),''),1,600),
 '站长撤回 V2 文献；未提供具体评价理由',NEW.changed)
 ON CONFLICT(item) DO UPDATE SET verdict=excluded.verdict,excerpt=excluded.excerpt,feedback_reason=excluded.feedback_reason,changed=excluded.changed;
END;
