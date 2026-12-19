CREATE TABLE demo_accounts (
  role text PRIMARY KEY CHECK (role IN ('admin', 'coach', 'user')),
  username varchar(32) NOT NULL UNIQUE,
  email varchar(254) NOT NULL UNIQUE,
  password text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
