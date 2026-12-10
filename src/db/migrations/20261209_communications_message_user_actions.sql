CREATE TABLE IF NOT EXISTS communication_message_user_actions (
  id SERIAL PRIMARY KEY,
  group_message_id INTEGER REFERENCES communication_messages(id) ON DELETE CASCADE,
  direct_message_id INTEGER REFERENCES communication_direct_messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT communication_message_user_actions_target_check CHECK (
    (group_message_id IS NOT NULL AND direct_message_id IS NULL)
    OR (group_message_id IS NULL AND direct_message_id IS NOT NULL)
  ),
  CONSTRAINT communication_message_user_actions_nonempty_check CHECK (is_pinned OR is_favorite)
);

CREATE UNIQUE INDEX IF NOT EXISTS communication_message_user_actions_group_unique
  ON communication_message_user_actions(group_message_id, user_id)
  WHERE group_message_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS communication_message_user_actions_direct_unique
  ON communication_message_user_actions(direct_message_id, user_id)
  WHERE direct_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS communication_message_user_actions_user_idx
  ON communication_message_user_actions(user_id);
