CREATE TABLE gemini_daily_usage (
  day date PRIMARY KEY,
  requests integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gemini_daily_usage_requests_check CHECK (requests >= 0)
);
