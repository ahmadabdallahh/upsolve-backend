CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username varchar(32) NOT NULL UNIQUE,
  email varchar(254) NOT NULL,
  password_hash varchar(60) NOT NULL,
  is_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_username_format CHECK (
    username = lower(username) AND username ~ '^[a-z0-9_]{3,32}$'
  ),
  CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
  CONSTRAINT users_email_nonempty CHECK (length(email) > 0)
);

CREATE UNIQUE INDEX users_email_unique_idx ON users (lower(email));

CREATE TABLE email_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash char(64) NOT NULL,
  purpose text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  attempts smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_verifications_purpose_check CHECK (
    purpose IN ('email_verification', 'password_reset')
  ),
  CONSTRAINT email_verifications_hash_check CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT email_verifications_attempts_check CHECK (attempts BETWEEN 0 AND 5),
  CONSTRAINT email_verifications_expiry_check CHECK (expires_at > created_at)
);

CREATE INDEX email_verifications_lookup_idx
  ON email_verifications (user_id, purpose, created_at DESC)
  WHERE consumed_at IS NULL;
CREATE INDEX email_verifications_expiry_idx
  ON email_verifications (expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  codeforces_username varchar(24) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  full_content jsonb,
  error_code text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT analyses_codeforces_username_check CHECK (
    codeforces_username ~ '^[A-Za-z0-9_-]{3,24}$'
  ),
  CONSTRAINT analyses_status_check CHECK (
    status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')
  ),
  CONSTRAINT analyses_report_object_check CHECK (
    full_content IS NULL OR jsonb_typeof(full_content) = 'object'
  ),
  CONSTRAINT analyses_state_consistency_check CHECK (
    (status = 'pending'
      AND started_at IS NULL AND completed_at IS NULL
      AND full_content IS NULL AND error_code IS NULL)
    OR
    (status = 'processing'
      AND started_at IS NOT NULL AND completed_at IS NULL
      AND full_content IS NULL AND error_code IS NULL)
    OR
    (status = 'completed'
      AND started_at IS NOT NULL AND completed_at IS NOT NULL
      AND full_content IS NOT NULL AND error_code IS NULL)
    OR
    (status = 'failed'
      AND started_at IS NOT NULL AND completed_at IS NULL
      AND full_content IS NULL AND error_code IS NOT NULL)
    OR
    (status = 'cancelled'
      AND started_at IS NOT NULL AND completed_at IS NULL
      AND full_content IS NULL AND error_code IS NULL)
  )
);

CREATE INDEX analyses_user_history_idx
  ON analyses (user_id, created_at DESC, id DESC);

CREATE TABLE session (
  sid varchar NOT NULL PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);

CREATE INDEX session_expire_idx ON session (expire);

