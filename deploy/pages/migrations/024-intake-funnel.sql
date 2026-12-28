-- Apply to the core content database, not TASK_DB. No fabricated historical events.
CREATE TABLE IF NOT EXISTS ai_v2_intake_events (
 candidate TEXT NOT NULL, stage TEXT NOT NULL CHECK(stage IN ('discovered','verified','admitted','translated')),
 observed INTEGER NOT NULL, PRIMARY KEY(candidate,stage)
);
CREATE INDEX IF NOT EXISTS ai_v2_intake_observed ON ai_v2_intake_events(observed,stage);
CREATE TABLE IF NOT EXISTS ai_v2_poll_metrics (
 token TEXT PRIMARY KEY, source TEXT NOT NULL, observed INTEGER NOT NULL,
 returned INTEGER NOT NULL CHECK(returned>=0), registered INTEGER NOT NULL CHECK(registered>=0 AND registered<=returned),
 ok INTEGER NOT NULL CHECK(ok IN (0,1))
);
CREATE INDEX IF NOT EXISTS ai_v2_poll_observed ON ai_v2_poll_metrics(observed);
CREATE TRIGGER IF NOT EXISTS ai_v2_intake_discovery AFTER INSERT ON ai_v2_candidates
WHEN NEW.provider IN ('europe-pmc','doaj','openedition','mdpi','frontiers') AND NEW.id NOT LIKE 'repair:%'
BEGIN INSERT OR IGNORE INTO ai_v2_intake_events VALUES(NEW.id,'discovered',NEW.changed); END;
CREATE TRIGGER IF NOT EXISTS ai_v2_intake_admitted AFTER UPDATE OF status ON ai_v2_candidates
WHEN NEW.status='accepted' AND OLD.status<>'accepted' AND json_extract(NEW.evidence,'$.audience_tier')='public_academic'
BEGIN INSERT OR IGNORE INTO ai_v2_intake_events VALUES(NEW.id,'admitted',NEW.changed); END;

DROP TRIGGER IF EXISTS library_source_review_rollup;
DROP TRIGGER IF EXISTS library_source_review_insert;
DROP TRIGGER IF EXISTS library_source_review_update;
CREATE TRIGGER IF NOT EXISTS library_source_review_rollup AFTER INSERT ON library_source_review_events
BEGIN
 UPDATE library_source_config SET
 sample_count=(SELECT count(*) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20)),
 accept_rate=(SELECT avg(accepted) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20)),
 poll_interval_hours=CASE WHEN NEW.source='europe-pmc' THEN 24 WHEN (SELECT count(*) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20))=20 AND (SELECT avg(accepted) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20))<0.10 THEN 168 ELSE 24 END WHERE id=NEW.source;
 UPDATE library_source_config SET next_poll=CASE WHEN poll_interval_hours=168 THEN max(next_poll,last_checked+168*3600) ELSE min(next_poll,last_checked+24*3600) END WHERE id=NEW.source;
END;
CREATE TRIGGER IF NOT EXISTS library_source_review_insert AFTER INSERT ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected')
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '重复别名：%'
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;
CREATE TRIGGER IF NOT EXISTS library_source_review_update AFTER UPDATE OF status ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected') AND OLD.status NOT IN ('accepted','rejected')
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '重复别名：%'
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;

-- Restore daily polling only for active direct PMC. Other source policy unchanged.
UPDATE library_source_config SET poll_interval_hours=24,next_poll=MIN(next_poll,last_checked+86400) WHERE id='europe-pmc' AND state='active';
-- Normalize old catalog aliases only, without deleting records or changing content.
UPDATE ai_v2_candidates SET status='rejected',feedback_reason='重复别名：'||substr(feedback_reason,5,instr(feedback_reason,'；')-5),next_attempt=0
 WHERE status='metadata' AND feedback_reason LIKE '已关联 %；由统一全文队列处理';
UPDATE ai_v2_candidates SET status='rejected',feedback_reason='重复别名：已有馆藏',next_attempt=0 WHERE status='metadata' AND feedback_reason='已有馆藏';
