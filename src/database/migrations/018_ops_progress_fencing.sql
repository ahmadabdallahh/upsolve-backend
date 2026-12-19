CREATE INDEX IF NOT EXISTS two_factor_challenges_expires_idx
  ON two_factor_challenges (expires_at);
ALTER TABLE analyses ADD COLUMN IF NOT EXISTS section_checkpoint jsonb;
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS claim_token uuid;
