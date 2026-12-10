CREATE OR REPLACE FUNCTION notify_communication_message_change()
RETURNS trigger AS $$
DECLARE
  event_payload JSON;
BEGIN
  IF TG_TABLE_NAME = 'communication_messages' THEN
    event_payload := json_build_object('kind', 'group', 'scopeId', NEW.group_id, 'messageId', NEW.id);
  ELSE
    event_payload := json_build_object('kind', 'direct', 'scopeId', NEW.conversation_id, 'messageId', NEW.id);
  END IF;
  PERFORM pg_notify('communication_messages_changed', event_payload::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS communication_messages_notify_change ON communication_messages;
CREATE TRIGGER communication_messages_notify_change
AFTER INSERT
ON communication_messages
FOR EACH ROW EXECUTE FUNCTION notify_communication_message_change();

DROP TRIGGER IF EXISTS communication_messages_notify_update ON communication_messages;
CREATE TRIGGER communication_messages_notify_update
AFTER UPDATE OF body, deleted_at, edited_at, attachment_type
ON communication_messages
FOR EACH ROW EXECUTE FUNCTION notify_communication_message_change();

DROP TRIGGER IF EXISTS communication_direct_messages_notify_change ON communication_direct_messages;
CREATE TRIGGER communication_direct_messages_notify_change
AFTER INSERT
ON communication_direct_messages
FOR EACH ROW EXECUTE FUNCTION notify_communication_message_change();

DROP TRIGGER IF EXISTS communication_direct_messages_notify_update ON communication_direct_messages;
CREATE TRIGGER communication_direct_messages_notify_update
AFTER UPDATE OF body, deleted_at, edited_at, attachment_type
ON communication_direct_messages
FOR EACH ROW EXECUTE FUNCTION notify_communication_message_change();
