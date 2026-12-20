-- date_trunc on timestamptz is STABLE; convert to UTC timestamp so the expression is IMMUTABLE.
CREATE INDEX CONCURRENTLY IF NOT EXISTS analyses_user_history_millis_idx
  ON analyses (user_id, date_trunc('milliseconds', created_at AT TIME ZONE 'UTC') DESC, id DESC);
