-- Higher daily article admissions, independent of the unchanged monthly CNY cap.
DROP TRIGGER IF EXISTS ai_v2_daily_cap;
CREATE TRIGGER ai_v2_daily_cap BEFORE INSERT ON ai_v2_daily_admissions
WHEN NOT EXISTS(SELECT 1 FROM ai_v2_daily_admissions WHERE day=NEW.day AND candidate=NEW.candidate)
AND (SELECT count(*) FROM ai_v2_daily_admissions WHERE day=NEW.day)>=12
BEGIN SELECT RAISE(ABORT,'ai_v2_daily_cap'); END;
