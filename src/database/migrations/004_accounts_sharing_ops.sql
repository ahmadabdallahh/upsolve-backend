ALTER TABLE users
  ADD COLUMN codeforces_handle varchar(24),
  ADD COLUMN pending_email varchar(254),
  ADD CONSTRAINT users_codeforces_handle_check CHECK (
    codeforces_handle IS NULL OR codeforces_handle ~ '^[A-Za-z0-9_-]{3,24}$'
  ),
  ADD CONSTRAINT users_pending_email_lowercase CHECK (
    pending_email IS NULL OR (pending_email = lower(pending_email) AND length(pending_email) > 0)
  );

ALTER TABLE email_verifications
  DROP CONSTRAINT email_verifications_purpose_check,
  ADD CONSTRAINT email_verifications_purpose_check CHECK (
    purpose IN ('email_verification', 'password_reset', 'email_change')
  );

ALTER TABLE analyses
  ADD COLUMN retried_from_analysis_id uuid REFERENCES analyses(id) ON DELETE SET NULL;

CREATE TABLE analysis_shares (
  analysis_id uuid PRIMARY KEY REFERENCES analyses(id) ON DELETE CASCADE,
  token varchar(64) NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient varchar(254) NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_outbox_status_check CHECK (status IN ('pending', 'sent', 'failed')),
  CONSTRAINT mail_outbox_sent_at_check CHECK (status <> 'sent' OR sent_at IS NOT NULL)
);

CREATE INDEX mail_outbox_pending_idx
  ON mail_outbox (next_attempt_at)
  WHERE status = 'pending';
