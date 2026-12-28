-- Bound daily reporting by publication time. Existing versions stay untouched.
CREATE INDEX IF NOT EXISTS library_history_monitor_live ON library_history(changed,item,revision) WHERE live IS NOT NULL;
CREATE INDEX IF NOT EXISTS article_history_monitor_publish ON article_history(changed,article,revision) WHERE action='publish';
