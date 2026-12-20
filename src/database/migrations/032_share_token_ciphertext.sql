-- Legacy rows only have plaintext token; rebuild them encrypted on next share creation.
DELETE FROM analysis_shares;

ALTER TABLE analysis_shares
  ADD COLUMN IF NOT EXISTS token_ciphertext text;

ALTER TABLE analysis_shares
  ALTER COLUMN token_ciphertext SET NOT NULL,
  ALTER COLUMN token_hash SET NOT NULL;

ALTER TABLE analysis_shares
  DROP COLUMN IF EXISTS token;

CREATE UNIQUE INDEX IF NOT EXISTS analysis_shares_token_hash_uidx
  ON analysis_shares (token_hash);
