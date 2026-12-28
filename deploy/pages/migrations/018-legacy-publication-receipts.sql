-- Core publication receipt: written atomically with the article revision.
CREATE TABLE IF NOT EXISTS legacy_publish_receipts (
 id TEXT PRIMARY KEY,
 article TEXT NOT NULL,
 source_revision INTEGER NOT NULL,
 published_revision INTEGER NOT NULL CHECK(published_revision=source_revision+1),
 source_hash TEXT NOT NULL,
 content_hash TEXT NOT NULL,
 created INTEGER NOT NULL,
 UNIQUE(article,source_revision)
);
CREATE TRIGGER IF NOT EXISTS legacy_publish_receipts_immutable_update BEFORE UPDATE ON legacy_publish_receipts BEGIN SELECT RAISE(ABORT,'legacy_receipt_immutable'); END;
CREATE TRIGGER IF NOT EXISTS legacy_publish_receipts_immutable_delete BEFORE DELETE ON legacy_publish_receipts BEGIN SELECT RAISE(ABORT,'legacy_receipt_immutable'); END;
