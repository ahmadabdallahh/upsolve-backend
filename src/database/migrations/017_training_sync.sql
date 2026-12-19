ALTER TABLE training_plans ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;
