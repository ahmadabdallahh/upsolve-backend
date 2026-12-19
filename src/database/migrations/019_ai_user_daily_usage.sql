CREATE TABLE IF NOT EXISTS gemini_user_daily_usage (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day),
  CONSTRAINT gemini_user_daily_usage_requests_check CHECK (requests >= 0)
);

CREATE INDEX IF NOT EXISTS gemini_user_daily_usage_updated_idx
  ON gemini_user_daily_usage (updated_at);
