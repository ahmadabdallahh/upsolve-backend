ALTER TABLE training_generation_jobs
  ADD COLUMN IF NOT EXISTS claim_token uuid;

CREATE INDEX IF NOT EXISTS training_generation_jobs_claim_token_idx
  ON training_generation_jobs (claim_token)
  WHERE claim_token IS NOT NULL;
