-- Signup passwords stay pending until email verification promotes them, so a
-- squatter's chosen password is never active simply because the code was confirmed.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS pending_password_hash varchar(60);
