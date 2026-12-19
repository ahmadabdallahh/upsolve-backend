CREATE INDEX IF NOT EXISTS session_user_id_idx ON session ((sess->>'userId'));
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS lease_owner uuid;
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE TABLE IF NOT EXISTS two_factor_challenges (
  jti uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email varchar(254) NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS two_factor_challenges_user_idx ON two_factor_challenges (user_id);
CREATE TABLE IF NOT EXISTS avatar_files (
  key text PRIMARY KEY,
  bytes bytea NOT NULL,
  content_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
