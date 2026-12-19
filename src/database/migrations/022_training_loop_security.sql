ALTER TABLE training_plan_items
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'weak_tag';

DO $$
BEGIN
  ALTER TABLE training_plan_items
    ADD CONSTRAINT training_plan_items_origin_check
    CHECK (origin IN ('missed_contest', 'attempted_unsolved', 'weak_tag'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS training_generation_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  analysis_id uuid NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  claim_token uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, analysis_id)
);

CREATE INDEX IF NOT EXISTS training_generation_jobs_due_idx
  ON training_generation_jobs (next_attempt_at, created_at);

CREATE TABLE IF NOT EXISTS training_generation_leases (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS training_weekly_digests (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start date NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, week_start)
);

CREATE INDEX IF NOT EXISTS training_plans_user_status_week_idx
  ON training_plans (user_id, status, week_start DESC);

CREATE INDEX IF NOT EXISTS training_plans_archived_cleanup_idx
  ON training_plans (COALESCE(archived_at, created_at))
  WHERE status = 'archived';

CREATE INDEX IF NOT EXISTS training_plan_items_done_completed_idx
  ON training_plan_items (completed_at DESC)
  WHERE status = 'done';

CREATE INDEX IF NOT EXISTS users_unverified_cleanup_idx
  ON users (created_at)
  WHERE is_verified = false;
