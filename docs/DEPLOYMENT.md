# Deployment

## Vercel build and migrations

- `vercel.json` `buildCommand` is `npm run build` only. The build no longer runs `db:migrate`, so preview builds cannot mutate the production database.
- Apply production migrations through the gated migration workflow `.github/workflows/migrate.yml`: manually dispatch it (`workflow_dispatch`) and approve the `production` GitHub Environment. It runs `npm run db:migrate` with the environment's `DATABASE_URL` secret, separately from builds and previews:

  ```bash
  DATABASE_URL='postgresql://.../upsolve?sslmode=require' npm run db:migrate
  ```

  The same explicit command remains available as a manual production step; do not put migrations back into `buildCommand`.

- Runtime lazy migration in `api/index.ts` still runs for local/non-Vercel runtimes and Vercel production (`VERCEL_ENV=production` or unset). Vercel preview/development (`VERCEL_ENV=preview|development`) skips runtime migrations and background maintenance so previews do not mutate production data.
- Keep `includeFiles` for `{src,dist}/database/migrations/**` so production lazy migration and failure envelopes keep working.
- Previews: keep `VERCEL_ENV=preview` (set by Vercel) so runtime migrations/maintenance are skipped. If a Vercel Preview environment has a `DATABASE_URL`, point it at a separate preview database/branch rather than production; preview build steps never run migrations regardless.

## Required production configuration

- `DATABASE_URL` must require TLS (`sslmode=require`, `verify-ca`, or `verify-full`, or `ssl=true`).
- Generate secrets with `openssl rand -base64 32` for `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, `BYOK_ENCRYPTION_KEY`, and `CRON_SECRET`. Placeholder values (`replace-with`, `example`, `change-me`) are rejected at production boot when set. `CRON_SECRET` is optional at boot.
- Set `CRON_SECRET` in production so Vercel Cron can call `GET /api/cron/recover` with `Authorization: Bearer $CRON_SECRET`. When `CRON_SECRET` is unset, malformed, or wrong, the cron endpoint fails closed with `401 AUTH_REQUIRED` without running work; all other routes still boot and serve normally.
- SMTP: production rejects `SMTP_HOST=localhost`/loopback and port 25. Port 465 uses implicit TLS; other non-localhost ports require STARTTLS (`requireTLS`).
- `REDIS_URL` is required in production for shared rate limits unless `ALLOW_IN_MEMORY_RATE_LIMIT=true`. Auth rate-limit categories fail closed when Redis is configured but unavailable.
- `METRICS_TOKEN` protects `/metrics` in production; `GET /readyz` exposes backend checks when wired.

## BYOK key rotation

- Set the new `BYOK_ENCRYPTION_KEY` and set `BYOK_ENCRYPTION_KEY_PREVIOUS` to the old key for the deployment window. Old rows decrypt by stored `key_version` and are re-encrypted on startup or settings read; remove the previous key after rollout. See [SECRET_ROTATION.md](SECRET_ROTATION.md).
