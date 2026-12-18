# Secret Rotation Runbook

Rotate any key that was ever committed, pasted into logs, or shared outside the deployment secret manager. Complete every step for the affected service before removing the old value.

## Exposed external keys

The following credentials must be replaced in Google Cloud / Gemini, Google OAuth, and the SMTP provider consoles, then updated in Vercel environment variables (Production and Preview):

| Variable | Provider action | Notes |
|---|---|---|
| `GOOGLE_GENAI_API_KEY` | Create a new API key in Google AI Studio, restrict it to the Gemini API, delete the old key after deploy | Server-key Gemini calls fall back to BYOK keys when absent during rotation |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Add a new client secret in Google Cloud Console, update Vercel, then delete the old secret | Client ID and redirect URL stay unchanged |
| `SMTP_PASS` | Reset the SMTP/Gmail app password and update Vercel | Keep `SMTP_USER` and `SMTP_FROM` unchanged unless the mailbox changes |
| `BYOK_ENCRYPTION_KEY` | Optional rotation: set a new base64 32-byte key and re-encrypt stored `user_ai_credentials` rows before clearing the old key | `key_version` is stored per row for staged rotation |
| `SESSION_SECRET` | Generate a new 32+ char random value and update Vercel | Rotating invalidates all existing sessions and CSRF tokens |
| `TOKEN_HMAC_SECRET` | Generate a new 32+ char random value (must differ from `SESSION_SECRET`) and update Vercel | Rotating invalidates pending verification, reset, email-change, and two-factor codes; resend after deploy |

1. Create the new credential in the provider console; keep the old one active.
2. Update the variable in the deployment secret manager (Vercel) for Production and Preview. Do not commit it or print it.
3. Deploy. The next deploy build runs pending database migrations automatically (`npm run db:migrate` via `vercel.json`).
4. Smoke-test the affected path: sign in, link Google, send a verification email, run a small Gemini analysis.
5. Revoke/delete the old credential in the provider console.

## Local and git hygiene

- Update the local untracked `.env` only after the production deploy succeeds.
- `.env` must stay ignored; `.env.example` contains placeholders only.
- If a key was committed to git history, rotating it is mandatory; history rewriting is optional follow-up.

## Verification

- [ ] New provider credential works for login/email/AI.
- [ ] Old credential deleted in provider console.
- [ ] Vercel environment has no old values.
- [ ] `GET /readyz` returns `200` after deploy.
