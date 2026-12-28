-- Stop legacy preview workers from creating a second paid ledger.
CREATE TRIGGER IF NOT EXISTS shared_budget_legacy_fence BEFORE INSERT ON ai_v2_spend
BEGIN SELECT RAISE(ABORT,'shared_budget_moved'); END;
