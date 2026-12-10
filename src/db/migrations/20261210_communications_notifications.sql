ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS communication_kind TEXT,
  ADD COLUMN IF NOT EXISTS communication_id INTEGER;

CREATE INDEX IF NOT EXISTS notifications_communication_idx
  ON notifications(communication_kind, communication_id);
