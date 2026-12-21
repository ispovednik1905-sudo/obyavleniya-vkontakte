-- 015_vk_id_oauth: VK ID OAuth state and encrypted user tokens for VK API publishing.
CREATE TABLE IF NOT EXISTS vk_oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS vk_oauth_states_expires_idx ON vk_oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS vk_user_tokens (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  vk_user_id TEXT NOT NULL,
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT NOT NULL,
  device_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT '',
  access_expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reconnect_required')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
