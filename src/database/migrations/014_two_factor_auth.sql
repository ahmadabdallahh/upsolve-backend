ALTER TABLE users
  ADD COLUMN two_factor_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE email_verifications
  DROP CONSTRAINT email_verifications_purpose_check,
  ADD CONSTRAINT email_verifications_purpose_check CHECK (
    purpose IN ('email_verification', 'password_reset', 'email_change', 'two_factor', 'two_factor_setup')
  );

ALTER TABLE auth_events
  DROP CONSTRAINT auth_events_event_check,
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
    'two_factor_disabled'
  ));
