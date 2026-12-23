-- 018_chat_listing_snapshots: keep attached listing cards after listing updates/deletion.
CREATE TABLE IF NOT EXISTS conversation_listings_new (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  listing_id BIGINT REFERENCES listings(id) ON DELETE SET NULL,
  added_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  snapshot_title TEXT NOT NULL DEFAULT '',
  snapshot_price NUMERIC,
  snapshot_category TEXT NOT NULL DEFAULT '',
  snapshot_status TEXT NOT NULL DEFAULT '',
  snapshot_moderation_status TEXT NOT NULL DEFAULT '',
  snapshot_is_sold BOOLEAN NOT NULL DEFAULT FALSE,
  snapshot_cover_asset_id UUID REFERENCES media_assets(id) ON DELETE SET NULL
);

INSERT INTO conversation_listings_new (
  conversation_id, listing_id, added_by, created_at,
  snapshot_title, snapshot_price, snapshot_category, snapshot_status,
  snapshot_moderation_status, snapshot_is_sold, snapshot_cover_asset_id
)
SELECT cl.conversation_id,
       cl.listing_id,
       cl.added_by,
       cl.created_at,
       COALESCE(l.title, ''),
       l.price,
       COALESCE(sc.label || ' / ' || c.label, c.label, l.category_code, ''),
       COALESCE(l.status, ''),
       COALESCE(l.moderation_status, ''),
       COALESCE(l.is_sold, FALSE),
       (
         SELECT m.id
         FROM listing_media lm
         JOIN media_assets m ON m.id = lm.asset_id
         WHERE lm.listing_id = l.id
         ORDER BY lm.position
         LIMIT 1
       )
FROM conversation_listings cl
LEFT JOIN listings l ON l.id = cl.listing_id
LEFT JOIN categories c ON c.code = l.category_code
LEFT JOIN categories sc ON sc.code = l.subcategory_code;

DROP TABLE conversation_listings;

ALTER TABLE conversation_listings_new RENAME TO conversation_listings;

CREATE INDEX IF NOT EXISTS conversation_listings_conversation_idx ON conversation_listings(conversation_id);
CREATE INDEX IF NOT EXISTS conversation_listings_listing_idx ON conversation_listings(listing_id);
CREATE UNIQUE INDEX IF NOT EXISTS conversation_listings_pair_idx
  ON conversation_listings(conversation_id, listing_id)
  WHERE listing_id IS NOT NULL;
