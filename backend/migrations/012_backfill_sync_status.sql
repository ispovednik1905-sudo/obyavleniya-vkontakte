-- 012_backfill_sync_status: fill sync_status from status for rows created before VK-primary sync tracking.
-- Idempotent and non-destructive: only updates rows still on the default 'pending' value.
UPDATE listings
SET sync_status = CASE status
  WHEN 'published' THEN 'published'
  WHEN 'hidden' THEN 'hidden'
  WHEN 'deleting' THEN 'deleting'
  WHEN 'blocked' THEN 'blocked'
  WHEN 'failed' THEN 'failed'
  ELSE 'pending'
END
WHERE sync_status = 'pending'
  AND status IN ('published', 'hidden', 'deleting', 'blocked', 'failed');
