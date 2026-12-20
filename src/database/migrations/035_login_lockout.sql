ALTER TABLE users
  ADD COLUMN IF NOT EXISTS failed_login_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz;

DO $$
BEGIN
  ALTER TABLE users
    ADD CONSTRAINT users_failed_login_attempts_check
    CHECK (failed_login_attempts >= 0);
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE auth_events
  DROP CONSTRAINT IF EXISTS auth_events_event_check,
  ADD CONSTRAINT auth_events_event_check CHECK (event IN (
    'signup',
    'login',
    'login_failed',
    'account_locked',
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
