CREATE TABLE IF NOT EXISTS training_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  analysis_id uuid REFERENCES analyses(id) ON DELETE SET NULL,
  handle varchar(24) NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'archived')),
  week_start date NOT NULL,
  summary text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS training_plans_active_user_idx
  ON training_plans (user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS training_plans_user_created_idx
  ON training_plans (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS training_plan_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES training_plans(id) ON DELETE CASCADE,
  position integer NOT NULL DEFAULT 0,
  problem_identity text NOT NULL,
  contest_id integer NOT NULL,
  problem_index text NOT NULL,
  title text NOT NULL,
  rating integer,
  tags text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'skipped')),
  completed_at timestamptz,
  skipped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, problem_identity)
);
CREATE INDEX IF NOT EXISTS training_plan_items_plan_status_idx
  ON training_plan_items (plan_id, status);
