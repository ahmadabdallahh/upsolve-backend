# Database schema

The initial migration is `src/database/migrations/001_initial_schema.sql`. PostgreSQL is the source of truth for identity, verification state, analysis ownership, analysis lifecycle constraints, and session persistence.

## Relationships

```text
users 1 ─── * email_verifications
users 1 ─── * analyses
users 1 ─── * oauth_accounts
users 1 ─── 0..1 user_preferences
users 1 ─── * user_sessions (also references session.sid)
users 1 ─── * auth_events
users 1 ─── * coach_students (as coach and as student; link creator is nullable SET NULL)
users 1 ─── * admin_audit_events (as actor/target; nullable SET NULL)
users 1 ─── * two_factor_challenges (login challenge jti; cascade)
users 1 ─── * training_plans (one active plan per user partial unique index; analyses.analysis_id SET NULL)
training_plans 1 ─── * training_plan_items (cascade)
session (independent connect-pg-simple store; user identity is in sess JSON)
```

Most user-owned tables use `ON DELETE CASCADE`; `auth_events.user_id` uses `ON DELETE SET NULL` so deletion events survive. Session rows do not have a relational user foreign key; account/session cleanup is performed by the account lifecycle service using the serialized session identity, and `user_sessions` metadata cascades from `session.sid`.

## Tables

### `users`

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `username` | `varchar(32)` | Not null, unique, canonical lowercase, 3–32 chars `[a-z0-9_]+` |
| `email` | `varchar(254)` | Not null, canonical lowercase; unique index on `lower(email)` |
| `password_hash` | `varchar(60)` | Nullable for Google-only accounts; bcrypt hash when present |
| `is_verified` | `boolean` | Not null, default false |
| `created_at` | `timestamptz` | Not null, default `now()` |
| `updated_at` | `timestamptz` | Not null, default `now()` |
| `display_name` | `varchar(80)` | Nullable (migration 007) |
| `bio` | `varchar(500)` | Nullable (migration 007) |
| `links` | `jsonb` | Not null default `{}`; object check (migration 007) |
| `avatar_key` | `text` | Nullable; `avatar_files` storage key (DB-backed `bytea`, migration 015), max 160 chars (migration 007) |
| `deactivated_at` | `timestamptz` | Nullable soft-deactivation marker (migration 007) |
| `deactivated_by_admin` | `boolean` | Not null default false; true only when admin-deactivated, blocks Google auto-reactivation (migration 012) |
| `two_factor_enabled` | `boolean` | Not null default false; email-OTP 2FA flag (migration 014) |
| `role` | `text` | Not null default `'user'`; check `role IN ('user','admin','coach')` (migration 009) |
| `pending_password_hash` | `varchar(60)` | Nullable; signup password promoted to `password_hash` only on email confirmation (migration 034) |
| `failed_login_attempts` | `integer` | Not null default 0; progressive login lockout counter (migration 035) |
| `locked_until` | `timestamptz` | Nullable; current failed-login lockout expiry (migration 035) |

Indexes: unique username constraint; unique functional index `users_email_unique_idx` on `lower(email)` (email lookups use `lower(email) = lower($n)`); `users_role_idx` on `(role)` (migration 009); migration 021 adds `users_created_at_idx` on `(created_at DESC, id DESC)` for raw admin keyset pagination and lower-column prefix indexes on `username`, `codeforces_handle`, and `display_name` for admin prefix search.

Migration 002 makes `password_hash` nullable for Google-only accounts. Local-password login treats a null hash as a generic invalid-credentials result.

### `email_verifications`

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `user_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `code_hash` | `char(64)` | Not null; lowercase hex HMAC-SHA-256, never raw code/token |
| `purpose` | `text` | Not null, check in `email_verification`, `password_reset`, `email_change`, `two_factor`, `two_factor_setup` (migration 004/014) |
| `expires_at` | `timestamptz` | Not null |
| `consumed_at` | `timestamptz` | Nullable; set once on successful use |
| `attempts` | `smallint` | Not null, default 0, check 0–5 |
| `created_at` | `timestamptz` | Not null, default `now()` |

Indexes: partial verification lookup `(user_id, purpose, created_at DESC) WHERE consumed_at IS NULL`; partial expiry cleanup `(expires_at) WHERE consumed_at IS NULL`. Application checks expiry and attempt limit, and consumes/ increments attempts in a transaction.

### `analyses`

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `user_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `codeforces_username` | `varchar(24)` | Not null |
| `status` | `text` | Not null, check `pending`, `processing`, `completed`, `failed`, `cancelled` |
| `full_content` | `jsonb` | Nullable; required exactly when status is `completed` |
| `error_code` | `text` | Nullable; required for `failed`, absent for other states |
| `started_at` | `timestamptz` | Nullable while pending; required after processing starts |
| `completed_at` | `timestamptz` | Nullable; required only for completed reports |
| `created_at` | `timestamptz` | Not null, default `now()` |
| `idempotency_key` | `varchar(128)` | Nullable; optional client key unique per user |
| `lease_owner` | `uuid` | Nullable (migration 015); processing runtime owner ID; cleared on completion/failure/cancellation |
| `lease_expires_at` | `timestamptz` | Nullable (migration 015); 5-minute default processing lease expiry; stale `pending`/`processing` rows with null/expired lease are claimed under `FOR UPDATE SKIP LOCKED` and resumed with bounded concurrency 4 |
| `selection` | `jsonb` | Nullable (migration 011); normalized `{contestIds:number[]}` or `{dateRange:{from,to}}`; null for full history |

Other migration 015 tables/columns: `mail_outbox.claimed_at timestamptz NULL` (atomic outbox claim lease, cleared on success/retry/failure, stale claims older than 10 minutes reclaimable) and `two_factor_challenges(jti uuid PK, user_id uuid NOT NULL FK users ON DELETE CASCADE, email varchar(254), expires_at timestamptz, consumed_at timestamptz NULL, created_at timestamptz default now())` with index on `(user_id)` (login 2FA challenge rows; verify atomically consumes only unconsumed/unexpired rows, resend requires active row). Migration 018 adds `two_factor_challenges_expires_idx` on `(expires_at)`, `analyses.section_checkpoint jsonb NULL` for AI section resume/checkpointing (cleared on completion, copied on retry), and `mail_outbox.claim_token uuid NULL` for claim fencing so stale delivery updates cannot overwrite a reclaimed row.

Checks enforce: `completed` has non-null report, start and completion times; non-completed statuses have null `full_content` and `completed_at`; `failed` has an error code and other statuses do not; pending has null `started_at`, and processing/terminal states have non-null `started_at`. Indexes: `analyses_user_history_idx` on `(user_id, created_at DESC, id DESC)`; partial unique index `analyses_user_idempotency_key_unique_idx` on `(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL` (migration 003); migration 021 adds `analyses_created_at_idx` on `(created_at DESC, id DESC)` and `analyses_status_created_at_idx` on `(status, created_at DESC, id DESC)` for raw admin list keyset cursors.

`full_content` follows the complete strict JSON contract in `ANALYSIS_DATA_CONTRACT.md`. JSONB is used for the versioned report payload, not for core identity, ownership, or lifecycle fields. `selection` stores the normalized scoped-analysis selection and is `NULL` for full-history/legacy rows; retry copies the original selection. Scoped completed reports also include `metadata.selection` inside `full_content`; legacy reports omit it. Migration 015 adds processing lease columns `lease_owner` and `lease_expires_at`; lease state is operational (not part of `AnalysisRecord` projections) and is cleared on terminal transitions. Stale-candidate queries use `status IN ('pending','processing') AND (lease_expires_at IS NULL OR lease_expires_at < NOW())` with `FOR UPDATE SKIP LOCKED`.

### `training_plans`

Created by migration `016_training_plans.sql`; `last_synced_at` added by migration `017_training_sync.sql`.

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key |
| `user_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `analysis_id` | `uuid` | Nullable, FK to `analyses(id)` with `ON DELETE SET NULL` |
| `handle` | `varchar(24)` | Not null |
| `status` | `text` | Not null, check `active` or `archived` |
| `week_start` | `date` | Not null; Monday of the plan week in UTC |
| `summary` | `text` | Not null |
| `created_at` | `timestamptz` | Not null, default `now()` |
| `archived_at` | `timestamptz` | Nullable |
| `last_synced_at` | `timestamptz` | Nullable (migration 017); last auto-detect sync time, set to `NOW()` by `markSynced` for the active plan |

Indexes: partial unique index enforcing one active plan per user; index on `(user_id, created_at)`. Archiving the previous active plan retains it as history (`status='archived'`, `archived_at` set). Deleting the linked analysis sets `analysis_id` null; deleting the user cascades plans.

### `training_plan_items`

Created by migration `016_training_plans.sql`.

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key |
| `plan_id` | `uuid` | Not null, FK to `training_plans(id)` with `ON DELETE CASCADE` |
| `position` | `integer` | Not null |
| `problem_identity` | `text` | Not null |
| `contest_id` | `integer` | Not null |
| `problem_index` | `text` | Not null |
| `title` | `text` | Not null |
| `rating` | `integer` | Nullable |
| `tags` | `text[]` | Not null |
| `reason` | `text` | Not null |
| `status` | `text` | Not null, check `pending`, `done`, `skipped` |
| `completed_at` | `timestamptz` | Nullable |
| `skipped_at` | `timestamptz` | Nullable |
| `created_at` | `timestamptz` | Not null, default `now()` |

Constraints/indexes: unique `(plan_id, problem_identity)`; index `(plan_id, status)`. Problem links use `https://codeforces.com/contest/{contest_id}/problem/{problem_index}`.

### `session`

This table uses the default schema expected by `connect-pg-simple`; table creation is managed by the migration (`createTableIfMissing: false` in runtime configuration).

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `sid` | `varchar` | Primary key |
| `sess` | `json` | Not null |
| `expire` | `timestamp(6)` | Not null |

Index: `session_expire_idx` on `expire`; migration 015 adds `session_user_id_idx` on `((sess->>'userId'))` for user session revocation. The store removes expired rows; successful logout and password reset explicitly revoke applicable sessions.

### `oauth_accounts`

Created by migration 002.

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `user_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `provider` | `text` | Not null, check currently permits only `google` |
| `provider_subject` | `text` | Not null; Google OIDC `sub`, never an access/refresh token |
| `created_at` | `timestamptz` | Not null, default `now()` |

Constraints/indexes: unique `(provider, provider_subject)` and unique `(user_id, provider)`; the former prevents one Google identity being attached to multiple users, the latter permits one Google account per local user. No Google access or refresh tokens are persisted.

### `coach_students`

Created by migration 009.

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `coach_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `student_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `created_by` | `uuid` | Nullable, FK to `users(id)` with `ON DELETE SET NULL` |
| `created_at` | `timestamptz` | Not null default `now()` |

Constraints/indexes: composite primary key `(coach_id, student_id)` (also serves coach lookup); check `coach_students_distinct_users` (`coach_id <> student_id`); index `coach_students_student_id_idx` on `(student_id)`. Links persist through role/deactivation changes; admin link listing shows all stored links with an `eligible` flag, while coach lists exclude ineligible students. Coach access requires current eligibility (active verified `coach` + active verified `user`) at read time; student-side ineligibility/unassigned returns hidden `404 NOT_FOUND` to an eligible coach, while coach-side ineligibility fails the role guard with `403 FORBIDDEN` (missing coach row `401 AUTH_REQUIRED`). Deleting either user cascades the link; deleting the creating admin leaves the link with `created_by` null. Admin assign and unassign both lock the two user rows in `ORDER BY id ... FOR UPDATE` order before mutating the link so they serialize. Routes and audit semantics are canonical in [API_ENDPOINTS.md](API_ENDPOINTS.md), [ROUTES.md](ROUTES.md), and [SECURITY.md](SECURITY.md).

### `admin_audit_events`

Created by migration 009.

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `actor_user_id` | `uuid` | Nullable, FK to `users(id)` with `ON DELETE SET NULL` |
| `target_user_id` | `uuid` | Nullable, FK to `users(id)` with `ON DELETE SET NULL` |
| `action` | `text` | Not null, check in `admin_bootstrapped`, `role_changed`, `user_deactivated`, `user_reactivated`, `user_sessions_revoked`, `coach_link_assigned`, `coach_link_unassigned` |
| `metadata` | `jsonb` | Not null default `{}`; includes actor/target identity snapshots `{id,username,email}` plus action fields (migration 010 normalizes timestamps; snapshots persist after user deletion) |
| `ip` | `text` | Nullable |
| `user_agent` | `text` | Nullable |
| `created_at` | `timestamptz` | Not null default `date_trunc('milliseconds', now())` after migration 010 |

Indexes: `admin_audit_events_created_idx` on `(created_at DESC, id DESC)` (raw column, no expression); `admin_audit_events_actor_idx` on `(actor_user_id, created_at DESC)`; `admin_audit_events_target_idx` on `(target_user_id, created_at DESC)`. Cursor queries compare raw `(created_at, id)` against the created index; migration 010 normalizes existing `created_at` values to millisecond precision, sets the millisecond default, and recreates `admin_audit_events_created_idx` to match `(created_at DESC, id DESC)`. Rows are append-only in application usage and retained for 365 days by daily cleanup; actor/target FK columns become null and metadata email/username snapshots are scrubbed when a user is deleted (`ON DELETE SET NULL` plus account-deletion scrub), while the remaining actor/target ids preserve attribution. State-changing admin mutations only add rows (no-op mutations add none); both coach-link events target the student; bootstrap has actor `null` and target = promoted user with `{email}` metadata. Request `user_agent` is truncated to 512 chars by the application before insert. Admin audit contract: [API_ENDPOINTS.md](API_ENDPOINTS.md), [ROUTES.md](ROUTES.md), [SECURITY.md](SECURITY.md).

## Transaction conventions

Use explicit PostgreSQL transactions for multi-step changes: user + verification issuance, verification attempt/consume, password reset + session revocation, analysis state changes, and final report persistence. Never span a transaction across SMTP, Codeforces, or Gemini network calls. Repositories accept a `PoolClient` when participating in a caller-owned transaction.

## Migration order and operation

Migration 001 creates local-auth, analysis, and session tables. Migration numbering gap 025/030 and legacy orphan rows are documented in [MIGRATIONS.md](MIGRATIONS.md). Migration 002 makes the local password nullable and creates `oauth_accounts`. Migration 003 adds optional analysis `idempotency_key` and its partial unique index. Migration 004 adds profile `codeforces_handle`/`pending_email`, extends verification purpose with `email_change`, adds `retried_from_analysis_id` to analyses, and creates `analysis_shares` and `mail_outbox`. Migration 005 creates `gemini_daily_usage` for durable per-day Gemini request quota tracking. Migration 006 creates `user_ai_credentials` and saves `ai_provider`/`ai_model` on users. Migration 007 adds profile/avatar/deactivation columns, `user_preferences`, `user_sessions`, and `auth_events`. Migration 008 expands the `auth_events.event` check with `password_reset`, `google_linked`, and `google_unlinked`. Migration 009 adds `users.role` with check/index and creates `coach_students` and `admin_audit_events`. Migration 010 normalizes existing `admin_audit_events.created_at` to millisecond precision, changes its default to `date_trunc('milliseconds', now())`, and recreates `admin_audit_events_created_idx` to match the raw `(created_at DESC, id DESC)` cursor query. Migration 011 adds nullable `analyses.selection` (`jsonb`) for scoped analysis selection. Migration 012 adds `users.deactivated_by_admin` (with check that it requires `deactivated_at`) so admin deactivation blocks Google-only auto-reactivation. Migration 013 creates `demo_accounts` only (no plaintext demo seed rows); `scripts/rbac-demo.ts` explicitly seeds demo rows into the table outside production before upserting matching `users` rows. Migration 014 adds `users.two_factor_enabled`, extends email verification purposes with `two_factor`/`two_factor_setup`, and extends auth event types with `two_factor_enabled`/`two_factor_disabled`. Migration 015 adds `session_user_id_idx` on `session ((sess->>'userId'))`, `analyses.lease_owner`/`lease_expires_at`, `mail_outbox.claimed_at`, `two_factor_challenges` with its `user_id` index, and `avatar_files(key text PRIMARY KEY, bytes bytea NOT NULL, content_type text NOT NULL, created_at timestamptz DEFAULT now())` for durable avatar bytes. Migration 016 creates `training_plans` and `training_plan_items` (one active plan per user partial unique index; archived plans retained; unique `(plan_id, problem_identity)`). Migration 017 adds nullable `training_plans.last_synced_at` (`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) for auto-detect sync. Migration 018 adds the `two_factor_challenges.expires_at` cleanup/lookup index, `analyses.section_checkpoint`, and `mail_outbox.claim_token`. Migration 022 adds `training_plan_items.origin` (`missed_contest|attempted_unsolved|weak_tag`), `training_generation_jobs` (persisted hook markers with attempts/next_attempt_at/claim fields), `training_generation_leases` (cross-instance generation token lease), `training_weekly_digests` (per user/week dedupe), and training/unverified cleanup indexes; the migration runner supports `CREATE INDEX CONCURRENTLY` by running those migrations outside a transaction under a session advisory lock. Migration 023 adds `data_exported` to `auth_events.event`, adds `email_verifications.clear_password_on_confirm` (default `false`), and adds `users.password_cleared_reason` (`google_claim|email_verification_claim` or null); migration 024 adds `avatar_files.processed boolean NOT NULL DEFAULT false` for lazy legacy avatar re-encoding; migration 026/027 convert the new analysis indexes to `CREATE INDEX CONCURRENTLY IF NOT EXISTS`; migration 028 adds share `expires_at`/`token_hash`; migration 029 backfills `email_verifications.clear_password_on_confirm=true` for pending unverified email/password rows; migration 031 ensures `training_generation_jobs.claim_token` exists and adds a partial index on non-null claim tokens for fencing; migration 032 deletes legacy plaintext share rows, adds `analysis_shares.token_ciphertext NOT NULL`, drops the plaintext `token` column, makes `token_hash` NOT NULL, and adds a unique index `analysis_shares_token_hash_uidx` on `token_hash`; migration 037 restores a nullable legacy `token` column and relaxes the new columns to nullable for deploy/rollback compatibility (see [MIGRATIONS.md](MIGRATIONS.md)). The migration runner records SHA-256 checksums in `schema_migrations.checksum` (added idempotently), verifies applied checksums and fails on drift, and applies migrations with dedicated session timeouts. Migration 021 adds performance indexes for admin raw-timestamp keyset cursors and prefix search: `users_created_at_idx (created_at DESC, id DESC)`, `analyses_created_at_idx (created_at DESC, id DESC)`, `analyses_status_created_at_idx (status, created_at DESC, id DESC)`, plus `lower(username)`, `lower(codeforces_handle)`, and `lower(display_name)` indexes on `users`. Admin users/analyses/audit queries use raw `(created_at, id)` ordering and compare cursors against those indexes with no `date_trunc`; cursors carry a filter-set hash and mismatch returns `422 VALIDATION_ERROR`. Run `npm run db:seed` after configuring `DATABASE_URL`; it applies pending `NNN_name.sql` files in order in a transaction and records each filename in `schema_migrations`. `vercel.json` `buildCommand` is `npm run build` only (no migrations); production migrations run via the manually dispatched `.github/workflows/migrate.yml` workflow (`environment: production`) or an explicit `npm run db:migrate`, while non-Vercel server startup and a lazy once-per-runtime migration in `api/index.ts` (advisory-locked, safe to rerun; production runtime only) remain as safety nets. The migration loader tries module-relative `migrations` plus cwd `src`/`dist` candidates, skipping empty/missing directories so it works independent of process cwd. Future migrations must be numbered, ordered, and reviewed against these contracts.

## Deletion and retention

Deleting a user cascades verification tokens, OAuth links, analyses, shares, training plans (and their items), `coach_students` links (where the user is either coach or student), `two_factor_challenges`, and cascades/nullifies session-related rows; `admin_audit_events` actor/target refs and `coach_students.created_by` use `ON DELETE SET NULL` so audit history and remaining links survive. `training_plans.analysis_id` uses `ON DELETE SET NULL` so plans survive analysis cleanup. `DELETE /api/v1/users/me` also deletes serialized session rows, clears `auth_events` user/IP/user-agent PII, scrubs the deleted user's email/username from `admin_audit_events` metadata and clears its actor/target references and IP/user-agent, and purges `mail_outbox` rows matching the user's email in the same transaction. Automated cleanup runs at most once per 24h (`cleanupIfDue`) and removes already-expired verification rows and session rows (`expires_at`/`expire` before now), terminal analyses (`completed`, `failed`, `cancelled`) older than 30 days by `COALESCE(completed_at, created_at)`, `gemini_daily_usage` older than 30 days, terminal `mail_outbox` (`sent`/`failed`) older than 30 days by `COALESCE(sent_at, created_at)` in batches of 1,000 (max 10 batches), `auth_events` older than 90 days and `admin_audit_events` older than 365 days in batches of 1,000 (max 10 batches), and `two_factor_challenges` whose `expires_at < now()` or whose `consumed_at` is older than the 30-day analysis retention cutoff (batched 1,000, max 10). Cleanup does not delete `coach_students`.

### Migration 004 additions

- `users.codeforces_handle` (`varchar(24)`, nullable, handle-format check) stores the default Codeforces handle.
- `users.pending_email` (`varchar(254)`, nullable, lowercase check) holds an unconfirmed new email; `email_verifications.purpose` now permits `email_change`.
- `analyses.retried_from_analysis_id` (`uuid`, nullable FK to `analyses(id)` with `ON DELETE SET NULL`) links a retried analysis to its failed/cancelled original.
- `analysis_shares(analysis_id uuid PK FK CASCADE, token_ciphertext text NOT NULL, token_hash text NOT NULL UNIQUE, created_at timestamptz, expires_at timestamptz NOT NULL DEFAULT now() + 90 days)` stores revocable share tokens; migration 028 added expiry/hash, and migration 032 replaced the legacy plaintext `token` column with AES-256-GCM `token_ciphertext` (key derived from `TOKEN_HMAC_SECRET`) plus unique index `analysis_shares_token_hash_uidx` so lookups use SHA-256 hash and owner reads decrypt the token. Public lookup requires `expires_at > now()` and non-deactivated owner; legacy plaintext rows are deleted by migration 032 (prod had 0 rows).
- `mail_outbox(id uuid PK, recipient, subject, body, headers jsonb NULL, status pending|sent|failed, attempts, next_attempt_at, last_error, sent_at, created_at)` with partial pending index `(next_attempt_at) WHERE status = 'pending'`; the processor retries up to 5 attempts with exponential backoff capped at 1 hour. Migration 015 adds `claimed_at timestamptz NULL`; migration 018 adds `claim_token uuid NULL`; migration 033 adds nullable `headers jsonb` (object check; passed to nodemailer for `List-Unsubscribe` headers). Processing atomically sets `claimed_at = now()` and a per-batch `claim_token` for claimed rows (`FOR UPDATE SKIP LOCKED`, stale claim older than 10 minutes reclaimable), fences success/retry/failure updates by `claim_token`, clears both after outcome, and clears `body=''` and `headers=NULL` after successful send or terminal failure.

### Migration 005 additions

- `gemini_daily_usage(day date PK, requests integer not null default 0, updated_at timestamptz)` stores durable per-day server-key Gemini section-request counts for `GEMINI_DAILY_REQUEST_BUDGET` (shared server-wide ceiling default 1,000 section requests/day); the adapter increments/checks atomically before each provider call and refunds failed/fallback calls atomically (`GREATEST(requests - 1, 0)`), so restarts and multiple processes share the quota. Migration 019 creates `gemini_user_daily_usage(user_id, day, requests, updated_at)` with a non-negative check; cleanup deletes rows whose `updated_at` is older than the 30-day retention cutoff. `training_generation_jobs.claim_token` fences completion/reschedule updates (attempts increment only on actual failures, not busy/lease contention, and reschedules use `GREATEST(attempts, $3)` so busy/direct retries never reset the existing attempt budget); `training_weekly_digests` dedupes user/week and markers older than 30 days are cleaned up, while digest candidate scans use keyset batches of 500 users and skip users with no active training plan unless created within the last 30 days.

### Migration 006 additions

- `user_ai_credentials(user_id uuid FK CASCADE, provider text, encrypted_key text, key_version smallint, key_last4 varchar(4), base_url text, custom_name varchar(80), custom_models jsonb, status valid|invalid, last_validated_at timestamptz, created_at, updated_at, PRIMARY KEY (user_id, provider))` stores per-user BYOK credentials. Keys are AES-256-GCM encrypted at rest with a per-row random nonce and `BYOK_ENCRYPTION_KEY`; only `key_last4` and optional custom fields are returned to clients. Unique `(user_id, provider)` allows one key per provider, including one custom OpenAI-compatible endpoint.
- `users.ai_provider` and `users.ai_model` store the optional saved default model; deleting the matching active credential resets both to null (server Gemini fallback).

### Migration 007 additions

- `users.display_name`, `users.bio`, `users.links jsonb`, `users.avatar_key`, `users.deactivated_at` support profile identity, avatar storage, and soft deactivation. `links` defaults to an object; `bio` length and `avatar_key` length are checked.
- `user_preferences(user_id uuid PK FK CASCADE, theme text, language text, timezone text, date_format text, default_landing_page text, table_density text, default_analysis_status text, notifications jsonb, updated_at timestamptz)` stores server-side preferences with check constraints for every enum field; absence means defaults. Notification keys are `securityAlerts`, `analysisEmails`, `weeklySummary`, `productUpdates`, `mentions`.
- `user_sessions(sid text PK FK session(sid) ON DELETE CASCADE, user_id uuid FK users(id) ON DELETE CASCADE, ip text, user_agent text, created_at timestamptz default now(), last_seen_at timestamptz default now())` tracks active session metadata; index `(user_id, last_seen_at DESC)`. Deleting a session row cascades its metadata. Session tracking upserts on first sight and updates only when `last_seen_at <= now() - interval '5 minutes'`; the middleware is fire-and-forget before route handlers.
- `auth_events(id uuid PK, user_id uuid nullable FK users(id) ON DELETE SET NULL, event text check enum, ip text, user_agent text, created_at timestamptz default now())` stores security audit events; index `(user_id, created_at DESC, id DESC)`. `ON DELETE SET NULL` preserves `account_deleted` events after user deletion. Migration 008 adds `password_reset`, `google_linked`, and `google_unlinked` to the allowed event check.


### Migration 009 additions

- `users.role` (`text NOT NULL DEFAULT 'user'`, check `user|admin|coach`) with `users_role_idx` on `(role)`; global role model, fixed capabilities.
- `coach_students(coach_id uuid FK users ON DELETE CASCADE, student_id uuid FK users ON DELETE CASCADE, created_by uuid nullable FK users ON DELETE SET NULL, created_at timestamptz default now(), PRIMARY KEY (coach_id, student_id), CHECK (coach_id <> student_id))` with `coach_students_student_id_idx` on `(student_id)`. Admin-managed coach/student links; persisted through role/status changes but access gated by eligibility.
- `admin_audit_events(id uuid PK, actor_user_id uuid nullable FK users ON DELETE SET NULL, target_user_id uuid nullable FK users ON DELETE SET NULL, action text check enum of seven admin actions, metadata jsonb default '{}', ip text, user_agent text, created_at timestamptz default date_trunc('milliseconds', now()))` with created/actor/target indexes (created cursor index recreated by migration 010 to match raw `(created_at DESC, id DESC)`). Stores bootstrap (`admin_bootstrapped`), role changes, deactivation/reactivation/session revocation, and coach-link assign/unassign events. Action metadata includes actor/target `{id,username,email}` snapshots plus action fields: bootstrap `{email}` (actor snapshot null, target promoted user), role change `{fromRole,toRole}`, session revocation `{revokedSessions}`, lifecycle deactivation/reactivation actor/target snapshots, link events `{coachId,studentId}` (target student).
- Migration 010 normalizes `admin_audit_events.created_at` to millisecond precision (`date_trunc('milliseconds', created_at)`), sets the default to `date_trunc('milliseconds', now())`, and recreates the created_at cursor index to match raw `(created_at DESC, id DESC)` queries. Last-admin/audit locking uses `pg_advisory_xact_lock(740001)` on admin role changes/deactivation, bootstrap, and self deactivation/deletion; reactivate, session revocation, and coach-link mutations do not take that lock. Audit rows are append-only and retained for 365 days by cleanup.

### Migration 011 additions

- `analyses.selection jsonb NULL` (migration `011_analysis_selection.sql`) persists the normalized optional selection for scoped analyses: either `{contestIds: number[]}` (1–100 unique positive safe integers, sorted ascending) or `{dateRange:{from:"YYYY-MM-DD",to:"YYYY-MM-DD"}}` (real UTC calendar dates, `from <= to`, inclusive whole UTC days). `NULL` means full history/legacy. No new index or constraint is required; bulk delete removes rows as usual and retries copy the original selection.

### Migration 015 additions

- Migration 015 adds `session_user_id_idx` on `session ((sess->>'userId'))`, `analyses.lease_owner uuid`/`lease_expires_at timestamptz` (5-minute processing leases, cleared on completion/failure/cancel), `mail_outbox.claimed_at timestamptz` (10-minute claim lease with `FOR UPDATE SKIP LOCKED`), `two_factor_challenges` with its `user_id` index, and `avatar_files(key text PRIMARY KEY, bytes bytea NOT NULL, content_type text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())` storing durable avatar bytes (served cross-instance on Vercel). `two_factor_challenges(jti uuid PRIMARY KEY, user_id uuid NOT NULL FK users ON DELETE CASCADE, email varchar(254) NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz NULL, created_at timestamptz NOT NULL DEFAULT now())` persists single-use login 2FA challenge identifiers; verify atomically sets `consumed_at` only when unconsumed and unexpired; resend requires an active row. Outbox sent/terminal-failed rows redact `body` to `''` and clear `claimed_at` and `claim_token`.

### Migration 014 additions

- `users.two_factor_enabled boolean NOT NULL DEFAULT false` enables email-OTP two-factor login and account-setting confirmation flow. `email_verifications.purpose` now permits `two_factor` (login challenge) and `two_factor_setup` (enable confirmation); `auth_events.event` now permits `two_factor_enabled`/`two_factor_disabled`. Existing rows default to disabled.

### Migration 013 additions

- `demo_accounts(role text PRIMARY KEY CHECK (role IN ('admin','coach','user')), username varchar(32) UNIQUE, email varchar(254) UNIQUE, password_hash text, created_at timestamptz DEFAULT now())` stores explicit local/demo credentials used by `scripts/rbac-demo.ts`/`scripts/e2e-backend.ts`. Migration 013 creates only the table (no plaintext seed rows); migration 036 renames `password` to `password_hash`; scripts seed/upsert demo rows with a bcrypt hash in `password_hash` (not plaintext), read role/username/email, and upsert matching `users` rows with the same bcrypt hash. Plaintext runtime password is generated/overridden (`E2E_DEMO_PASSWORD`, min 12 chars) and only printed when `E2E_PRINT_DEMO_PASSWORD=true`. Demo/local use only (`NODE_ENV != production`).

### Migration 016 additions

- `training_plans(id uuid PK, user_id uuid FK users ON DELETE CASCADE, analysis_id uuid FK analyses ON DELETE SET NULL, handle varchar(24), status active|archived, week_start date, summary text, created_at, archived_at, last_synced_at nullable)` with partial unique index enforcing one active plan per user and index on `(user_id, created_at)`; migration 017 adds `last_synced_at` idempotently.
- `training_plan_items(id uuid PK, plan_id uuid FK training_plans ON DELETE CASCADE, position integer, problem_identity, contest_id, problem_index, title, rating nullable, tags text[], reason text, status pending|done|skipped, completed_at, skipped_at, created_at)` with unique `(plan_id, problem_identity)` and index `(plan_id, status)`.

### Migration 017 additions

- `ALTER TABLE training_plans ADD COLUMN IF NOT EXISTS last_synced_at timestamptz` (idempotent). Nullable; set to `NOW()` by `POST /api/v1/training/plan/sync` / `markSynced` for the active plan even when no items match. Sync updates only `training_plan_items` with `status = 'pending'` and matching `problem_identity` to `status = 'done'`, `completed_at = to_timestamp(earliestAcceptedSeconds)`, `skipped_at = NULL`; already done/skipped items are untouched.

### Migration 018 additions

- `two_factor_challenges_expires_idx` on `two_factor_challenges (expires_at)` supports cleanup/expiry lookups.
- `analyses.section_checkpoint jsonb NULL` stores completed AI section outputs plus model/provider metadata during processing for resume on recovery/retry; cleared on completion. Lease-fenced checkpoint writes require the current `lease_owner`.
- `mail_outbox.claim_token uuid NULL` fences outbox claim ownership across workers and is cleared on success/retry/failure.
- Daily cleanup also deletes expired `two_factor_challenges` and consumed rows older than the analysis retention window; terminal writes (`complete`, `markFailed`, `markCancelled`) and checkpoint writes require the current `lease_owner`.
