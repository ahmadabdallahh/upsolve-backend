-- Backward-compatible rollout/rollback window for migration 032: restore the
-- legacy nullable token column and relax the new columns so either app version
-- can read/write during deploy and rollback. New code always fills ciphertext+hash.
ALTER TABLE analysis_shares
  ADD COLUMN IF NOT EXISTS token varchar(64);

ALTER TABLE analysis_shares
  ALTER COLUMN token_ciphertext DROP NOT NULL,
  ALTER COLUMN token_hash DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS analysis_shares_token_uidx
  ON analysis_shares (token)
  WHERE token IS NOT NULL;
