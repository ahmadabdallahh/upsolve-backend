ALTER TABLE users
  ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE oauth_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL,
  provider_subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT oauth_accounts_provider_check CHECK (provider = 'google'),
  CONSTRAINT oauth_accounts_provider_identity_unique UNIQUE (provider, provider_subject),
  CONSTRAINT oauth_accounts_user_provider_unique UNIQUE (user_id, provider)
);

