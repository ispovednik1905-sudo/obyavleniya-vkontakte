-- 013_vk_api_usage: daily VK API method call counters for monthly quota monitoring.
CREATE TABLE IF NOT EXISTS vk_api_usage_daily (
  day DATE PRIMARY KEY,
  calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
