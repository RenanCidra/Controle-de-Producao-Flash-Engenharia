-- Incremental migration for Smart Media Storage, Audio Transcription, Retention Logs, and Disk Snapshots.
-- Never drops existing tables or columns; preserves all legacy records.

ALTER TABLE occurrence_attachments
  ADD COLUMN IF NOT EXISTS storage_url TEXT,
  ADD COLUMN IF NOT EXISTS original_image_url TEXT,
  ADD COLUMN IF NOT EXISTS transcription_text TEXT,
  ADD COLUMN IF NOT EXISTS storage_bucket TEXT,
  ADD COLUMN IF NOT EXISTS retention_status TEXT NOT NULL DEFAULT 'HOT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'occurrence_attachments_retention_status_check'
  ) THEN
    ALTER TABLE occurrence_attachments
      ADD CONSTRAINT occurrence_attachments_retention_status_check
      CHECK (retention_status IN ('HOT', 'COLD', 'DELETED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS occurrence_attachments_retention_idx
  ON occurrence_attachments (retention_status, type, created_at);

ALTER TABLE communication_messages
  ADD COLUMN IF NOT EXISTS transcription_text TEXT,
  ADD COLUMN IF NOT EXISTS retention_status TEXT NOT NULL DEFAULT 'HOT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'communication_messages_retention_status_check'
  ) THEN
    ALTER TABLE communication_messages
      ADD CONSTRAINT communication_messages_retention_status_check
      CHECK (retention_status IN ('HOT', 'COLD', 'DELETED'));
  END IF;
END $$;

ALTER TABLE communication_direct_messages
  ADD COLUMN IF NOT EXISTS transcription_text TEXT,
  ADD COLUMN IF NOT EXISTS retention_status TEXT NOT NULL DEFAULT 'HOT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'communication_direct_messages_retention_status_check'
  ) THEN
    ALTER TABLE communication_direct_messages
      ADD CONSTRAINT communication_direct_messages_retention_status_check
      CHECK (retention_status IN ('HOT', 'COLD', 'DELETED'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS media_retention_log (
  id SERIAL PRIMARY KEY,
  attachment_id INTEGER REFERENCES occurrence_attachments(id) ON DELETE SET NULL,
  source_table TEXT NOT NULL DEFAULT 'occurrence_attachments',
  source_record_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('HOT', 'COLD', 'DELETED')),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reason TEXT NOT NULL,
  bucket_name TEXT
);

CREATE INDEX IF NOT EXISTS media_retention_log_attachment_idx
  ON media_retention_log (attachment_id, moved_at DESC);

CREATE INDEX IF NOT EXISTS media_retention_log_status_idx
  ON media_retention_log (status, moved_at DESC);

CREATE TABLE IF NOT EXISTS storage_usage_snapshots (
  id SERIAL PRIMARY KEY,
  snapshot_date TEXT NOT NULL UNIQUE,
  database_bytes BIGINT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
