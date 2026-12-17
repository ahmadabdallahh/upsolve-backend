ALTER TABLE users
  ADD COLUMN role text NOT NULL DEFAULT 'user';

ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('user', 'admin', 'coach'));

CREATE INDEX users_role_idx ON users (role);

CREATE TABLE coach_students (
  coach_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (coach_id, student_id),
  CONSTRAINT coach_students_distinct_users CHECK (coach_id <> student_id)
);

CREATE INDEX coach_students_student_id_idx ON coach_students (student_id);

CREATE TABLE admin_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT date_trunc('milliseconds', now()),
  CONSTRAINT admin_audit_events_action_check CHECK (action IN (
    'admin_bootstrapped',
    'role_changed',
    'user_deactivated',
    'user_reactivated',
    'user_sessions_revoked',
    'coach_link_assigned',
    'coach_link_unassigned'
  ))
);

CREATE INDEX admin_audit_events_created_idx
  ON admin_audit_events (created_at DESC, id DESC);

CREATE INDEX admin_audit_events_actor_idx
  ON admin_audit_events (actor_user_id, created_at DESC);

CREATE INDEX admin_audit_events_target_idx
  ON admin_audit_events (target_user_id, created_at DESC);
