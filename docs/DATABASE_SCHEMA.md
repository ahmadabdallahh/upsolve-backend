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
| `avatar_key` | `text` | Nullable; local upload filename max 160 chars (migration 007) |
| `deactivated_at` | `timestamptz` | Nullable soft-deactivation marker (migration 007) |

Indexes: unique username constraint; unique functional index `users_email_unique_idx` on `lower(email)`.

Migration 002 makes `password_hash` nullable for Google-only accounts. Local-password login treats a null hash as a generic invalid-credentials result.

### `email_verifications`

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `id` | `uuid` | Primary key, `gen_random_uuid()` default |
| `user_id` | `uuid` | Not null, FK to `users(id)` with `ON DELETE CASCADE` |
| `code_hash` | `char(64)` | Not null; lowercase hex HMAC-SHA-256, never raw code/token |
| `purpose` | `text` | Not null, check in `email_verification`, `password_reset` |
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

Checks enforce: `completed` has non-null report, start and completion times; non-completed statuses have null `full_content` and `completed_at`; `failed` has an error code and other statuses do not; pending has null `started_at`, and processing/terminal states have non-null `started_at`. Indexes: `analyses_user_history_idx` on `(user_id, created_at DESC, id DESC)`; partial unique index `analyses_user_idempotency_key_unique_idx` on `(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL` (migration 003).

`full_content` follows the complete strict JSON contract in `ANALYSIS_DATA_CONTRACT.md`. JSONB is used for the versioned report payload, not for core identity, ownership, or lifecycle fields.

### `session`

This table uses the default schema expected by `connect-pg-simple`; table creation is managed by the migration (`createTableIfMissing: false` in runtime configuration).

| Column | PostgreSQL type | Constraints |
|---|---|---|
| `sid` | `varchar` | Primary key |
| `sess` | `json` | Not null |
| `expire` | `timestamp(6)` | Not null |

Index: `session_expire_idx` on `expire`. The store removes expired rows; successful logout and password reset explicitly revoke applicable sessions.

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

## Transaction conventions

Use explicit PostgreSQL transactions for multi-step changes: user + verification issuance, verification attempt/consume, password reset + session revocation, analysis state changes, and final report persistence. Never span a transaction across SMTP, Codeforces, or Gemini network calls. Repositories accept a `PoolClient` when participating in a caller-owned transaction.

## Migration order and operation

Migration 001 creates local-auth, analysis, and session tables. Migration 002 makes the local password nullable and creates `oauth_accounts`. Migration 003 adds optional analysis `idempotency_key` and its partial unique index. Migration 004 adds profile `codeforces_handle`/`pending_email`, extends verification purpose with `email_change`, adds `retried_from_analysis_id` to analyses, and creates `analysis_shares` and `mail_outbox`. Migration 005 creates `gemini_daily_usage` for durable per-day Gemini request quota tracking. Migration 006 creates `user_ai_credentials` and saves `ai_provider`/`ai_model` on users. Migration 007 adds profile/avatar/deactivation columns, `user_preferences`, `user_sessions`, and `auth_events`. Migration 008 expands the `auth_events.event` check with `password_reset`, `google_linked`, and `google_unlinked`. Run `npm run db:seed` after configuring `DATABASE_URL`; it applies pending `NNN_name.sql` files in order in a transaction and records each filename in `schema_migrations`. It is safe to rerun. Future migrations must be numbered, ordered, and reviewed against these contracts.

## Deletion and retention

Deleting a user cascades verification tokens, OAuth links, analyses, and their shares; `DELETE /api/v1/users/me` also deletes serialized session rows for the user in the same transaction. Automated cleanup runs daily and removes already-expired verification rows and session rows (`expires_at`/`expire` before now), plus terminal analyses (`completed`, `failed`, `cancelled`) older than 30 days.

### Migration 004 additions

- `users.codeforces_handle` (`varchar(24)`, nullable, handle-format check) stores the default Codeforces handle.
- `users.pending_email` (`varchar(254)`, nullable, lowercase check) holds an unconfirmed new email; `email_verifications.purpose` now permits `email_change`.
- `analyses.retried_from_analysis_id` (`uuid`, nullable FK to `analyses(id)` with `ON DELETE SET NULL`) links a retried analysis to its failed/cancelled original.
- `analysis_shares(analysis_id uuid PK FK CASCADE, token varchar(64) unique, created_at timestamptz)` stores revocable no-expiry share tokens.
- `mail_outbox(id uuid PK, recipient, subject, body, status pending|sent|failed, attempts, next_attempt_at, last_error, sent_at, created_at)` with partial pending index `(next_attempt_at) WHERE status = 'pending'`; the processor retries up to 5 attempts with exponential backoff capped at 1 hour.

### Migration 005 additions

- `gemini_daily_usage(day date PK, requests integer not null default 0, updated_at timestamptz)` stores durable per-day Gemini request counts for `GEMINI_DAILY_REQUEST_BUDGET`; the adapter increments/checks atomically before each provider call so restarts and multiple processes share the quota. Cleanup also deletes rows whose `updated_at` is older than the 30-day retention cutoff.

### Migration 006 additions

- `user_ai_credentials(user_id uuid FK CASCADE, provider text, encrypted_key text, key_version smallint, key_last4 varchar(4), base_url text, custom_name varchar(80), custom_models jsonb, status valid|invalid, last_validated_at timestamptz, created_at, updated_at, PRIMARY KEY (user_id, provider))` stores per-user BYOK credentials. Keys are AES-256-GCM encrypted at rest with a per-row random nonce and `BYOK_ENCRYPTION_KEY`; only `key_last4` and optional custom fields are returned to clients. Unique `(user_id, provider)` allows one key per provider, including one custom OpenAI-compatible endpoint.
- `users.ai_provider` and `users.ai_model` store the optional saved default model; deleting the matching active credential resets both to null (server Gemini fallback).

### Migration 007 additions

- `users.display_name`, `users.bio`, `users.links jsonb`, `users.avatar_key`, `users.deactivated_at` support profile identity, local avatar storage, and soft deactivation. `links` defaults to an object; `bio` length and `avatar_key` length are checked.
- `user_preferences(user_id uuid PK FK CASCADE, theme text, language text, timezone text, date_format text, default_landing_page text, table_density text, default_analysis_status text, notifications jsonb, updated_at timestamptz)` stores server-side preferences with check constraints for every enum field; absence means defaults. Notification keys are `securityAlerts`, `analysisEmails`, `weeklySummary`, `productUpdates`, `mentions`.
- `user_sessions(sid text PK FK session(sid) ON DELETE CASCADE, user_id uuid FK users(id) ON DELETE CASCADE, ip text, user_agent text, created_at timestamptz default now(), last_seen_at timestamptz default now())` tracks active session metadata; index `(user_id, last_seen_at DESC)`. Deleting a session row cascades its metadata.
- `auth_events(id uuid PK, user_id uuid nullable FK users(id) ON DELETE SET NULL, event text check enum, ip text, user_agent text, created_at timestamptz default now())` stores security audit events; index `(user_id, created_at DESC, id DESC)`. `ON DELETE SET NULL` preserves `account_deleted` events after user deletion. Migration 008 adds `password_reset`, `google_linked`, and `google_unlinked` to the allowed event check.
