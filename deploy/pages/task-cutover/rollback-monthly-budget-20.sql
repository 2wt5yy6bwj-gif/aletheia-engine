-- Run against the spend authority with paid execution paused.
-- Existing spend stays counted, so a month already above ¥20 stays locked.
DROP TRIGGER IF EXISTS ai_v2_budget_cap;
CREATE TRIGGER ai_v2_budget_cap BEFORE INSERT ON ai_v2_spend
WHEN NOT EXISTS(SELECT 1 FROM ai_v2_spend WHERE request=NEW.request)
AND NEW.reserved + COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM ai_v2_spend WHERE month=NEW.month),0)>20000000
BEGIN SELECT RAISE(ABORT,'ai_v2_budget_cap'); END;
