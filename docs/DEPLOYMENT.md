# Deployment

## Preview vs production secret scoping

Production secrets are **production-only**. Do not inherit Production environment variables into Vercel Preview or Development. Preview code is unreviewed until merge and must not share production credentials or data.

| Scope | Required treatment |
|---|---|
| Vercel Production | Production-only values for `DATABASE_URL`, `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY` (and rotation keys), `SMTP_PASS`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `CRON_SECRET` (and `METRICS_TOKEN` when set). |
| Vercel Preview / Development | Separate preview credentials and a separate preview database/branch (`DATABASE_URL` must point at preview PostgreSQL, never production). Use preview-only `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, SMTP credentials, Google OAuth client credentials, Gemini/BYOK key if needed, and preview-only `CRON_SECRET`/`METRICS_TOKEN`. |
| Production-only secrets | `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY` / `BYOK_ENCRYPTION_KEY_PREVIOUS` / `BYOK_ENCRYPTION_KEYS`, `DATABASE_URL`, `SMTP_PASS`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, `CRON_SECRET`, `METRICS_TOKEN`. Never expose them to Preview. |

- Set `VERCEL_ENV=preview` for preview deployments; runtime migrations and background maintenance are skipped and the handler instead verifies the preview database schema is current (fails closed with `500 DATABASE_MIGRATION_FAILED` when behind). Vercel sets `VERCEL_ENV` automatically per environment.
- If previews need to run runtime migrations against their separate preview database, set `RUN_RUNTIME_MIGRATIONS=true` explicitly on Preview only.
- Production deploys must never read a Preview secret of the same name accidentally; scope variables in Vercel to the Production environment only (uncheck Preview/Development) rather than relying on separate values with identical names.
- Rotating a production secret means updating the Production environment only; rotate preview credentials independently if they were ever shared or exposed.

## Vercel build and migrations

- `vercel.json` `buildCommand` is `npm run build` only. The build no longer runs `db:migrate`, so preview builds cannot mutate the production database.
- Apply production migrations through the gated migration workflow `.github/workflows/migrate.yml`: manually dispatch it (`workflow_dispatch`) and approve the `production` GitHub Environment. It runs `npm run db:migrate` with the environment's `DATABASE_URL` secret, separately from builds and previews:

  ```bash
  DATABASE_URL='postgresql://.../upsolve?sslmode=require' npm run db:migrate
  ```

  The same explicit command remains available as a manual production step; do not put migrations back into `buildCommand`.

- Runtime lazy migration in `api/index.ts` runs for local/non-Vercel runtimes and Vercel production (`VERCEL_ENV=production` or unset) when `RUN_RUNTIME_MIGRATIONS` is `true` (default). Vercel preview/development (`VERCEL_ENV=preview|development`) skips runtime migrations and background maintenance so previews do not mutate production data; with `RUN_RUNTIME_MIGRATIONS=false` (explicit, or inherited from preview/development), the handler verifies every expected migration and checksum is applied and fails closed with `500 DATABASE_MIGRATION_FAILED` if the schema is behind or drifted.
- The migration runner adds `schema_migrations.checksum` idempotently, stores SHA-256 checksums for newly applied files, verifies applied checksums on every run (fail on drift), backfills legacy null checksums on the next migrate run, and runs with dedicated session timeouts (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`). `CREATE INDEX CONCURRENTLY` migrations (026/027) run outside a transaction under the session advisory lock.
- Keep `includeFiles` for `{src,dist}/database/migrations/**` so production lazy migration and failure envelopes keep working.
- Previews: keep `VERCEL_ENV=preview` (set by Vercel) so runtime migrations/maintenance are skipped. If a Vercel Preview environment has a `DATABASE_URL`, point it at a separate preview database/branch rather than production; preview build steps never run migrations regardless.

## Required production configuration

- `DATABASE_URL` must require TLS (`sslmode=require`, `verify-ca`, or `verify-full`, or `ssl=true`).
- Generate secrets with `openssl rand -base64 32` for `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY`, and `CRON_SECRET`. Placeholder values (`replace-with`, `example`, `change-me`) are rejected at production boot when set. `CRON_SECRET` and `METRICS_TOKEN` are optional at boot but must be at least 32 characters when set. `BYOK_ENCRYPTION_KEYS` must be a JSON object whose keys are positive integers and whose values are base64-encoded 32-byte keys; invalid JSON, versions, or key lengths fail boot.
- Set `CRON_SECRET` in production so Vercel Cron can call `GET /api/cron/recover` with `Authorization: Bearer $CRON_SECRET`. When `CRON_SECRET` is unset, malformed, or wrong, the cron endpoint fails closed with `401 AUTH_REQUIRED` without running work; all other routes still boot and serve normally.
- SMTP: production rejects `SMTP_HOST=localhost`/loopback and port 25. Port 465 uses implicit TLS; other non-localhost ports require STARTTLS (`requireTLS`).
- `REDIS_URL` is required in production for shared rate limits unless `ALLOW_IN_MEMORY_RATE_LIMIT=true`. Auth rate-limit categories fail closed when Redis is configured but unavailable.
- `METRICS_TOKEN` protects `/metrics` in production; `GET /readyz` exposes backend checks when wired.

## BYOK key rotation

- Set the new `BYOK_ENCRYPTION_KEY` and set `BYOK_ENCRYPTION_KEY_PREVIOUS` to the old key for the deployment window. Old rows decrypt by stored `key_version` and are re-encrypted on startup or settings read; remove the previous key after rollout. See [SECRET_ROTATION.md](SECRET_ROTATION.md).
