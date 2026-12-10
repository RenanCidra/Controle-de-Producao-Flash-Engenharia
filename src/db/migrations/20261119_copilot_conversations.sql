CREATE TABLE IF NOT EXISTS copilot_conversations (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Nova conversa',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS copilot_conversations_user_updated_idx
  ON copilot_conversations (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS copilot_conversations_updated_at_idx
  ON copilot_conversations (updated_at);

CREATE TABLE IF NOT EXISTS copilot_messages (
  id SERIAL PRIMARY KEY,
  client_message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES copilot_conversations(id) ON DELETE CASCADE,
  sender TEXT NOT NULL CHECK (sender IN ('user', 'assistant')),
  text TEXT NOT NULL,
  mode TEXT CHECK (mode IS NULL OR mode IN ('gemini', 'data_fallback')),
  actions JSONB,
  forwarded_from JSONB,
  image_count INTEGER,
  is_error BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS copilot_messages_conv_client_msg_uidx
  ON copilot_messages (conversation_id, client_message_id);

CREATE INDEX IF NOT EXISTS copilot_messages_conv_created_idx
  ON copilot_messages (conversation_id, created_at, id);

CREATE INDEX IF NOT EXISTS copilot_messages_created_at_idx
  ON copilot_messages (created_at);
