# Secret Rotation Runbook

Rotate any key that was ever committed, pasted into logs, or shared outside the deployment secret manager. Complete every step for the affected service before removing the old value.

## Environment scoping (production-only secrets)

Production secrets must be scoped to Vercel **Production** only and never shared with Preview or Development:

`DATABASE_URL`, `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY` (plus `BYOK_ENCRYPTION_KEY_PREVIOUS` / `BYOK_ENCRYPTION_KEYS`), `SMTP_PASS`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, `CRON_SECRET`, and `METRICS_TOKEN`.

- Preview and Development must use separate preview credentials and a separate preview database/branch. Unreviewed preview code must not be able to read, rotate, or overwrite production data or secrets.
- In Vercel, check only the Production environment for production-only variables (uncheck Preview and Development) or set distinct preview values; setting a Production secret for "All Environments" leaks it to every preview deployment.
- Preview deployments verify the schema (`RUN_RUNTIME_MIGRATIONS` defaults to assert-only on Vercel) and background maintenance defaults off; enable `RUN_RUNTIME_MIGRATIONS=true` or `RUN_BACKGROUND_MAINTENANCE=true` on Preview only when pointed at its separate preview database, or override `RUN_BACKGROUND_MAINTENANCE=false` on production when needed.
- Rotate preview credentials independently if any preview ever shared a production value.

## Exposed external keys

The following credentials must be replaced in Google Cloud / Gemini, Google OAuth, and the SMTP provider consoles, then updated in Vercel environment variables scoped to **Production only** (Preview/Development use separate preview credentials and never inherit production secrets):

| Variable | Provider action | Notes |
|---|---|---|
| `GOOGLE_GENAI_API_KEY` | Create a new API key in Google AI Studio, restrict it to the Gemini API, delete the old key after deploy | Required at startup by environment validation; there is no absent-key runtime fallback. Keep a valid value set during rotation. |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Add a new client secret in Google Cloud Console, update Vercel, then delete the old secret | Client ID and redirect URL stay unchanged |
| `SMTP_PASS` | Reset the SMTP/Gmail app password and update Vercel | Keep `SMTP_USER` and `SMTP_FROM` unchanged unless the mailbox changes |
| `BYOK_ENCRYPTION_KEY` | Staged rotation supported: set new `BYOK_ENCRYPTION_KEY` + old `BYOK_ENCRYPTION_KEY_PREVIOUS`; rows decrypt by stored `key_version` and re-encrypt on startup/settings read | Ciphertext AAD binds to `${userId}:${provider}`; keep previous key until re-encryption finishes, then remove it |
| `SESSION_SECRET` | Generate a new 32+ varied-char random value and update Vercel (Production only) | Rotating invalidates all existing sessions and CSRF tokens; preview sessions use a separate secret |
| `TOKEN_HMAC_SECRET` | Generate a new 32+ varied-char random value (must differ from `SESSION_SECRET`) and update Vercel (Production only) | Rotating invalidates pending verification, reset, email-change, and two-factor codes; resend after deploy |
| `CRON_SECRET` / `METRICS_TOKEN` | Generate 32+ varied-char random values and update Production only | Optional; endpoints fail closed/hide when unset; short or placeholder values fail production boot |

1. Create the new credential in the provider console; keep the old one active.
2. Update the variable in the deployment secret manager (Vercel) for **Production only** (Preview/Development use separate preview credentials and database). Do not commit it or print it.
3. Deploy. Migrations are no longer run by the Vercel build (`buildCommand` is `npm run build`); run `DATABASE_URL='...?sslmode=require' npm run db:migrate` explicitly before deploying production (or dispatch the main-only, reviewer-gated `.github/workflows/migrate.yml` workflow). The Vercel production handler verifies schema currency by default and only runs runtime migrations when `RUN_RUNTIME_MIGRATIONS=true` is explicitly set; preview deployments use separate preview credentials/database and default to assert-only migrations with maintenance off.
4. Smoke-test the affected path: sign in, link Google, send a verification email, run a small Gemini analysis.
5. Revoke/delete the old credential in the provider console.

## Rotating `BYOK_ENCRYPTION_KEY`

`BYOK_ENCRYPTION_KEY` is required at startup (base64 32 bytes). `BYOK_ENCRYPTION_KEYS` is validated at boot as a JSON map with positive-integer version keys and base64 32-byte keys. Rotation can be staged by setting the new `BYOK_ENCRYPTION_KEY` and `BYOK_ENCRYPTION_KEY_PREVIOUS` to the old key (or `BYOK_ENCRYPTION_KEYS` JSON map / explicit `BYOK_ENCRYPTION_KEY_VERSION`); rows are decrypted by stored `key_version` and re-encrypted with the current key on server startup and settings reads. Re-encryption updates use compare-and-swap on the expected old `encrypted_key` + `key_version`, so a concurrently saved new key is never overwritten and is skipped/counted accordingly. Previous two-phase flow remains valid:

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
