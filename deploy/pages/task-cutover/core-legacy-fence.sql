CREATE TRIGGER IF NOT EXISTS task_legacy_fence_insert BEFORE INSERT ON legacy_translation_jobs BEGIN SELECT RAISE(ABORT,'task_legacy_moved'); END;
CREATE TRIGGER IF NOT EXISTS task_legacy_fence_update BEFORE UPDATE ON legacy_translation_jobs BEGIN SELECT RAISE(ABORT,'task_legacy_moved'); END;
CREATE TRIGGER IF NOT EXISTS task_legacy_fence_delete BEFORE DELETE ON legacy_translation_jobs BEGIN SELECT RAISE(ABORT,'task_legacy_moved'); END;
