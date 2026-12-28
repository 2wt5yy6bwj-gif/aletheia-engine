CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_v2_quota_insert BEFORE INSERT ON ai_v2_quota
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;

CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_v2_quota_update BEFORE UPDATE ON ai_v2_quota
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;

CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_v2_quota_delete BEFORE DELETE ON ai_v2_quota
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;

CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_ops_scheduler_insert BEFORE INSERT ON ai_ops_scheduler
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;

CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_ops_scheduler_update BEFORE UPDATE ON ai_ops_scheduler
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;

CREATE TRIGGER IF NOT EXISTS task_control_fence_ai_ops_scheduler_delete BEFORE DELETE ON ai_ops_scheduler
BEGIN SELECT RAISE(ABORT,'task_control_moved'); END;
