CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX CONCURRENTLY IF NOT EXISTS communication_messages_body_trgm_idx
  ON communication_messages USING GIN (body gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS communication_direct_messages_body_trgm_idx
  ON communication_direct_messages USING GIN (body gin_trgm_ops);
