-- Reliability safeguards for communication sends.
-- A client-generated id makes retries safe after timeouts or reconnects.
ALTER TABLE communication_messages
  ADD COLUMN IF NOT EXISTS client_message_id TEXT;

ALTER TABLE communication_direct_messages
  ADD COLUMN IF NOT EXISTS client_message_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS communication_messages_author_client_id_uidx
  ON communication_messages(author_uid, client_message_id)
  WHERE client_message_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS communication_direct_messages_author_client_id_uidx
  ON communication_direct_messages(author_uid, client_message_id)
  WHERE client_message_id IS NOT NULL;
