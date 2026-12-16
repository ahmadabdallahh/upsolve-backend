CREATE TABLE user_ai_credentials (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('gemini', 'xai', 'deepseek', 'opencode', 'custom')),
  encrypted_key text NOT NULL,
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  key_last4 varchar(4) NOT NULL,
  base_url text,
  custom_name varchar(80),
  custom_models jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'invalid')),
  last_validated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, provider),
  CONSTRAINT user_ai_credentials_custom_fields_check CHECK (
    (provider = 'custom' AND base_url IS NOT NULL)
    OR (provider <> 'custom' AND base_url IS NULL AND custom_name IS NULL AND custom_models = '[]'::jsonb)
  )
);

ALTER TABLE users
  ADD COLUMN ai_provider text,
  ADD COLUMN ai_model varchar(128),
  ADD CONSTRAINT users_ai_provider_check CHECK (
    ai_provider IS NULL OR ai_provider IN ('gemini', 'xai', 'deepseek', 'opencode', 'custom')
  );
