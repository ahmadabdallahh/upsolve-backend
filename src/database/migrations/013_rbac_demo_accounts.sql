CREATE TABLE demo_accounts (
  role text PRIMARY KEY CHECK (role IN ('admin', 'coach', 'user')),
  username varchar(32) NOT NULL UNIQUE,
  email varchar(254) NOT NULL UNIQUE,
  password text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO demo_accounts (role, username, email, password)
VALUES
  ('admin', 'rbac_demo_admin', 'rbac_demo_admin@example.com', 'DemoPass123!'),
  ('coach', 'rbac_demo_coach', 'rbac_demo_coach@example.com', 'DemoPass123!'),
  ('user', 'rbac_demo_student', 'rbac_demo_student@example.com', 'DemoPass123!')
ON CONFLICT (role) DO UPDATE SET
  username = EXCLUDED.username,
  email = EXCLUDED.email,
  password = EXCLUDED.password;
