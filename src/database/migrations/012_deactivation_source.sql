ALTER TABLE users
  ADD COLUMN deactivated_by_admin boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT users_deactivated_by_admin_check CHECK (
    NOT deactivated_by_admin OR deactivated_at IS NOT NULL
  );
