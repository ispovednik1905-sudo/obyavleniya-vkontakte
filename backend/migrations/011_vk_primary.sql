-- 011_vk_primary: VK is the primary platform. MAX is an optional outgoing cross-post channel.
-- Adds normalized platform/sync columns, complaints and the PostgreSQL publish queue.
-- Idempotent: safe to re-run.

ALTER TABLE users ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'vk';
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name TEXT NOT NULL DEFAULT '';

ALTER TABLE listings ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'vk';
ALTER TABLE listings ADD COLUMN IF NOT EXISTS sync_status TEXT NOT NULL DEFAULT 'pending';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_status_check') THEN
    ALTER TABLE listings DROP CONSTRAINT listings_status_check;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_moderation_status_check') THEN
    ALTER TABLE listings DROP CONSTRAINT listings_moderation_status_check;
  END IF;
END $$;

ALTER TABLE listings
  ADD CONSTRAINT listings_status_check
  CHECK (status IN ('pending', 'published', 'failed', 'blocked', 'hidden', 'deleting'));

ALTER TABLE listings
  ADD CONSTRAINT listings_moderation_status_check
  CHECK (moderation_status IN ('approved', 'pending', 'rejected', 'hidden'));

CREATE INDEX IF NOT EXISTS listings_sync_status_idx ON listings(sync_status);
CREATE INDEX IF NOT EXISTS listings_platform_created_idx ON listings(platform, created_at DESC);

CREATE TABLE IF NOT EXISTS complaints (
  id BIGSERIAL PRIMARY KEY,
  listing_id BIGINT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  reporter_platform TEXT NOT NULL DEFAULT 'vk',
  reporter_id TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (listing_id, reporter_platform, reporter_id)
);

CREATE INDEX IF NOT EXISTS complaints_listing_idx ON complaints(listing_id);
CREATE INDEX IF NOT EXISTS complaints_created_idx ON complaints(created_at DESC);

CREATE TABLE IF NOT EXISTS publish_queue (
  id BIGSERIAL PRIMARY KEY,
  listing_id BIGINT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('vk', 'max')),
  action TEXT NOT NULL CHECK (action IN ('publish', 'hide', 'delete')),
  on_complete TEXT NOT NULL DEFAULT 'preserve' CHECK (on_complete IN ('preserve', 'remove')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_queue_pending
  ON publish_queue (listing_id, platform, action) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS publish_queue_due_idx
  ON publish_queue (next_retry_at) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS publish_queue_listing_idx
  ON publish_queue (listing_id, action, status);

CREATE INDEX IF NOT EXISTS publish_queue_status_idx
  ON publish_queue (status, updated_at);