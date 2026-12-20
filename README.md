# Codeforces AI Analyzer — Backend

The backend analyzes public Codeforces activity and produces validated, personalized performance reports. It includes local and Google OAuth authentication, PostgreSQL-backed sessions and analysis persistence, a deterministic analysis engine, Gemini interpretations, and a POST + fetch SSE workflow.

## Product scope

Current milestone scope: **solo competitive programmers** are the primary customer; **RBAC and BYOK expansion are explicitly frozen** (existing functionality stays working, no new roles/provider/billing work). This is the next milestone scope, **not an "MVP"** spanning coach/admin/BYOK products. See [docs/MILESTONE.md](docs/MILESTONE.md) and [docs/PRODUCT_MODEL.md](docs/PRODUCT_MODEL.md).

## Features

- Signup, email verification, login/logout, email-OTP two-factor authentication, password recovery, Google sign-in/account linking, and profile management.
- Global role-based access control (`user`/`admin`/`coach`, default `user`): DB-backed immediate role checks, optional `INITIAL_ADMIN_EMAIL` bootstrap (cached `admin_exists`/`promoted`; `no_candidate` retries every 30s with a warning; runs at startup and on all `/api/v1` requests including `/api/v1/auth/csrf`), unified last-active-admin protection locked by `pg_advisory_xact_lock(740001)`, admin user/role/session/coach-link management, admin read-only `/api/v1/admin/analyses*` (self-service `/api/v1/analyses*` retained) and audit log (append-only, actor/target snapshots), and read-only coach access to active verified assigned students' profiles and analyses (no coach email/deactivatedAt exposure; links persist but access is gated at read time).
- Codeforces profile, submission, and rating-history analysis with normalized, validated source data, 15-minute bounded in-process analysis cache (`CachedCodeforcesClient` for `AnalysisPipeline`; a separate cache serves `TrainingService`) estimating submission bytes (250,000 submissions / 64 MiB budget, 100 profile/rating entries, 4 pending loads per resource), 5,000-row submission pagination up to a 250,000 safety cap with a 10 MiB response cap and 180-second shared load deadline, plus analysis time-window/contest-subset selection persisted per run (`metadata.selection`).
- Deterministic TypeScript metrics with independently validated Gemini performance, topic, difficulty, consistency, and recommendation sections.
- Free-tier server AI quota: 50 server-key Gemini **section requests** per account per UTC day (~10 full analyses at 5 sections each), shared server-wide ceiling 1,000 section requests/day, and up to 10 new analyses/hour (`analysis-create` 10/hour/user + 20/hour/IP); BYOK bypasses server quotas.
- Complete JSONB reports, owned history/pagination with strict status/handle filters and selection exposure, owner-only deterministic analysis comparison (scalar deltas/directions + collection diffs), atomic owner-only bulk delete, visualization data, and POST + fetch-based SSE progress with durable background processing; account export streams JSON keyset pages (100 analyses per page) and CSV uses summary projections without `full_content`.
- Deterministic participant-aware contest performance analysis with cursor-paginated rated contest list/detail, official `CONTESTANT` vs non-official classification, `windowSource` fallback marker, missed opportunities and later upsolves, and duplicate-conflict `502 CONFLICTING_SUBMISSION_ID`; `ContestService` uses the raw Codeforces client with its own bounded 15-minute in-memory cache (100 handles / 200,000 submissions / 4 pending loads), 180-second cold-load timeout, cancel-isolated single-flight, and no database schema changes. Public `GET /api/v1/contests/icpc` reads Codeforces Gym `contest.list?gym=true`, filters `type === "ICPC"`, sorts newest/future first, caps at 50, and caches the list for 1 hour with single-flight and failure backoff.
- Training plans (Milestones 1–3): per-user active weekly plan generated deterministically from the latest completed analysis, shared 24h bounded Codeforces problemset cache, and 15-minute cached submissions (unsolved only, 5–7 items; high-priority missed-opportunity contest problems then attempted-unsolved including unrated first, weak-tag/rating-band fillers only fill remaining slots, deterministic reasons/tie-break with explicit `origin` labels); auto-created/replaced fire-and-forget after analysis completion (does not hold SSE stream open after `complete`; Vercel server wrapper uses `waitUntil`; failure logged `analysis.training_plan_failed`, analysis unaffected); plan summary reuses report AI recommendation interpretations with deterministic fallback (no new AI call); archived plans retained for history; `GET /api/v1/training/plan`, `POST /api/v1/training/plan/regenerate` (refetches submissions once via raw Codeforces client, bypassing the 15-minute cache; problemset still shared; 120s timeout → `504 CODEFORCES_TIMEOUT`), `POST /api/v1/training/plan/next-week` (one-click rollover: archives old plan and generates the current week with the same auth/rate limit/response shape as regenerate), `POST /api/v1/training/plan/sync` (auto-detects accepted submissions after plan creation via cached Codeforces submissions; marks only matching pending items done at earliest accepted time; skipped/done unchanged; updates `lastSyncedAt`; idempotent; no-op 200 when no active plan; 120s timeout → `504 CODEFORCES_TIMEOUT`), `PATCH /api/v1/training/items/:itemId`; dedicated write limits (`training-item-write` 60/hour/user + 120/hour/IP for item PATCH, `training-sync-write` 10/hour/user + 20/hour/IP for sync, `training-plan-write` 3/hour/user + 6/hour/IP for regenerate/next-week); weekly digest and generation jobs run from `/api/cron/recover`, server timer, and request lazy drain.
- PostgreSQL transactions, session storage, request validation, CSRF defenses, endpoint-specific rate limits (optional shared Redis store via `REDIS_URL` with 2s connect/500ms command timeout, 30s failure circuit breaker, and memory fallback), W3C traceparent distributed tracing (Codeforces, Gemini via SDK `httpOptions`, and OpenAI-compatible BYOK outbound propagation; key validation propagates trace headers), and automated deploy/startup/runtime migrations.
- Codeforces traffic uses separate bounded request gates: analysis (2s interval, queue 8, wait 20s), training (2s, queue 8, wait 20s), problemset (2s, queue 4, wait 15s), and contests (2s, queue 16, wait 30s), with default `IntervalRequestGate` queue depth 16 / max wait 30s.
- Residual hardening: BYOK/custom AI production fetches validate public DNS addresses and pin them for the actual connection with an `undici` Agent dispatcher (preserving TLS SNI/Host, manual redirect rejection, IPv4/IPv6 checks); analysis processing renews its 5-minute lease every 60s; transient `CODEFORCES_BUSY` errors retry up to 3 attempts with abort-aware exponential backoff; Vercel daily cron `/api/cron/recover` triggers stale-analysis recovery (Hobby plan is daily-only) while per-request lazy recovery remains active.

## Technology

Node.js, Express, TypeScript, PostgreSQL (`pg`), Zod, `express-session`, `connect-pg-simple`, bcrypt, Node.js crypto, Nodemailer, `google-auth-library`, `@google/genai`, dotenv, Jest, Supertest, fast-check, and StrykerJS.

## Prerequisites

- Node.js 22 LTS or later and npm.
- PostgreSQL 15 or later and the `psql` client.
- SMTP credentials, Google OAuth credentials, and a Google GenAI API key for the complete application.

## Installation

```sh
npm install
cp .env.example .env
# Set the local secrets and service credentials in .env.
```

Do not commit `.env`. Environment variables are validated when the server starts.

| Variable                                                                                                                                  | Purpose                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`, `PORT`                                                                                                                        | Runtime environment and HTTP port                                                                                                                                                                                                                                                                                          |
| `DATABASE_URL`                                                                                                                            | PostgreSQL connection string                                                                                                                                                                                                                                                                                               |
| `SESSION_SECRET`, `TOKEN_HMAC_SECRET`                                                                                                     | Session signing and keyed verification/reset token protection                                                                                                                                                                                                                                                              |
| `BCRYPT_ROUNDS`                                                                                                                           | bcrypt work factor; defaults to 12                                                                                                                                                                                                                                                                                         |
| `FRONTEND_URL`, `CORS_ORIGINS`, `SESSION_COOKIE_SAME_SITE`, `TRUST_PROXY_HOPS`                                                            | Primary browser origin (OAuth redirects), optional comma-separated extra CORS/CSRF origins (e.g. `http://localhost:3001` for local frontend against deployed API), cookie policy, and trusted proxy hop count                                                                                                              |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`                                                                           | SMTP delivery                                                                                                                                                                                                                                                                                                              |
| `MAIL_PROVIDER_ORDER`, `MAIL_FROM`, `AGENTBOXD_API_KEY`, `AGENTBOXD_INBOX_ID`, `AGENTBOXD_BASE_URL`, `RESEND_API_KEY`, `SENDGRID_API_KEY` | Optional multi-provider mail chain (default order `agentboxd,resend,sendgrid,smtp`; only fully configured providers used; Agentboxd needs API key + inbox id; HTTP providers time out after 8s and fall back immediately; SMTP remains required fallback; `/readyz` reports active provider availability)                  |
| `GOOGLE_GENAI_API_KEY`, `GOOGLE_GENAI_MODEL`, `GEMINI_DAILY_REQUEST_BUDGET`, `GEMINI_PER_USER_DAILY_BUDGET`                               | Gemini credentials, selected model, shared server-wide daily Gemini **section-request** budget (default 1000), and optional per-account daily section-request budget (positive int, default 50 ≈ 10 full analyses at 5 sections each, capped by global)                                                                    |
| `BYOK_ENCRYPTION_KEY`                                                                                                                     | Base64 encoded 32-byte key for encrypting user AI provider keys at rest; optional `BYOK_ENCRYPTION_KEY_PREVIOUS` and `BYOK_ENCRYPTION_KEYS` JSON map (positive integer versions -> base64 32-byte keys, validated at boot) for rotation (placeholders rejected in production)                                              |
| `METRICS_TOKEN`                                                                                                                           | Optional bearer token protecting `/metrics` in production (min 32 chars when set; placeholder values rejected in production)                                                                                                                                                                                               |
| `CRON_SECRET`                                                                                                                             | Optional secret protecting `/api/cron/recover`; endpoint fails closed with `401` when unset (min 32 chars when set; placeholder values rejected)                                                                                                                                                                           |
| `RUN_RUNTIME_MIGRATIONS`                                                                                                                  | Boolean; unset defaults true locally/non-Vercel and false (assert-only) on Vercel; Vercel production is always assert-only (even if true, to avoid runtime DDL); preview may opt in explicitly; when false `api/index.ts` verifies expected migrations/checksums read-only and fails closed with `500` if schema is behind |
| `RUN_BACKGROUND_MAINTENANCE`                                                                                                              | Boolean; unset defaults true for production/local and false for Vercel preview/development; independent of runtime migrations (explicit override always wins)                                                                                                                                                              |
| `UPLOAD_DIR`                                                                                                                              | Local avatar fallback directory (dev/test; production uses PostgreSQL `avatar_files`, default `uploads`, gitignored)                                                                                                                                                                                                       |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URL`                                                       | Google OAuth client and exact callback URL                                                                                                                                                                                                                                                                                 |
| `INITIAL_ADMIN_EMAIL`                                                                                                                     | Optional email of an active verified user to promote to admin while no active admin exists (startup on non-Vercel and all `/api/v1` request bootstrap; empty = disabled)                                                                                                                                                   |
| `REDIS_URL`                                                                                                                               | Optional `redis:`/`rediss:` URL for shared rate-limit counters across instances (2s connect/500ms command timeout, 30s failure circuit breaker, memory fallback when unset/unavailable)                                                                                                                                    |

## Database setup

Create a PostgreSQL database and set `DATABASE_URL` in `.env`, then apply all numbered migrations:

```sh
createdb codeforces_ai_analyzer # only if the database does not already exist
npm run db:seed
npm run dev
```

`db:seed` applies pending SQL migrations in filename order, records them in `schema_migrations`, and runs them in a transaction. It is safe to rerun; `npm run db:migrate` is an alias. Migration 001 creates the application and PostgreSQL session tables; migration 002 enables Google OAuth persistence; migration 004 adds account/sharing/mail-outbox schema; migration 005 adds durable Gemini daily usage tracking; migration 006 adds BYOK AI settings; migration 007 adds account profile/settings, sessions tracking, and audit events; migration 008 expands audit event types; migration 009 adds global `users.role` (`user|admin|coach`), `coach_students` links, and `admin_audit_events`; migration 010 normalizes admin audit timestamps to milliseconds, sets the millisecond default, and recreates the created_at cursor index for raw `(created_at DESC, id DESC)` reads; migration 011 adds nullable `analyses.selection` (`jsonb`) for scoped analysis selection; migration 012 adds `users.deactivated_by_admin`; migration 013 creates `demo_accounts` only (no plaintext demo seed rows; `scripts/rbac-demo.ts` inserts demo rows explicitly outside production); migration 014 adds email-OTP two-factor authentication (`users.two_factor_enabled`, `two_factor`/`two_factor_setup` verification purposes, two-factor audit events); migration 015 adds a session `userId` expression index, analysis processing leases (`lease_owner`/`lease_expires_at`), `mail_outbox.claimed_at` claim leases, and the persisted single-use `two_factor_challenges` table; migration 016 adds training plans (`training_plans`, `training_plan_items`); migration 017 adds nullable `training_plans.last_synced_at` for auto-detect sync; migration 018 adds ops progress fencing; migration 019 adds AI daily usage; migration 020 adds BYOK audit/security; migration 021 adds performance indexes; migration 022 adds training loop security tables; migration 023 adds `data_exported` auth event, verification password-clear policy, and password-cleared reason; migration 024 adds the avatar processed marker; migration 026/027 add partial/expression analysis indexes with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`; migration 028 adds 90-day share expiry (`expires_at`) and `token_hash`; migration 029 backfills `clear_password_on_confirm=true` on pending unverified email/password verification rows; migration 031 fences training generation claims; migration 032 replaces plaintext share tokens with AES-256-GCM `token_ciphertext` and a unique `token_hash` index; migration 034 adds pending signup-passwords until verification; migration 035 adds progressive failed-login lockout counters; migration 036 renames `demo_accounts.password` to `password_hash`; migration 037 restores a nullable backward-compatible legacy share `token` column for rollout/rollback. Numbering gaps 025/030 and legacy production orphan rows are documented in [docs/MIGRATIONS.md](docs/MIGRATIONS.md). The migration runner stores/verifies SHA-256 checksums in `schema_migrations.checksum`, fails on drift, warns (without failing deploys) for applied filenames missing from the repository, and uses dedicated session timeouts. `vercel.json` `buildCommand` is `npm run build` only (no migrations); production migrations run through the manually dispatched, production-environment gated `.github/workflows/migrate.yml` workflow (`npm run db:migrate`) or the documented explicit command, and the handler `includeFiles` bundles `src`/`dist` migrations. Non-Vercel server startup runs them before boot, and `api/index.ts` defaults to read-only assert-only schema verification on Vercel; Vercel production never runs runtime DDL even when `RUN_RUNTIME_MIGRATIONS=true` (failure returns the standard `500 DATABASE_MIGRATION_FAILED` error envelope with CORS headers); preview deployments can opt in explicitly against their separate preview database; background maintenance is controlled independently by `RUN_BACKGROUND_MAINTENANCE`. The loader tries module-relative and cwd `src`/`dist` migration directories, skipping empty/missing ones independent of process cwd. Configure `GOOGLE_OAUTH_REDIRECT_URL` to the exact callback URL registered with Google, such as `http://localhost:8000/api/v1/auth/google/callback` for local development.

## Vercel demo deployment

- API: <https://upsolve-backend.vercel.app>
- Frontend: <https://upsolve-front-end.vercel.app>
- The project is linked to `ahmadabdallahh/upsolve-backend` on Vercel; pushes to `main` auto-deploy.
- `api/index.ts` exports the Express app as a serverless handler, with lazy runtime database migration and mail-outbox processing, stale-analysis recovery, due daily cleanup, and fire-and-forget training plan generation scheduled through `waitUntil`; `vercel.json` rewrites all paths to it, sets `maxDuration: 300` (requires Vercel Pro/Enterprise; Hobby clamps to 60s) with a 180-second analysis deadline leaving 120 seconds for persistence/notification. On Hobby, analyses are cut at 60s and complete via stale-lease recovery; run on a plan allowing 300s for the full in-request pipeline, includes migration files in the function bundle, and configures a daily Vercel cron for `GET /api/cron/recover` (Hobby plan allows daily schedules; stale analyses otherwise recover lazily on the next API request).
- Production uses the managed Supabase PostgreSQL pooler, `NODE_ENV=production`, `SESSION_COOKIE_SAME_SITE=none`, and `TRUST_PROXY_HOPS=1`; avatar bytes are stored in PostgreSQL `avatar_files` so they survive serverless instance changes (`UPLOAD_DIR` is only a local fallback).

## Development commands

```sh
npm run dev           # Start the TypeScript server with reload
npm run db:seed       # Apply pending PostgreSQL migrations
npm run lint          # Run ESLint over src, api, and scripts
npm run format        # Format with Prettier
npm run format:check  # Verify formatting (CI gate)
npm run typecheck     # Type-check src, api, scripts, and tests without emitting (includes api/scripts)
npm run build         # Compile src to dist/ and copy migrations cross-platform (scripts/build.cjs)
npm start             # Run the compiled server (production tsconfig emits only src with node types)
npm test              # Run Jest (works without .env via jest.setup-env.cjs)
npm run test:unit     # Run unit tests without integration HTTP suites
npm run test:coverage # Run Jest with coverage thresholds (lines 85, statements 80, functions 80, branches 65)
npm run test:db       # Run real PostgreSQL persistence tests (PG_TEST_DATABASE_URL or DATABASE_URL)
npm run e2e:backend   # Boot the backend against a migrated/seeded database for frontend or manual e2e work
npm run test:mutation # Run the configured StrykerJS mutation suite
npm run audit:prod    # Fail on high/critical production dependency advisories
```

### Testing environment and real-database tests

`jest.setup-env.cjs` loads `.env` when present and fills every required variable with a dummy value when missing, so `npm test`, `npm run test:unit`, and `npm run test:coverage` pass in a clean clone with no `.env` file. Tests that inspect specific environment values pass explicit objects to `parseEnv`. Jest coverage collects from `src/**/*.ts` and `api/**/*.ts` (excluding tests and type declarations) and enforces global thresholds.

`npm run test:db` runs `src/tests/db/persistence.test.ts` against a real PostgreSQL database using `PG_TEST_DATABASE_URL` (falling back to `DATABASE_URL`). It applies pending migrations, then verifies migration records, auth account creation/unique constraints/single-use verification, profile persistence and username availability, transaction rollback, and analysis lifecycle/idempotency/ownership/JSONB persistence. The suite skips cleanly when `PG_TEST_DATABASE_URL` is unset, so default `npm test` needs no database. In CI, a disposable PostgreSQL 16 service is provided for this step.

### Backend e2e support

`npm run e2e:backend` (`scripts/e2e-backend.ts`) boots the runtime Express app on `E2E_PORT` or `PORT` and applies pending migrations. **Guards:** it hard-fails if `DATABASE_URL` is non-local (for example a production Supabase URL from `.env`) unless `E2E_ALLOW_REMOTE_DB=true` is set explicitly. Demo seeding is opt-in: only `E2E_SEED_DEMO=true` seeds the demo `admin`/`coach`/`user` accounts; each seeding run generates a random one-time password (or uses `E2E_DEMO_PASSWORD`, minimum 12 characters), stores only its bcrypt hash in `demo_accounts.password_hash`, and prints the plaintext only when `E2E_PRINT_DEMO_PASSWORD=true` (otherwise redacted). It uses `.env`/environment values when available and the same dummy defaults as Jest otherwise. Use it as the backend target for frontend e2e runs or manual contract checks; it stops cleanly on `SIGINT`/`SIGTERM`. Clean stale known demo rows with `npm run e2e:cleanup-demo` (same non-local DB guard; set `E2E_ALLOW_REMOTE_DB=true` only when intentionally cleaning a remote DB). CI includes a boot smoke test against `GET /healthz` on a disposable PostgreSQL service.

`npm install`/`npm ci` configures the pre-commit hook path via the `prepare` script (`.githooks/pre-commit` runs `npm run lint` and `npm run format:check`); run `npm run hooks:install` manually if you used `--ignore-scripts`.

### CI, dependency updates, and mutation baseline

- `.github/workflows/ci.yml` runs on pull requests, pushes to `main`, and `workflow_dispatch`: `npm ci`, lint, `format:check`, typecheck, unit/integration/contract tests, coverage thresholds, real PostgreSQL persistence tests, backend e2e boot smoke, build, production audit (gating), and full `npm audit --audit-level=high` (gating).
- `.github/workflows/migrate.yml` is a manually dispatched, main-only (`refs/heads/main` job guard + assert step) migration job bound to the `production` GitHub Environment (configure required reviewers); it uses `persist-credentials: false`, no npm cache, `npm ci --ignore-scripts`, and runs `npm run db:migrate` against the environment's `DATABASE_URL` secret separately from builds so previews cannot mutate production schema.
- `.github/workflows/codeql.yml` runs pinned CodeQL analysis for JavaScript/TypeScript, and `.github/workflows/secret-scan.yml` runs pinned Gitleaks secret scanning on pushes/PRs to `main`.
- `.github/dependabot.yml` opens weekly grouped npm minor/patch updates and grouped GitHub Actions updates. Major upgrades (TypeScript, Jest, Express, ESLint, Prettier, Stryker, and other major bumps) are reviewed manually on a quarterly cadence or when required by a security advisory, because several current moderate dev advisories only clear on major versions.
- `.github/workflows/mutation.yml` runs Stryker nightly and on manual dispatch. The current baseline is 44.97% mutation score (recorded in [docs/TEST_REPORT.md](docs/TEST_REPORT.md)); the nightly job is informational (`continue-on-error`) and uploads a report artifact until the score is ratcheted.

See [docs/API_ENDPOINTS.md](docs/API_ENDPOINTS.md) and [docs/SSE_PROTOCOL.md](docs/SSE_PROTOCOL.md) for the implemented HTTP and streaming contracts. See [TODO.md](TODO.md) for the feature checklist and [docs/SECURITY.md](docs/SECURITY.md) for RBAC alternatives, risks, and readiness details.

## Project structure

```text
src/
  app.ts, server.ts
  config/           Environment and external-client configuration
  database/         SQL migrations
  middlewares/      HTTP boundary and security middleware
  modules/          Auth, users, mail, Codeforces, AI, analysis, contests, training, rbac (admin/coach/roles)
  types/            Express/session augmentation and shared types
  utils/            Small shared utilities
  tests/            Jest unit, integration, contract, and real-database tests
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [User stories](docs/USER_STORIES.md)
- [Account settings & security delivery](docs/ACCOUNT_SETTINGS.md)
- [Contest performance analysis](docs/CONTEST_PERFORMANCE_ANALYSIS.md)
- [API contracts](docs/API_ENDPOINTS.md)
- [Route summary](docs/ROUTES.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [Analysis data contract](docs/ANALYSIS_DATA_CONTRACT.md)
- [AI prompts and outputs](docs/AI_PROMPTS_AND_OUTPUTS.md)
- [SSE protocol](docs/SSE_PROTOCOL.md)
- [Security](docs/SECURITY.md)
- [Development conventions](docs/DEVELOPMENT.md)
- [Test report](docs/TEST_REPORT.md)
- [Secret rotation runbook](docs/SECRET_ROTATION.md)
- [Feature checklist](TODO.md)

## Initial decisions and unresolved items

The project uses a modular monolith, PostgreSQL-backed sessions, cookie sessions, versioned JSON endpoints, durable mail outbox/cleanup jobs, durable Gemini daily quota, health/metrics endpoints, and one POST-based SSE endpoint. Authenticated sessions and the non-rolling `cfai.sid` session cookie both expire after seven days. Production still requires SMTP delivery operations, executing external key rotation ([SECRET_ROTATION.md](docs/SECRET_ROTATION.md)), and deployment topology decisions. The dedicated aggressive testing phase is separate; `npm test` is not a production-readiness certification. See [ARCHITECTURE.md](docs/ARCHITECTURE.md) and [SECURITY.md](docs/SECURITY.md).
