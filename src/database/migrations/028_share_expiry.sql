ALTER TABLE analysis_shares
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS token_hash text;

UPDATE analysis_shares
SET expires_at = created_at + interval '90 days'
WHERE expires_at IS NULL;

UPDATE analysis_shares
SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token_hash IS NULL;

ALTER TABLE analysis_shares
  ALTER COLUMN expires_at SET NOT NULL,
  ALTER COLUMN expires_at SET DEFAULT (now() + interval '90 days');

DO $$
BEGIN
  ALTER TABLE analysis_shares
    ADD CONSTRAINT analysis_shares_token_hash_check
    CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
