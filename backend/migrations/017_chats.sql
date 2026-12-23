-- 017_chats: built-in buyer-seller conversations and messages.
CREATE TABLE IF NOT EXISTS conversations (
  id BIGSERIAL PRIMARY KEY,
  user_a TEXT NOT NULL,
  user_b TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMPTZ,
  CONSTRAINT conversations_pair_unique UNIQUE (user_a, user_b),
  CONSTRAINT conversations_users_different CHECK (user_a <> user_b),
  CONSTRAINT conversations_user_order CHECK (user_a < user_b)
);

CREATE INDEX IF NOT EXISTS conversations_user_a_idx ON conversations(user_a);
CREATE INDEX IF NOT EXISTS conversations_user_b_idx ON conversations(user_b);
CREATE INDEX IF NOT EXISTS conversations_last_message_idx ON conversations(last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS conversation_listings (
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  listing_id BIGINT NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  added_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, listing_id)
);

CREATE INDEX IF NOT EXISTS conversation_listings_listing_idx ON conversation_listings(listing_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS chat_messages_conversation_idx ON chat_messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS chat_messages_unread_idx ON chat_messages(conversation_id, read_at) WHERE read_at IS NULL;
