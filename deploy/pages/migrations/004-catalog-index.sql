-- V4.1 Phase 4: bound public catalog scans and preserve stable pagination.
-- Additive index only; leaves article, member and library rows unchanged.
CREATE INDEX IF NOT EXISTS library_items_public_scan
ON library_items(stage,changed DESC,id ASC) WHERE live IS NOT NULL;
