-- Existing pending verification rows created before resend set the claim flag:
-- resending verification for an unverified local account clears its password on confirm.
UPDATE email_verifications ev
SET clear_password_on_confirm = true
FROM users u
WHERE ev.user_id = u.id
  AND ev.purpose = 'email_verification'
  AND ev.consumed_at IS NULL
  AND u.is_verified = false
  AND u.password_hash IS NOT NULL;
