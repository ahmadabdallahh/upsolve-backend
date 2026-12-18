# Secret Rotation Runbook

Rotate any key that was ever committed, pasted into logs, or shared outside the deployment secret manager. Complete every step for the affected service before removing the old value.

## Exposed external keys

The following credentials must be replaced in Google Cloud / Gemini, Google OAuth, and the SMTP provider consoles, then updated in Vercel environment variables (Production and Preview):

| Variable | Provider action | Notes |
|---|---|---|
| `GOOGLE_GENAI_API_KEY` | Create a new API key in Google AI Studio, restrict it to the Gemini API, delete the old key after deploy | Required at startup by environment validation; there is no absent-key runtime fallback. Keep a valid value set during rotation. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Add a new client secret in Google Cloud Console, update Vercel, then delete the old secret | Client ID and redirect URL stay unchanged |
| `SMTP_PASS` | Reset the SMTP/Gmail app password and update Vercel | Keep `SMTP_USER` and `SMTP_FROM` unchanged unless the mailbox changes |
| `BYOK_ENCRYPTION_KEY` | Optional rotation: decrypt and re-encrypt existing `user_ai_credentials` rows with the old key before switching, or add multi-key support | `key_version` is stored per row, but decryption currently uses only the current `BYOK_ENCRYPTION_KEY` environment value; setting a new key without re-encryption breaks existing saved provider keys |
| `SESSION_SECRET` | Generate a new 32+ char random value and update Vercel | Rotating invalidates all existing sessions and CSRF tokens |
| `TOKEN_HMAC_SECRET` | Generate a new 32+ char random value (must differ from `SESSION_SECRET`) and update Vercel | Rotating invalidates pending verification, reset, email-change, and two-factor codes; resend after deploy |

1. Create the new credential in the provider console; keep the old one active.
2. Update the variable in the deployment secret manager (Vercel) for Production and Preview. Do not commit it or print it.
3. Deploy. The next deploy build runs pending database migrations automatically (`npm run db:migrate` via `vercel.json` `buildCommand`), and the Vercel handler also runs lazy once-per-runtime migration in `api/index.ts` (non-Vercel startup runs them too).
4. Smoke-test the affected path: sign in, link Google, send a verification email, run a small Gemini analysis.
5. Revoke/delete the old credential in the provider console.

## Rotating `BYOK_ENCRYPTION_KEY`

`BYOK_ENCRYPTION_KEY` is required at startup (base64 32 bytes). Because `decryptApiKey` currently reads only the current environment key, rotation is two-phase:

1. With the old key still configured, decrypt every `user_ai_credentials.encrypted_key` row and re-encrypt it with the new key (updating `key_version` if the version changes).
2. Switch `BYOK_ENCRYPTION_KEY` in Vercel and deploy only after all rows are re-encrypted. If a staged rollout is needed, add multi-key decrypt support before setting the new key.

## Local and git hygiene

- Update the local untracked `.env` only after the production deploy succeeds.
- `.env` must stay ignored; `.env.example` contains placeholders only.
- If a key was committed to git history, rotating it is mandatory; history rewriting is optional follow-up.

## Verification

- [ ] New provider credential works for login/email/AI.
- [ ] Old credential deleted in provider console.
- [ ] Vercel environment has no old values.
- [ ] `GET /readyz` returns `200` after deploy.
