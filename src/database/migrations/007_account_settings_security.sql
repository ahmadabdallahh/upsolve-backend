ALTER TABLE users
  ADD COLUMN display_name varchar(80),
  ADD COLUMN bio varchar(500),
  ADD COLUMN links jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN avatar_key text,
  ADD COLUMN deactivated_at timestamptz,
  ADD CONSTRAINT users_bio_length_check CHECK (bio IS NULL OR length(bio) <= 500),
  ADD CONSTRAINT users_links_object_check CHECK (jsonb_typeof(links) = 'object'),
  ADD CONSTRAINT users_avatar_key_length_check CHECK (avatar_key IS NULL OR length(avatar_key) <= 160);

CREATE TABLE user_preferences (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  theme text NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark')),
  language text NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ar')),
  timezone text NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
  date_format text NOT NULL DEFAULT 'mdy' CHECK (date_format IN ('mdy', 'dmy', 'ymd')),
  default_landing_page text NOT NULL DEFAULT 'dashboard'
    CHECK (default_landing_page IN ('dashboard', 'settings')),
  table_density text NOT NULL DEFAULT 'comfortable'
    CHECK (table_density IN ('compact', 'comfortable')),
  default_analysis_status text NOT NULL DEFAULT 'all'
    CHECK (default_analysis_status IN ('all', 'completed', 'failed', 'cancelled')),
  notifications jsonb NOT NULL DEFAULT
    '{"securityAlerts":true,"analysisEmails":true,"weeklySummary":true,"productUpdates":true,"mentions":true}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_preferences_notifications_object_check CHECK (jsonb_typeof(notifications) = 'object')
);

CREATE TABLE user_sessions (
  sid text PRIMARY KEY REFERENCES session(sid) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX user_sessions_user_idx ON user_sessions (user_id, last_seen_at DESC);

CREATE TABLE auth_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event text NOT NULL CHECK (event IN (
    'signup',
    'login',
    'login_failed',
    'logout',
    'password_changed',
    'email_change_requested',
    'email_changed',
    'account_deactivated',
    'account_reactivated',
    'account_deleted'
  )),
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX auth_events_user_idx ON auth_events (user_id, created_at DESC, id DESC);
