-- Durable communication change log. NOTIFY remains a low-latency hint; this table
-- is the recovery source for clients that reconnect after missing an SSE packet.
CREATE TABLE IF NOT EXISTS communication_events (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('group', 'direct')),
  scope_id INTEGER NOT NULL,
  message_id INTEGER,
  event_type TEXT NOT NULL CHECK (event_type IN ('MESSAGE_CREATED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS communication_events_scope_idx
  ON communication_events(kind, scope_id, id);

CREATE INDEX IF NOT EXISTS communication_events_created_idx
  ON communication_events(created_at DESC);

CREATE OR REPLACE FUNCTION record_communication_message_change()
RETURNS trigger AS $$
DECLARE
  event_kind TEXT;
  event_scope_id INTEGER;
  event_message_id INTEGER;
  event_type TEXT;
  recorded_event communication_events%ROWTYPE;
BEGIN
  IF TG_TABLE_NAME = 'communication_messages' THEN
    event_kind := 'group';
    event_scope_id := COALESCE(NEW.group_id, OLD.group_id);
  ELSE
    event_kind := 'direct';
    event_scope_id := COALESCE(NEW.conversation_id, OLD.conversation_id);
  END IF;

  event_message_id := COALESCE(NEW.id, OLD.id);
  event_type := CASE TG_OP
    WHEN 'INSERT' THEN 'MESSAGE_CREATED'
    WHEN 'DELETE' THEN 'MESSAGE_DELETED'
    ELSE 'MESSAGE_UPDATED'
  END;

  INSERT INTO communication_events(kind, scope_id, message_id, event_type)
  VALUES (event_kind, event_scope_id, event_message_id, event_type)
  RETURNING * INTO recorded_event;

  PERFORM pg_notify(
    'communication_messages_changed',
    json_build_object(
      'kind', event_kind,
      'scopeId', event_scope_id,
      'messageId', event_message_id,
      'eventId', recorded_event.id,
      'eventType', event_type
    )::text
  );
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS communication_messages_notify_change ON communication_messages;
CREATE TRIGGER communication_messages_notify_change
AFTER INSERT OR DELETE
ON communication_messages
FOR EACH ROW EXECUTE FUNCTION record_communication_message_change();

DROP TRIGGER IF EXISTS communication_messages_notify_update ON communication_messages;
CREATE TRIGGER communication_messages_notify_update
AFTER UPDATE OF body, deleted_at, edited_at, attachment_type
ON communication_messages
FOR EACH ROW EXECUTE FUNCTION record_communication_message_change();

DROP TRIGGER IF EXISTS communication_direct_messages_notify_change ON communication_direct_messages;
CREATE TRIGGER communication_direct_messages_notify_change
AFTER INSERT OR DELETE
ON communication_direct_messages
FOR EACH ROW EXECUTE FUNCTION record_communication_message_change();

DROP TRIGGER IF EXISTS communication_direct_messages_notify_update ON communication_direct_messages;
CREATE TRIGGER communication_direct_messages_notify_update
AFTER UPDATE OF body, deleted_at, edited_at, attachment_type
ON communication_direct_messages
FOR EACH ROW EXECUTE FUNCTION record_communication_message_change();
