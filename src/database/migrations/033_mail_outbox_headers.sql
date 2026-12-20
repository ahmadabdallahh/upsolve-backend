ALTER TABLE mail_outbox
  ADD COLUMN IF NOT EXISTS headers jsonb;

ALTER TABLE mail_outbox
  DROP CONSTRAINT IF EXISTS mail_outbox_headers_object_check,
  ADD CONSTRAINT mail_outbox_headers_object_check CHECK (
    headers IS NULL OR jsonb_typeof(headers) = 'object'
  );
