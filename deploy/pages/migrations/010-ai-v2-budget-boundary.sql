-- Strict soft ceiling: include the new reservation when deciding Pro eligibility.
CREATE TRIGGER IF NOT EXISTS ai_v2_pro_reservation_cap BEFORE INSERT ON ai_v2_spend
WHEN NEW.model='deepseek-v4-pro'
AND NOT EXISTS(SELECT 1 FROM ai_v2_spend WHERE request=NEW.request)
AND NEW.reserved + COALESCE((SELECT sum(COALESCE(actual,reserved)) FROM ai_v2_spend WHERE month=NEW.month),0)>15000000
BEGIN SELECT RAISE(ABORT,'ai_v2_pro_reservation_cap'); END;
