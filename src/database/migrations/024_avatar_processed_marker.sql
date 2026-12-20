ALTER TABLE avatar_files
  ADD COLUMN IF NOT EXISTS processed boolean NOT NULL DEFAULT false;
