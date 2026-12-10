ALTER TABLE communication_messages
  ADD COLUMN IF NOT EXISTS attachment_type TEXT,
  ADD COLUMN IF NOT EXISTS image_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS image_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS image_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS drawing_data JSONB,
  ADD COLUMN IF NOT EXISTS attachment_filename TEXT;

ALTER TABLE communication_direct_messages
  ADD COLUMN IF NOT EXISTS attachment_type TEXT,
  ADD COLUMN IF NOT EXISTS image_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS image_mime_type TEXT,
  ADD COLUMN IF NOT EXISTS image_size_bytes INTEGER,
  ADD COLUMN IF NOT EXISTS drawing_data JSONB,
  ADD COLUMN IF NOT EXISTS attachment_filename TEXT;

ALTER TABLE communication_messages
  DROP CONSTRAINT IF EXISTS communication_messages_attachment_type_check;
ALTER TABLE communication_direct_messages
  DROP CONSTRAINT IF EXISTS communication_direct_messages_attachment_type_check;

ALTER TABLE communication_messages
  ADD CONSTRAINT communication_messages_attachment_type_check
  CHECK (attachment_type IS NULL OR attachment_type IN ('IMAGE', 'DRAWING', 'FILE'));
ALTER TABLE communication_direct_messages
  ADD CONSTRAINT communication_direct_messages_attachment_type_check
  CHECK (attachment_type IS NULL OR attachment_type IN ('IMAGE', 'DRAWING', 'FILE'));
