CREATE INDEX IF NOT EXISTS users_created_at_idx
  ON users (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS users_username_lower_idx
  ON users (lower(username));

CREATE INDEX IF NOT EXISTS users_codeforces_handle_lower_idx
  ON users (lower(codeforces_handle));

CREATE INDEX IF NOT EXISTS users_display_name_lower_idx
  ON users (lower(display_name));

CREATE INDEX IF NOT EXISTS analyses_created_at_idx
  ON analyses (created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS analyses_status_created_at_idx
  ON analyses (status, created_at DESC, id DESC);
