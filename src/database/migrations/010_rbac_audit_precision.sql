UPDATE admin_audit_events
SET created_at = date_trunc('milliseconds', created_at);

ALTER TABLE admin_audit_events
  ALTER COLUMN created_at SET DEFAULT date_trunc('milliseconds', now());

DROP INDEX IF EXISTS admin_audit_events_created_idx;

CREATE INDEX admin_audit_events_created_idx
  ON admin_audit_events (created_at DESC, id DESC);
