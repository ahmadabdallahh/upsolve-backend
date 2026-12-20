# Deployment

## Preview vs production secret scoping

Production secrets are **production-only**. Do not inherit Production environment variables into Vercel Preview or Development. Preview code is unreviewed until merge and must not share production credentials or data.

| Scope | Required treatment |
|---|---|
| Vercel Production | Production-only values for `DATABASE_URL`, `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY` (and rotation keys), `SMTP_PASS`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `CRON_SECRET` (and `METRICS_TOKEN` when set). |
| Vercel Preview / Development | Separate preview credentials and a separate preview database/branch (`DATABASE_URL` must point at preview PostgreSQL, never production). Use preview-only `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, SMTP credentials, Google OAuth client credentials, Gemini/BYOK key if needed, and preview-only `CRON_SECRET`/`METRICS_TOKEN`. |
| Production-only secrets | `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY` / `BYOK_ENCRYPTION_KEY_PREVIOUS` / `BYOK_ENCRYPTION_KEYS`, `DATABASE_URL`, `SMTP_PASS`, `GOOGLE_GENAI_API_KEY`, `GOOGLE_OAUTH_CLIENT_SECRET`, `CRON_SECRET`, `METRICS_TOKEN`. Never expose them to Preview. |

- Set `VERCEL_ENV=preview` for preview deployments; runtime migrations default to assert-only and background maintenance defaults off, and the handler verifies the preview database schema is current (fails closed with `500 DATABASE_MIGRATION_FAILED` when behind). Vercel sets `VERCEL_ENV` automatically per environment.
- If previews need to run runtime migrations against their separate preview database, set `RUN_RUNTIME_MIGRATIONS=true` explicitly on Preview only. Background maintenance can be enabled separately with `RUN_BACKGROUND_MAINTENANCE=true`; disabling runtime migrations never disables maintenance on production/local.
- Production deploys must never read a Preview secret of the same name accidentally; scope variables in Vercel to the Production environment only (uncheck Preview/Development) rather than relying on separate values with identical names.
- Rotating a production secret means updating the Production environment only; rotate preview credentials independently if they were ever shared or exposed.

## Vercel build and migrations

- `vercel.json` `buildCommand` is `npm run build` only. The build no longer runs `db:migrate`, so preview builds cannot mutate the production database.
- Apply production migrations through the gated migration workflow `.github/workflows/migrate.yml`: configure the `production` GitHub Environment with **required reviewers**, manually dispatch the workflow from `main` (`workflow_dispatch`), and approve the run. The job is guarded to `refs/heads/main`, asserts the branch in a step, uses `persist-credentials: false`, installs with `npm ci --ignore-scripts` (no npm cache), and runs `npm run db:migrate` with the environment's production-only `DATABASE_URL` secret, separately from builds and previews:

  ```bash
  DATABASE_URL='postgresql://.../upsolve?sslmode=require' npm run db:migrate
  ```

  The same explicit command remains available as a manual production step; do not put migrations back into `buildCommand`.

- Runtime lazy migration in `api/index.ts` is **opt-in on Vercel**: when `RUN_RUNTIME_MIGRATIONS` is unset it defaults to `true` only for local/non-Vercel runtimes and `false` (assert-only) for Vercel production/preview/development. **Vercel production never runs runtime DDL**, even if `RUN_RUNTIME_MIGRATIONS=true` is inherited from a shared variable group; production schema changes come from the explicit migration workflow. Preview may set `RUN_RUNTIME_MIGRATIONS=true` explicitly only against its separate preview database. When disabled, `ensureMigrations` verifies every expected migration and checksum with read-only queries (no `CREATE`/`ALTER`) and fails closed with `500 DATABASE_MIGRATION_FAILED` if the schema is behind or drifted.
- Background maintenance is controlled independently by `RUN_BACKGROUND_MAINTENANCE`: when unset it defaults to `true` for production and local/non-Vercel, and `false` for Vercel preview/development; an explicit `RUN_BACKGROUND_MAINTENANCE=true|false` overrides the default. Setting `RUN_RUNTIME_MIGRATIONS=false` does not disable outbox/cleanup/stale recovery/cron maintenance.
- The migration runner adds `schema_migrations.checksum` idempotently, stores SHA-256 checksums for newly applied files, verifies applied checksums on every run (fail on drift), backfills legacy null checksums on the next migrate run, and runs with dedicated session timeouts (`statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`). `CREATE INDEX CONCURRENTLY` migrations (026/027/032+) run outside a transaction under the session advisory lock; before rerunning one, the runner drops any leftover INVALID index matching the migration's `CREATE INDEX` names, and after applying it verifies all created indexes are valid before recording the migration.
- Keep `includeFiles` for `{src,dist}/database/migrations/**` so production lazy migration and failure envelopes keep working.
- See [MIGRATIONS.md](MIGRATIONS.md) for numbering gaps 025/030, legacy production `schema_migrations` orphan rows (`019_byok_audit_and_security.sql`, `019_perf_indexes.sql`, `020_training_loop_security.sql`, warning-only), and the safe rollout/rollback order for destructive migration 032 plus compatibility migration 037.
- Analysis runtime: `vercel.json` sets `maxDuration: 300` for `api/index.ts`, while the analysis pipeline deadline is 180 seconds. A Vercel plan whose function cap is >=300 seconds (Pro/Enterprise) is required for full in-request completion; Hobby clamps `maxDuration` to 60 seconds, so runs are cut mid-flight and completed through stale-lease recovery.
- Previews: keep `VERCEL_ENV=preview` (set by Vercel) so runtime migrations stay assert-only and maintenance stays off by default. If a Vercel Preview environment has a `DATABASE_URL`, point it at a separate preview database/branch rather than production; preview build steps never run migrations regardless.

## Required production configuration

- `DATABASE_URL` must require TLS (`sslmode=require`, `verify-ca`, or `verify-full`, or `ssl=true`).
- Generate secrets with `openssl rand -base64 32` for `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY`, and `CRON_SECRET`. `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `CRON_SECRET`, and `METRICS_TOKEN` must be at least 32 varied characters (not a single repeated character) and `SESSION_SECRET`/`TOKEN_HMAC_SECRET` must differ. Placeholder values (`replace-with`, `example`, `change-me`) are rejected at production boot when set. `CRON_SECRET` and `METRICS_TOKEN` are optional at boot but must satisfy the same strength rules when set. `BYOK_ENCRYPTION_KEYS` must be a JSON object whose keys are positive integers and whose values are base64-encoded 32-byte keys; invalid JSON, versions, or key lengths fail boot.
- Set `CRON_SECRET` in production so Vercel Cron can call `GET /api/cron/recover` with `Authorization: Bearer $CRON_SECRET`. When `CRON_SECRET` is unset, malformed, or wrong, the cron endpoint fails closed with `401 AUTH_REQUIRED` without running work; all other routes still boot and serve normally.
- SMTP: production rejects `SMTP_HOST=localhost`/loopback and port 25. Port 465 uses implicit TLS; other non-localhost ports require STARTTLS (`requireTLS`).
- Mail providers: configure the preferred provider secrets in Vercel Production (and separately in Preview if desired). Agentboxd requires `AGENTBOXD_API_KEY` and `AGENTBOXD_INBOX_ID` (optional `AGENTBOXD_BASE_URL`, default `https://api.agentboxd.com`); optional fallbacks are `RESEND_API_KEY` and `SENDGRID_API_KEY`. `MAIL_PROVIDER_ORDER` defaults to `agentboxd,resend,sendgrid,smtp` (unknown names ignored); unconfigured providers are skipped, and SMTP remains the required fallback. Optional `MAIL_FROM` overrides the API sender. Placeholder `AGENTBOXD_API_KEY`, `RESEND_API_KEY`, or `SENDGRID_API_KEY` values reject production boot when set. Check the active provider via `GET /readyz` with `Authorization: Bearer <METRICS_TOKEN>` in production (`checks.mail.active` / `checks.mail.providers`).
- `REDIS_URL` is required in production for shared rate limits unless `ALLOW_IN_MEMORY_RATE_LIMIT=true`. Auth rate-limit categories fail closed when Redis is configured but unavailable.
- `METRICS_TOKEN` protects `/metrics` in production; `GET /readyz` exposes backend checks when wired.

## BYOK key rotation

- Set the new `BYOK_ENCRYPTION_KEY` and set `BYOK_ENCRYPTION_KEY_PREVIOUS` to the old key for the deployment window. Old rows decrypt by stored `key_version` and are re-encrypted on startup or settings read; remove the previous key after rollout. See [SECRET_ROTATION.md](SECRET_ROTATION.md).
