ALTER TABLE communication_messages
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

ALTER TABLE communication_direct_messages
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
