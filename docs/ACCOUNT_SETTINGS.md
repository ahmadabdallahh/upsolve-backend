# Account Settings & Security — Backend Delivery

Branch: `feat/account-security-settings`  
Scope: backend only. No frontend source files changed for this feature.

## Progress

### Done (Phase 1)

- [x] Profile identity fields: display name, bio, structured links, avatar URL.
- [x] Live username availability endpoint.
- [x] Default Codeforces handle support reused from existing `PATCH /users/me` (`codeforcesHandle`).
- [x] Local avatar upload/remove + public avatar serving with 2 MB limit and cross-origin CORP.
- [x] Password reset + Google link/unlink security audit events.
- [x] Email change, password change, password reset, Google link/unlink reused with audit events.
- [x] Active sessions list, touch tracking, revoke single/other sessions.
- [x] Login/security audit log with IP + user-agent and cursor pagination.
- [x] Server-side preferences: theme, language, timezone, date format, app defaults, notification toggles, reset.
- [x] Notification toggle enforcement for analysis emails; deactivated users pause analysis emails.
- [x] JSON + CSV account data export (includes training plans/history/items; see API_ENDPOINTS export shape).
- [x] Soft account deactivation + local re-activation + Google sign-in reactivation.
- [x] Migration `007_account_settings_security.sql`.
- [x] Unit + HTTP integration tests + live PostgreSQL smoke verification.

### Deferred (Phase 2)

- [x] Two-factor authentication (email OTP) — added in migration 014 with signed challenge binding and Google redirect enforcement; migration 015 persists single-use challenge `jti` rows consumed atomically on verify.
- [x] Weekly training summary/digest email job (opt-in via `notifications.weeklySummary`, deduped per user/week, enqueued to `mail_outbox` by cron); product updates / mentions toggles still stored only.
- [ ] External IP geolocation (audit log stores IP + user-agent only).
- [ ] Frontend Settings UI for these endpoints.
- [ ] Binary image cropping/resizing (server validates and stores original bytes up to 2 MB).

## New routes

All routes use the standard `{data}` / `{error:{code,message}}` envelope unless noted. `A` = session required, `V` = verified email required, `CSRF` = `X-CSRF-Token` required.

| Method | Path | Auth | CSRF | Rate | Summary |
|---|---|---|---|---|---|
| POST | `/api/v1/auth/reactivate` | – | yes | `login` | Reactivate self-deactivated local account with `{email,password}`. `200` returns `{user,message}`; `403 ACCOUNT_DEACTIVATED` for admin-deactivated accounts; `409 ACCOUNT_NOT_DEACTIVATED`; `401 INVALID_CREDENTIALS`. |
| GET | `/api/v1/users/username-available?username=...` | A | – | `profile-read` | Live username check. `200 {username,available}`; invalid username `422`. |
| PATCH | `/api/v1/users/me` | A | yes | `profile-write` | Extended profile update: `username?`, `codeforcesHandle?`, `displayName?`, `bio?`, `links?`. At least one field required. |
| POST | `/api/v1/users/me/deactivate` | A | yes | `profile-write` | Soft-deactivate after re-auth (`{password?}` for local; recent Google re-auth for Google-only). Revokes all sessions and clears cookie. `204`. |
| GET | `/api/v1/users/me/preferences` | A | – | `profile-read` | Returns preferences (defaults until saved). |
| PATCH | `/api/v1/users/me/preferences` | A | yes | `profile-write` | Partial preferences update; strict unknown-key rejection. |
| DELETE | `/api/v1/users/me/preferences` | A | yes | `profile-write` | Reset preferences to defaults; returns defaults. |
| POST | `/api/v1/users/me/avatar` | A | yes | `profile-write` | Multipart field `avatar`. JPEG/PNG/WebP magic bytes, max 2 MB; multipart field/part limits enforced. `200` with updated user; `413 AVATAR_TOO_LARGE`; `422 AVATAR_INVALID_TYPE`. |
| DELETE | `/api/v1/users/me/avatar` | A | yes | `profile-write` | Remove avatar file and clear `avatarUrl`. `200` with updated user. |
| GET | `/api/v1/avatars/:userId?v=<avatarKey>` | – | – | `profile-read` | Public avatar bytes with detected `Content-Type`, `Cross-Origin-Resource-Policy: cross-origin`; `Cache-Control: private, no-store`; `404` if missing, deactivated, or key mismatch; legacy pre-fix rows are lazily re-encoded/marked on read. `:userId` is UUID. |
| GET | `/api/v1/users/me/sessions` | A | – | `profile-read` | List active sessions with `id,current,ip,userAgent,createdAt,lastSeenAt`. |
| DELETE | `/api/v1/users/me/sessions` | A | yes | `profile-write` | Revoke all sessions except current. `200 {revoked}`. |
| DELETE | `/api/v1/users/me/sessions/:sessionId` | A | yes | `profile-write` | Revoke one owned session. `204`; if current session, destroys it and clears cookie; missing/not owned `404`. |
| GET | `/api/v1/users/me/activity?limit=&cursor=` | A | – | `profile-read` | Paginated security events: `{events:[{id,event,ip,userAgent,createdAt}],nextCursor}`. `limit` 1–100 default 20; cursor compares millisecond-truncated timestamps + UUID. |
| POST | `/api/v1/users/me/export?format=json\|csv` | A + step-up | yes | `account-export` | Password in JSON body (`{password}`/`{currentPassword}`); preferred over legacy GET. |
| GET | `/api/v1/users/me/export?format=json\|csv` | A + step-up | – | `account-export` | Legacy query form accepts only `format` (`password`/`currentPassword` query params -> `422`); works without password only for Google-only accounts with recent 15-minute Google login. Attachment export; default `json`; `Cache-Control: no-store, private`; CORS exposes `Content-Disposition`. JSON includes profile (including `role`), preferences, analyses with `fullContent` and persisted `selection` (nullable), and `training: {plans}` (all plans + items including `origin`); CSV has `role` column on profile/analysis rows, training plan/item columns (including `training_item_origin`), and formula-leading cells prefixed by `'`. Unverified accounts older than 48h are purged by cleanup. |

### Existing routes reused / extended

- `GET /api/v1/users/me` now also returns `displayName`, `bio`, `links`, `avatarUrl`, `deactivatedAt`, `role`, and `coachIds` (shape `{user,coachIds}`); `GET /api/v1/users/me/coaches` lists active assigned coach basic profiles.
- `PATCH /api/v1/users/me` now accepts `displayName`, `bio`, `links` alongside `username`, `codeforcesHandle`.
- `POST /api/v1/users/me/email`, `/email/confirm`, `/password`, `DELETE /users/me`, `/oauth-accounts/google` keep existing contracts and now record audit events.
- `POST /api/v1/auth/login` returns `403 ACCOUNT_DEACTIVATED` for deactivated accounts; Google login auto-reactivates a deactivated Google-linked account only when `deactivated_by_admin = false`; `publicUser` includes `role`. Local `/auth/reactivate` never clears admin deactivation (`403 ACCOUNT_DEACTIVATED` while `deactivated_by_admin = true`); admin deactivating a self-deactivated account upgrades it to admin-deactivated (`deactivated_by_admin = true`) and audits the change. Login and reactivate use the `login` rate category (10/min/IP + 5/min/account); two-factor login/resend use the separate `two-factor` category (10/15m/IP + 5/15m/account), and resend requires `challengeToken` with an active unconsumed persisted `two_factor_challenges` row.
- `DELETE /api/v1/users/me` and `POST /api/v1/users/me/deactivate` return `409 LAST_ADMIN_REQUIRED` for the sole active admin and share transaction advisory lock `pg_advisory_xact_lock(740001)` with admin role/deactivation and bootstrap; admin reactivation is `POST /api/v1/admin/users/:userId/reactivate` (idempotent no-op when already active). `GET /api/v1/users/me/coaches` returns active verified assigned coach profiles without `email`/`deactivatedAt`. Migration 009 adds RBAC (`users.role`, `coach_students`, `admin_audit_events`); migration 010 normalizes admin audit timestamps to milliseconds and recreates the created_at cursor index. See [SECURITY.md](SECURITY.md), [ROUTES.md](ROUTES.md), and [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## Preferences schema

Defaults:

```json
{
  "theme": "system",
  "language": "en",
  "timezone": "UTC",
  "dateFormat": "mdy",
  "defaultLandingPage": "dashboard",
  "tableDensity": "comfortable",
  "defaultAnalysisStatus": "all",
  "notifications": {
    "securityAlerts": true,
    "analysisEmails": true,
    "weeklySummary": true,
    "productUpdates": true,
    "mentions": true
  }
}
```

Allowed values:

- `theme`: `system | light | dark`
- `language`: `en | ar`
- `timezone`: valid IANA timezone (validated with `Intl.DateTimeFormat`)
- `dateFormat`: `mdy | dmy | ymd`
- `defaultLandingPage`: `dashboard | settings`
- `tableDensity`: `compact | comfortable`
- `defaultAnalysisStatus`: `all | completed | failed | cancelled`
- `notifications.*`: booleans

PATCH merges top-level fields and merges `notifications` into existing values in one SQL upsert/merge (no read-modify-write lost updates).

Notification enforcement:

- `analysisEmails: false` suppresses analysis completion/failure emails (checked in `findOwnerEmail`).
- `securityAlerts` is stored; security emails remain transactional/always sent in Phase 1.
- `weeklySummary` gates the weekly training digest outbox job (verified active users with at least one training plan; missing preference defaults enabled). `productUpdates`, `mentions` are stored only until corresponding email jobs exist.

## Profile fields

- `displayName`: trimmed 1–80 chars or `null` to clear.
- `bio`: trimmed max 500 chars or `null` to clear.
- `links`: strict object with optional keys `website`, `github`, `linkedin`, `twitter`, `codeforces`; each is an `http(s)` URL max 300 chars or `null`; empty string normalizes to `null`; partial updates merge into existing links.
- `avatarUrl`: `/api/v1/avatars/:userId?v=<avatarKey>` or `null`.
- `deactivatedAt`: ISO timestamp or `null`.

## Security events recorded

`signup`, `login`, `login_failed`, `account_locked`, `logout`, `password_changed`, `password_reset`, `email_change_requested`, `email_changed`, `google_linked`, `google_unlinked`, `account_deactivated`, `account_reactivated`, `account_deleted`, `two_factor_enabled`, `two_factor_disabled`.

Events include IP and user-agent (truncated to 512 chars). Failed login is recorded for known accounts (wrong password or deactivated local account). Password reset records `password_reset`; Google link/unlink record events; Google-only auto-reactivation records both `login` and `account_reactivated`. `account_deleted` is recorded after successful deletion with `user_id = null`. No external geolocation lookup is done. Pagination uses `date_trunc('milliseconds', created_at)` to match the millisecond cursor serialization and avoid skipped rows.

## Database changes (migrations 007, 008, 014, 015)

- `users`: adds `display_name`, `bio`, `links jsonb`, `avatar_key`, `deactivated_at` (migration 007), `deactivated_by_admin` (migration 012), `two_factor_enabled` (migration 014); local/admin-deactivated distinction blocks local self-reactivation with `403 ACCOUNT_DEACTIVATED`.
- `user_preferences`: one row per user with typed preference columns + `notifications jsonb`, `updated_at`.
- `user_sessions`: tracks `sid` (FK to `session.sid` cascade), `user_id`, `ip`, `user_agent`, `created_at`, `last_seen_at`; index `(user_id, last_seen_at DESC)`.
- `auth_events`: `id`, nullable `user_id` (FK `ON DELETE SET NULL` so deletion event survives), `event`, `ip`, `user_agent`, `created_at`; account deletion clears `user_id`, `ip`, and `user_agent` on existing rows; index `(user_id, created_at DESC, id DESC)`. Migration 008 expands the event check to include `password_reset`, `google_linked`, and `google_unlinked`; migration 014 adds `two_factor_enabled`/`two_factor_disabled`; migration 020 adds BYOK events; migration 023 adds `data_exported`; migration 035 adds `account_locked` plus failed-login lockout columns. Cleanup retains 90 days of `auth_events`.
- Migration 015: `session_user_id_idx` on `session ((sess->>'userId'))`; `two_factor_challenges(jti uuid PK, user_id uuid FK CASCADE, email varchar(254), expires_at timestamptz, consumed_at timestamptz NULL, created_at timestamptz default now())` with `(user_id)` index; `analyses.lease_owner`/`lease_expires_at` for processing leases; `mail_outbox.claimed_at` for outbox claims. Persisted login 2FA challenges are single-use: verify atomically consumes an unconsumed/unexpired row, and replay/resend after consumption returns `422 INVALID_TWO_FACTOR_CHALLENGE`.

## Environment

- `UPLOAD_DIR` — local fallback directory for avatar files in dev/test, default `uploads`; production uses PostgreSQL `avatar_files`; ignored by git.
- Avatar max size is 2 MB; accepted formats are validated by magic bytes (JPEG/PNG/WebP).

## Behavior notes

- Avatar replacement removes the previous file after DB update and only cleans up the newly written file if the DB update fails; old/removed file unlink failures are logged, not fatal. Public avatar responses set `Cross-Origin-Resource-Policy: cross-origin`; avatarUrl is relative to the API origin and frontend must prefix its API base URL. Multipart upload limits: 1 file, 2 fields, 3 parts, 1 KB field size, 2 MB file.
- Account deletion removes the avatar file after DB deletion, clears `auth_events` IP/user-agent/user link, scrubs deleted-user email/username (and IP/user-agent on rows involving the user) from `admin_audit_events` metadata, and purges `mail_outbox` rows for the user's email in the same transaction; audit event `account_deleted` is inserted after successful deletion with `user_id = null` and no IP/user-agent.
- Session metadata is touched fire-and-forget on authenticated requests through `session-tracking` middleware (never blocks route handling) and after local/Google login; writes are conditional on `last_seen_at` older than 5 minutes, and `GET /users/me/sessions` upserts the current session before listing. Current session identity comes from `request.sessionID`.
- Deactivation updates `users.deactivated_at` and deletes all serialized session rows in one transaction; controller destroys current session and clears cookie. Local accounts (including local accounts linked to Google) reactivate with `POST /auth/reactivate` email+password only for self-deactivation (`deactivated_by_admin = false`); admin-deactivated accounts return `403 ACCOUNT_DEACTIVATED`. Only Google-only accounts auto-reactivate on Google sign-in when not admin-deactivated (and record `account_reactivated`). Admin deactivation of an already self-deactivated account sets `deactivated_by_admin = true` and revokes sessions.
- Export JSON/CSV sets `Cache-Control: no-store, private`; requires step-up re-auth (`POST` JSON body password for local accounts or recent Google login for Google-only accounts; legacy `GET ?password=` still accepted), uses dedicated `account-export` rate limit (10/hour/user + 20/hour/IP), writes `data_exported` auth event on success; JSON analysis records include persisted `selection` (null for full history); CSV cells starting with `= + - @` tab or CR are prefixed with `'` to prevent spreadsheet formula injection. Export excludes `password_hash`, provider API keys, session secrets, and raw cookies; JSON export streams keyset pages, CSV uses summary projections.
- Weekly digest emails include a signed 90-day unsubscribe link (`${FRONTEND_URL}/unsubscribe#token=...`, token not sent in HTTP request) plus training and report links, and `List-Unsubscribe`/`List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers pointing at `${FRONTEND_URL}/api/v1/preferences/unsubscribe/one-click?token=...`; `GET /api/v1/preferences/unsubscribe` validates read-only using `X-Unsubscribe-Token` (legacy `?token=...` still accepted), `POST /api/v1/preferences/unsubscribe` with `{token}` (public, CSRF, idempotent) sets `notifications.weeklySummary=false`, and `POST /api/v1/preferences/unsubscribe/one-click` with `token` query/body (public, no session/Origin/CSRF, RFC 8058 mail client) sets the same preference. Digest candidates are limited to verified, non-deactivated, opted-in users with an active plan or created within 30 days; opted-out users are excluded from digest enqueue. Outbox `headers` are cleared after sent/terminal failure.
- Preferences `analysisEmails` and deactivation suppression is evaluated when analysis notification email is enqueued; already queued outbox rows may still deliver after a later preference change or deactivation.

## Verification

Latest suite on this branch: `npm test` full run — **77 suites, 416 tests pass**; typecheck and build pass.
- `npm run typecheck` — pass.
- `npm run build` — pass.
- Original account-settings feature verification: `40 suites, 145 tests pass`, migrations `007_account_settings_security.sql` and `008_auth_event_types.sql` applied.
- Live PostgreSQL + HTTP smoke on port `8000`: profile update, username availability, preferences get/patch/reset, avatar upload/get/delete, session list/revoke others, password change + audit event list, JSON/CSV export, deactivate, reactivate — all passed.
- Review fixes verified: avatar CORP header test, avatar cleanup ordering test, audit millisecond cursor, CSV formula prefix, export no-store/Content-Disposition, password reset/Google audit events, Google-only reactivation scope, local reactivate verification check, session touch awaiting, atomic preferences patch.
- Frontend untouched for this feature.
