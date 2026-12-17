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
    'account_deleted'
  ));
