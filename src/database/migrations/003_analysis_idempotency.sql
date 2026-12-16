ALTER TABLE analyses
  ADD COLUMN idempotency_key varchar(128);

CREATE UNIQUE INDEX analyses_user_idempotency_key_unique_idx
  ON analyses (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
