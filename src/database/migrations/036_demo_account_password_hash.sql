DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'demo_accounts'
      AND column_name = 'password'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'demo_accounts'
      AND column_name = 'password_hash'
  ) THEN
    ALTER TABLE demo_accounts RENAME COLUMN password TO password_hash;
  END IF;
END $$;
ALTER TABLE demo_accounts
  ADD COLUMN IF NOT EXISTS password_hash text;
