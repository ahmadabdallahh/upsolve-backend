CREATE INDEX CONCURRENTLY IF NOT EXISTS analyses_stale_lease_idx
  ON analyses (lease_expires_at)
  WHERE status IN ('pending', 'processing');
