-- 016_vk_id_state_binding: bind VK ID OAuth state to the initiating administrator.
ALTER TABLE vk_oauth_states
  ADD COLUMN IF NOT EXISTS initiated_by TEXT NOT NULL DEFAULT '';
