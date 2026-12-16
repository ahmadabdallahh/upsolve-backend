# Database schema

The initial migration is `src/database/migrations/001_initial_schema.sql`. PostgreSQL is the source of truth for identity, verification state, analysis ownership, analysis lifecycle constraints, and session persistence.

## Relationships

```text
users 1 ─── * email_verifications
users 1 ─── * analyses
users 1 ─── * oauth_accounts
session (independent connect-pg-simple store; user identity is in sess JSON)
```

All user-owned tables use `ON DELETE CASCADE`. Session rows do not have a relational user foreign key; account/session cleanup is performed by the account lifecycle service using the serialized session identity.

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

Migration 001 creates local-auth, analysis, and session tables. Migration 002 makes the local password nullable and creates `oauth_accounts`. Migration 003 adds optional analysis `idempotency_key` and its partial unique index. Run `npm run db:seed` after configuring `DATABASE_URL`; it applies pending `NNN_name.sql` files in order in a transaction and records each filename in `schema_migrations`. It is safe to rerun. Future migrations must be numbered, ordered, and reviewed against these contracts.

## Deletion and retention

Deleting a user cascades their verification tokens, OAuth links, and analyses. User deletion is not exposed by the API. The service must explicitly delete that user's session rows before/with deletion. No automated retention period for completed reports is selected yet; define it before production launch.
