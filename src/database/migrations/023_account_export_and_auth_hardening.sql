ALTER TABLE auth_events
  DROP CONSTRAINT IF EXISTS auth_events_event_check,
  ADD CONSTRAINT auth_events_event_check CHECK (event IN (
    'signup',
    'login',
    'login_failed',
    'logout',
    'password_changed',
    'password_reset',
    'email_change_requested',
    'email_changed',
    'google_linked',
    'google_unlinked',
    'account_deactivated',
    'account_reactivated',
    'account_deleted',
    'two_factor_enabled',
    'two_factor_disabled',
    'ai_key_saved',
    'ai_key_deleted',
    'ai_preference_updated',
    'data_exported'
  ));

ALTER TABLE email_verifications
  ADD COLUMN IF NOT EXISTS clear_password_on_confirm boolean NOT NULL DEFAULT false;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS password_cleared_reason text;

DO $$
BEGIN
  ALTER TABLE users
    ADD CONSTRAINT users_password_cleared_reason_check
    CHECK (
      password_cleared_reason IS NULL
      OR password_cleared_reason IN ('google_claim', 'email_verification_claim')
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
