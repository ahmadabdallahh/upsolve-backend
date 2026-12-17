# Account Settings & Security — Backend Delivery

Branch: `feat/account-security-settings`  
Scope: backend only. No frontend source files changed for this feature.

## Progress

### Done (Phase 1)

- [x] Profile identity fields: display name, bio, structured links, avatar URL.
- [x] Live username availability endpoint.
- [x] Default Codeforces handle support reused from existing `PATCH /users/me` (`codeforcesHandle`).
- [x] Local avatar upload/remove + public avatar serving with 2 MB limit.
- [x] Email change, password change, Google account listing/unlink reused with audit events.
- [x] Active sessions list, touch tracking, revoke single/other sessions.
- [x] Login/security audit log with IP + user-agent and cursor pagination.
- [x] Server-side preferences: theme, language, timezone, date format, app defaults, notification toggles, reset.
- [x] Notification toggle enforcement for analysis emails; deactivated users pause analysis emails.
- [x] JSON + CSV account data export.
- [x] Soft account deactivation + local re-activation + Google sign-in reactivation.
- [x] Migration `007_account_settings_security.sql`.
- [x] Unit + HTTP integration tests + live PostgreSQL smoke verification.

### Deferred (Phase 2)

- [ ] Two-factor authentication (email OTP or TOTP).
- [ ] Weekly summary / product updates / mentions email jobs (toggles stored now).
- [ ] External IP geolocation (audit log stores IP + user-agent only).
- [ ] Frontend Settings UI for these endpoints.
- [ ] Binary image cropping/resizing (server validates and stores original bytes up to 2 MB).

## New routes

All routes use the standard `{data}` / `{error:{code,message}}` envelope unless noted. `A` = session required, `V` = verified email required, `CSRF` = `X-CSRF-Token` required.

| Method | Path | Auth | CSRF | Rate | Summary |
|---|---|---|---|---|---|
| POST | `/api/v1/auth/reactivate` | – | yes | `auth` | Reactivate deactivated local account with `{email,password}`. `200` returns `{user,message}`; `409 ACCOUNT_NOT_DEACTIVATED`; `401 INVALID_CREDENTIALS`. |
| GET | `/api/v1/users/username-available?username=...` | A | – | `profile-read` | Live username check. `200 {username,available}`; invalid username `422`. |
| PATCH | `/api/v1/users/me` | A | yes | `profile-write` | Extended profile update: `username?`, `codeforcesHandle?`, `displayName?`, `bio?`, `links?`. At least one field required. |
| POST | `/api/v1/users/me/deactivate` | A | yes | `profile-write` | Soft-deactivate after re-auth (`{password?}` for local; recent Google re-auth for Google-only). Revokes all sessions and clears cookie. `204`. |
| GET | `/api/v1/users/me/preferences` | A | – | `profile-read` | Returns preferences (defaults until saved). |
| PATCH | `/api/v1/users/me/preferences` | A | yes | `profile-write` | Partial preferences update; strict unknown-key rejection. |
| DELETE | `/api/v1/users/me/preferences` | A | yes | `profile-write` | Reset preferences to defaults; returns defaults. |
| POST | `/api/v1/users/me/avatar` | A | yes | `profile-write` | Multipart field `avatar`. JPEG/PNG/WebP magic bytes, max 2 MB. `200` with updated user; `413 AVATAR_TOO_LARGE`; `422 AVATAR_INVALID_TYPE`. |
| DELETE | `/api/v1/users/me/avatar` | A | yes | `profile-write` | Remove avatar file and clear `avatarUrl`. `200` with updated user. |
| GET | `/api/v1/avatars/:userId` | – | – | `profile-read` | Public avatar bytes with detected `Content-Type`; `Cache-Control: public, max-age=300, stale-while-revalidate=60`; `404` if missing. `:userId` is UUID. |
| GET | `/api/v1/users/me/sessions` | A | – | `profile-read` | List active sessions with `id,current,ip,userAgent,createdAt,lastSeenAt`. |
| DELETE | `/api/v1/users/me/sessions` | A | yes | `profile-write` | Revoke all sessions except current. `200 {revoked}`. |
| DELETE | `/api/v1/users/me/sessions/:sessionId` | A | yes | `profile-write` | Revoke one owned session. `204`; if current session, destroys it and clears cookie; missing/not owned `404`. |
| GET | `/api/v1/users/me/activity?limit=&cursor=` | A | – | `profile-read` | Paginated security events: `{events:[{id,event,ip,userAgent,createdAt}],nextCursor}`. `limit` 1–100 default 20. |
| GET | `/api/v1/users/me/export?format=json\|csv` | A | – | `profile-read` | Attachment export; default `json`. JSON includes profile, preferences, analyses with `fullContent`; CSV has profile row + analysis metadata rows. |

### Existing routes reused / extended

- `GET /api/v1/users/me` now also returns `displayName`, `bio`, `links`, `avatarUrl`, `deactivatedAt`.
- `PATCH /api/v1/users/me` now accepts `displayName`, `bio`, `links` alongside `username`, `codeforcesHandle`.
- `POST /api/v1/users/me/email`, `/email/confirm`, `/password`, `DELETE /users/me`, `/oauth-accounts/google` keep existing contracts and now record audit events.
- `POST /api/v1/auth/login` returns `403 ACCOUNT_DEACTIVATED` for deactivated accounts; Google login auto-reactivates a deactivated Google-linked account.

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

PATCH merges top-level fields and merges `notifications` into existing values.

Notification enforcement:

- `analysisEmails: false` suppresses analysis completion/failure emails (checked in `findOwnerEmail`).
- `securityAlerts` is stored; security emails remain transactional/always sent in Phase 1.
- `weeklySummary`, `productUpdates`, `mentions` are stored only until corresponding email jobs exist.

## Profile fields

- `displayName`: trimmed 1–80 chars or `null` to clear.
- `bio`: trimmed max 500 chars or `null` to clear.
- `links`: strict object with optional keys `website`, `github`, `linkedin`, `twitter`, `codeforces`; each is an `http(s)` URL max 300 chars or `null`; empty string normalizes to `null`; partial updates merge into existing links.
- `avatarUrl`: `/api/v1/avatars/:userId?v=<avatarKey>` or `null`.
- `deactivatedAt`: ISO timestamp or `null`.

## Security events recorded

`signup`, `login`, `login_failed`, `logout`, `password_changed`, `email_change_requested`, `email_changed`, `account_deactivated`, `account_reactivated`, `account_deleted`.

Events include IP and user-agent (truncated to 512 chars). Failed login is recorded for known accounts (wrong password or deactivated local account). No external geolocation lookup is done.

## Database changes (migration 007)

- `users`: adds `display_name`, `bio`, `links jsonb`, `avatar_key`, `deactivated_at`.
- `user_preferences`: one row per user with typed preference columns + `notifications jsonb`, `updated_at`.
- `user_sessions`: tracks `sid` (FK to `session.sid` cascade), `user_id`, `ip`, `user_agent`, `created_at`, `last_seen_at`; index `(user_id, last_seen_at DESC)`.
- `auth_events`: `id`, nullable `user_id` (FK `ON DELETE SET NULL` so deletion event survives), `event`, `ip`, `user_agent`, `created_at`; index `(user_id, created_at DESC, id DESC)`.

## Environment

- `UPLOAD_DIR` — local directory for avatar files, default `uploads`; ignored by git.
- Avatar max size is 2 MB; accepted formats are validated by magic bytes (JPEG/PNG/WebP).

## Behavior notes

- Avatar replacement removes the previous file after DB update; account deletion removes the avatar file after DB deletion; storage failures clean up the newly written file.
- Session metadata is touched on authenticated requests through `session-tracking` middleware and explicitly after local/Google login. Current session identity comes from `request.sessionID`.
- Deactivation updates `users.deactivated_at` and deletes all serialized session rows in one transaction; controller destroys current session and clears cookie.
- Export excludes `password_hash`, provider API keys, session secrets, and raw cookies.

## Verification

- `npm run typecheck` — pass.
- `npm test -- --runInBand` — **40 suites, 141 tests pass**.
- `npm run build` — pass.
- `npm run db:seed` — migration `007_account_settings_security.sql` applied.
- Live PostgreSQL + HTTP smoke on port `8000`: profile update, username availability, preferences get/patch/reset, avatar upload/get/delete, session list/revoke others, password change + audit event list, JSON/CSV export, deactivate, reactivate — all passed.
- Frontend untouched for this feature.
