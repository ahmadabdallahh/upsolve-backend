# Routes

Base path: `/api/v1`. All routes require `Accept` and use the `{"data": ...}` / `{"error": {...}}` envelopes described in [API_ENDPOINTS.md](API_ENDPOINTS.md). `A` = session cookie required, `V` = verified email required, `CSRF` = `X-CSRF-Token` required on write routes.

The CSRF token endpoint is mounted directly on the app before the CSRF-protected `/api/v1` router (see `src/app.ts`).

Access/roles: the API has only public routes and authenticated-user routes. There is no RBAC layer and no admin/coach/owner role model; any authenticated user can access their own resources, and authenticated users may query public Codeforces data for any valid `handle` on the contest routes. Identity always comes from the session (`req.auth.userId`), never from request bodies.

Cross-cutting behavior:

- Every response receives `X-Request-Id` from `requestIdMiddleware`. CORS allows `FRONTEND_URL` with credentials, methods `GET/POST/PUT/PATCH/DELETE/OPTIONS`, headers `Accept`, `Content-Type`, `Idempotency-Key`, `X-CSRF-Token`, and exposes `X-Request-Id`, `Retry-After`, `Content-Disposition`.
- JSON parsing is strict with a 100 KB limit. Invalid JSON returns `400 BAD_REQUEST`; an oversized JSON body returns `413 PAYLOAD_TOO_LARGE`.
- Body/query/param Zod failures return `422 VALIDATION_ERROR` with `details` (`[{path, code}]`), except the Google callback query which uses `400 BAD_REQUEST`.
- CSRF protection (mounted on `/api/v1` before all module routers) skips `GET`, `HEAD`, and `OPTIONS`. Other methods require `Origin` exactly equal to `FRONTEND_URL` and `X-CSRF-Token` equal to the session token; otherwise `403 CSRF_INVALID`. One exception: `POST /auth/logout` skips CSRF when the session has no current authenticated user, so it can reach `authenticate` and return `401 AUTH_REQUIRED`.
- `cfai.sid` session cookie is `HttpOnly`, `Path=/`, `SameSite` from `SESSION_COOKIE_SAME_SITE`, `Secure` in production, rolling 24-hour idle expiry, and authenticated sessions have a 7-day absolute lifetime from login. Login rotates the session ID while preserving the session-bound CSRF token.
- Global limiter: 120 requests/minute/IP. Category limits: `auth` 10/min/IP; `oauth` 10/15 min/IP; `verification` 5/15 min/IP + normalized account; `recovery` 5/15 min/IP + normalized account; `csrf` 60/min/IP; `profile-read` 60/min/user + IP; `profile-write` 20/min/user + IP; `analysis-create` 3/hour/user + 10/hour/IP; `analysis-read` 60/min/user + IP; `analysis-write` 10/hour/user + IP. Limits return `429 RATE_LIMITED`; `Retry-After` is exposed for 429.
- All `500` responses use the error envelope with a generic message; DB failures may use code `DATABASE_ERROR`, otherwise `INTERNAL_ERROR`. Unknown `/api/v1` routes return `404 NOT_FOUND`.

## Auth — `/api/v1/auth`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/auth/csrf` | – | – | `csrf` | `createCsrfTokenHandler` (app.ts) |
| POST | `/auth/signup` | – | yes | `auth` | `AuthController.signup` |
| POST | `/auth/email-verifications/confirm` | – | yes | `verification` | `AuthController.confirmEmail` |
| POST | `/auth/email-verifications/resend` | – | yes | `verification` | `AuthController.resendVerification` |
| POST | `/auth/login` | – | yes | `auth` | `AuthController.login` |
| POST | `/auth/logout` | A | yes | `auth` | `AuthController.logout` |
| POST | `/auth/reactivate` | – | yes | `auth` | `AuthController.reactivate` |
| POST | `/auth/password/forgot` | – | yes | `recovery` | `AuthController.forgotPassword` |
| POST | `/auth/password/reset` | – | yes | `recovery` | `AuthController.resetPassword` |
| GET | `/auth/google` | – | – | `oauth` | `GoogleOAuthController.startLogin` |
| GET | `/auth/google/callback` | – | – | `oauth` | `GoogleOAuthController.callback` |
| POST | `/auth/google/link` | A | yes | `oauth` | `GoogleOAuthController.startLink` |

Google routes are registered only when a Google OAuth service and frontend URL are configured (`src/modules/auth/auth.routes.ts`).

## Users — `/api/v1/users`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/users/me` | A | – | `profile-read` | `UsersController.getProfile` |
| PATCH | `/users/me` | A | yes | `profile-write` | `UsersController.updateProfile` |
| DELETE | `/users/me` | A | yes | `profile-write` | `AccountController.deleteAccount` |
| POST | `/users/me/email` | A | yes | `profile-write` | `AccountController.requestEmailChange` |
| POST | `/users/me/email/confirm` | A | yes | `profile-write` | `AccountController.confirmEmailChange` |
| POST | `/users/me/password` | A | yes | `profile-write` | `AccountController.changePassword` |
| GET | `/users/me/oauth-accounts` | A | – | `profile-read` | `AccountController.listGoogleAccounts` |
| GET | `/users/username-available` | A | – | `profile-read` | `UsersController.checkUsername` |
| GET | `/users/me/preferences` | A | – | `profile-read` | `PreferencesController.get` |
| PATCH | `/users/me/preferences` | A | yes | `profile-write` | `PreferencesController.update` |
| DELETE | `/users/me/preferences` | A | yes | `profile-write` | `PreferencesController.reset` |
| POST | `/users/me/avatar` | A | yes | `profile-write` | `AvatarController.upload` |
| DELETE | `/users/me/avatar` | A | yes | `profile-write` | `AvatarController.remove` |
| POST | `/users/me/deactivate` | A | yes | `profile-write` | `AccountController.deactivateAccount` |
| GET | `/users/me/sessions` | A | – | `profile-read` | `SessionsController.list` |
| DELETE | `/users/me/sessions` | A | yes | `profile-write` | `SessionsController.revokeOthers` |
| DELETE | `/users/me/sessions/:sessionId` | A | yes | `profile-write` | `SessionsController.revokeOne` |
| GET | `/users/me/activity` | A | – | `profile-read` | `ActivityController.list` |
| GET | `/users/me/export` | A | – | `profile-read` | `ExportController.download` |
| DELETE | `/users/me/oauth-accounts/google` | A | yes | `profile-write` | `AccountController.unlinkGoogle` |

## Avatars — `/api/v1/avatars`

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/avatars/:userId` | – | – | `profile-read` | `AvatarController.get` |

## Analysis — `/api/v1/analyses`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| POST | `/analyses` | A + V | yes | `analysis-create` | `AnalysisController.create` (SSE stream) |
| GET | `/analyses` | A | – | `analysis-read` | `AnalysisHistoryController.list` |
| GET | `/analyses/:analysisId/visualizations` | A | – | `analysis-read` | `AnalysisHistoryController.visualizations` |
| GET | `/analyses/:analysisId` | A | – | `analysis-read` | `AnalysisHistoryController.get` |
| DELETE | `/analyses/:analysisId` | A | yes | `analysis-write` | `AnalysisHistoryController.delete` |
| GET | `/analyses/:analysisId/status` | A | – | `analysis-read` | `AnalysisHistoryController.status` |
| GET | `/analyses/:analysisId/export` | A | – | `analysis-read` | `AnalysisHistoryController.exportReport` |
| POST | `/analyses/:analysisId/cancel` | A | yes | `analysis-write` | `AnalysisController.cancel` |
| POST | `/analyses/:analysisId/retry` | A | yes | `analysis-write` | `AnalysisController.retry` (SSE stream) |
| POST | `/analyses/:analysisId/share` | A | yes | `analysis-write` | `AnalysisShareController.create` |
| DELETE | `/analyses/:analysisId/share` | A | yes | `analysis-write` | `AnalysisShareController.revoke` |

History routes (list, status, export, visualizations, get, delete) are registered only when an analysis history service is configured. Retry and cancel always mount from `AnalysisService`; share routes mount when a share service is configured (`src/modules/analysis/analysis.routes.ts`). `:analysisId` is a UUID.

## Contests — `/api/v1/contests`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/contests` | A | – | `analysis-read` | `ContestsController.list` |
| GET | `/contests/:contestId` | A | – | `analysis-read` | `ContestsController.get` |

Both endpoints accept optional `handle` (public Codeforces data; any authenticated user may query any valid handle; falls back to saved `codeforcesHandle`) and read only rated contests from Codeforces `user.rating`. Analysis is deterministic and participant-aware: submissions preserve `author.participantType`, only `CONTESTANT` is official, non-official or post-window acceptances are `upsolved`, and fallback timestamp classification is marked with `windowSource` on list and detail responses. Results are cached in memory for 15 minutes with max 100 handles, max 200,000 cached submissions, max 4 pending handle loads, single-flight per key, insertion-oldest eviction, a 75-second cold-load deadline (`504 CODEFORCES_TIMEOUT`), `503 CODEFORCES_BUSY` at the pending cap, and caller cancellation isolated from shared loads. Conflicting duplicate submission IDs return `502 CONFLICTING_SUBMISSION_ID`; no database schema changes are made. `:contestId` is a positive integer. Full contract: [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md).

## Middleware order (src/app.ts)

`requestId` → `metricsMiddleware` → `helmet` → `cors` → global rate limit → `/healthz`, `/readyz`, `/metrics` (before JSON/session) → `express.json` (100 KB) → session → session tracking touch → CSRF token endpoint → `csrfProtection` → module routers → `notFound` → `error`.

## Shared — `/api/v1/shared`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/shared/:token` | – | – | `analysis-read` | `AnalysisShareController.getPublic` |

## Operations — app root

| Method | Path | Auth | CSRF | Handler |
|--------|------|------|------|---------|
| GET | `/healthz` | – | – | `app.ts` |
| GET | `/readyz` | – | – | `app.ts` (DB readiness check) |
| GET | `/metrics` | – | – | `app.ts` (Prometheus text) |

Sources: `src/app.ts`, `src/modules/auth/auth.routes.ts`, `src/modules/users/users.routes.ts`, `src/modules/users/avatar.routes.ts`, `src/modules/analysis/analysis.routes.ts`, `src/modules/contests/contests.routes.ts`, `src/modules/ai/ai-settings.routes.ts`, plus the controllers, validation schemas, services, and middleware files they reference.

## AI settings — `/api/v1/ai`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/ai/settings` | A | – | `profile-read` | `AiSettingsController.getSettings` |
| PUT | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.saveKey` |
| DELETE | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.deleteKey` |
| PUT | `/ai/preference` | A | yes | `profile-write` | `AiSettingsController.setPreference` |

`POST /analyses` and `POST /analyses/:analysisId/retry` accept optional `aiProvider` + `aiModel` for one-run AI selection; omitted values resolve from saved preference then server Gemini.

## Detailed route reference

### Auth details

#### GET /api/v1/auth/csrf

- Auth/CSRF/rate: public; CSRF not required; rate category `csrf`. Handler: `createCsrfTokenHandler(frontendUrl)` in `src/app.ts` (mounted before `csrfProtection`).
- Query/body: none.
- Success: `200 OK` with `Cache-Control: no-store, private`; body `{"data":{"csrfToken":"<base64url>"}}`. Reuses an existing session-bound token or creates one and saves the session. Missing `Origin` is allowed; a present `Origin` must equal `FRONTEND_URL` or the handler returns `403 CSRF_INVALID`.
- Errors: `403 CSRF_INVALID` (origin mismatch), `429 RATE_LIMITED` (category/global), `500 INTERNAL_ERROR`.
- Notes: anonymous session cookie may be established by the session middleware; token is preserved across login session-ID regeneration.

#### POST /api/v1/auth/signup

- Auth/CSRF/rate: public; CSRF required; rate category `auth`. Handler: `AuthController.signup`.
- Body (strict, no extra fields): `username` (trimmed, lowercased, 3–32 chars, `[a-z0-9_]+`), `email` (trimmed, lowercased, valid email, max 254), `password` (12–72 UTF-8 bytes; no other composition rule).
- Success: `202 Accepted` with `{"data":{"message":"If registration can proceed, verification instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: creates an unverified local account plus a 15-minute verification code in one transaction; duplicate username/email silently returns the same 202 without revealing existence. Verification email is dispatched asynchronously only when the account is created; records audit event `signup`.

#### POST /api/v1/auth/email-verifications/confirm

- Auth/CSRF/rate: public; CSRF required; rate category `verification` (IP + normalized email account key). Handler: `AuthController.confirmEmail`.
- Body (strict): `email` (same normalization as signup), `code` (string of exactly six decimal digits).
- Success: `200 OK` with `{"data":{"message":"Email verified. You can now log in."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 INVALID_VERIFICATION_CODE` (unknown/invalid/expired/consumed or fifth failed attempt), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the code and marks the user verified. Wrong codes increment attempts (max 5 usable attempts); expired codes are consumed.

#### POST /api/v1/auth/email-verifications/resend

- Auth/CSRF/rate: public; CSRF required; rate category `verification` (IP + normalized email account key). Handler: `AuthController.resendVerification`.
- Body (strict): `email` (same normalization as signup).
- Success: `202 Accepted` with `{"data":{"message":"If the account needs verification, instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: only sends when an unverified account exists and no pending verification for that user/purpose was issued in the last 60 seconds; otherwise silently no-ops. Supersedes pending verification codes and dispatches email asynchronously.

#### POST /api/v1/auth/login

- Auth/CSRF/rate: public; CSRF required; rate category `auth`. Handler: `AuthController.login`.
- Body (strict): `identifier` (trimmed, lowercased, 1–254 chars; username or email), `password` (1–72 UTF-8 bytes).
- Success: `200 OK`; sets/rotates `cfai.sid` cookie; body `{"data":{"user":{"id","username","email","codeforcesHandle","isVerified","createdAt","displayName","bio","links","avatarUrl","deactivatedAt"}}}` (`publicUser` shape; profile fields are nullable/optional).
- Errors: `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 CSRF_INVALID`, `403 ACCOUNT_DEACTIVATED` (local deactivated account), `403 EMAIL_VERIFICATION_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: unknown user, Google-only account without local password, or wrong password all return `401 INVALID_CREDENTIALS` (failed login audit recorded when an account exists). Regenerates session ID while preserving CSRF token, sets `authenticatedAt`, touches session tracker, records `login`. Deactivated check occurs before unverified check.

#### POST /api/v1/auth/logout

- Auth/CSRF/rate: `A`; CSRF required for a current authenticated session (explicitly bypassed when session has no current authenticated user); rate category `auth`. Handler: `AuthController.logout` (authenticate runs after rate limiter).
- Body: none.
- Success: `204 No Content`, destroys current server-side session and clears `cfai.sid` cookie (no JSON body).
- Errors: `401 AUTH_REQUIRED` (missing/expired session; can be reached without CSRF due to bypass), `403 CSRF_INVALID` (current session with bad/missing Origin or token), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: records audit event `logout` for the user before destroying the session.

#### POST /api/v1/auth/reactivate

- Auth/CSRF/rate: public; CSRF required; rate category `auth`. Handler: `AuthController.reactivate`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), `password` (1–72 UTF-8 bytes).
- Success: `200 OK` with `{"data":{"user":{...},"message":"Account reactivated. You can now log in."}}`; does not create an authenticated session.
- Errors: `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 CSRF_INVALID`, `403 EMAIL_VERIFICATION_REQUIRED`, `409 ACCOUNT_NOT_DEACTIVATED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `404 NOT_FOUND` (state race), `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires local password and verified account; clears `deactivated_at`, records audit `account_reactivated`. `403 EMAIL_VERIFICATION_REQUIRED` is returned before the deactivated check.

#### POST /api/v1/auth/password/forgot

- Auth/CSRF/rate: public; CSRF required; rate category `recovery` (IP + normalized email account key). Handler: `AuthController.forgotPassword`.
- Body (strict): `email` (trimmed/lowercased valid email max 254).
- Success: `202 Accepted` with `{"data":{"message":"If an account matches, password-reset instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: sends only if the email exists and no pending password-reset token was issued in the last 60 seconds; token lifetime is 30 minutes; supersedes pending reset codes; email dispatched asynchronously.

#### POST /api/v1/auth/password/reset

- Auth/CSRF/rate: public; CSRF required; rate category `recovery` (IP + normalized email account key). Handler: `AuthController.resetPassword`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), `token` (43-character base64url `[A-Za-z0-9_-]{43}`), `newPassword` (12–72 UTF-8 bytes).
- Success: `204 No Content`; no JSON body.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 INVALID_RESET_TOKEN`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the one-time token, updates the password hash, and deletes all sessions for the user in the same transaction; records audit `password_reset`. No session is created.

#### GET /api/v1/auth/google

- Auth/CSRF/rate: public; no CSRF; rate category `oauth`. Handler: `GoogleOAuthController.startLogin`.
- Query/body: none.
- Success: `302 Found` with `Location` set to Google's authorization endpoint (OIDC authorization code + PKCE, scopes `openid email profile`, `access_type=online`). No JSON body.
- Errors: `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / OAuth configuration errors (e.g. missing PKCE challenge).
- Notes: registered only if Google OAuth service and `frontendUrl` are provided. Creates one-time session-bound `oauthState` (state, nonce, PKCE verifier, mode `login`, timestamp; 10-minute validity) and saves it to the session before redirecting.

#### GET /api/v1/auth/google/callback

- Auth/CSRF/rate: public; no CSRF; rate category `oauth`. Handler: `GoogleOAuthController.callback`, preceded by `validateQuery(googleCallbackQuerySchema, {status: 400, code: 'BAD_REQUEST'})`.
- Query: `state` (required string 1–128), exactly one of `code` (string 1–4096) or `error` (string 1–128); other provider query fields are ignored. Malformed query returns `400 BAD_REQUEST` with validation details.
- Success: `302 Found` to fixed frontend path `<FRONTEND_URL>/auth/callback`; login `?status=success` (session cookie set/regenerated), link `?status=linked`, provider/identity denial `?status=error&code=OAUTH_FAILED`, unlinked existing local account `?status=error&code=ACCOUNT_LINK_REQUIRED`. No OAuth tokens are returned.
- Errors: `400 BAD_REQUEST` (missing/malformed/expired/mismatched state or missing code), `401 AUTH_REQUIRED` (link callback with missing current user), `403 EMAIL_VERIFICATION_REQUIRED` or `403 OAUTH_EMAIL_MISMATCH` (link callback), `403 ACCOUNT_DEACTIVATED` (deactivated account with local password; Google-only deactivated accounts reactivate automatically), `429 RATE_LIMITED`, `500 OAUTH_ACCOUNT_CREATE_FAILED` / `INTERNAL_ERROR` / `OAUTH_CONFIGURATION_ERROR`.
- Notes: clears and saves `oauthState` before processing, so callbacks are one-time. Validates state, PKCE/token, issuer, verified email, subject, and nonce; Google identity links only when the verified email equals the logged-in account email. Login regenerates session/preserves CSRF, touches tracker, records audit `login` and, when reactivated, `account_reactivated`; link records `google_linked`. On an expired-session link failure the controller destroys the session and clears the cookie. Provider error text/tokens are never forwarded.

#### POST /api/v1/auth/google/link

- Auth/CSRF/rate: `A`; CSRF required; rate category `oauth`. Handler: `GoogleOAuthController.startLink` (with `authenticate`).
- Body: none (no body validation; any JSON body is ignored).
- Success: `302 Found` with `Location` to Google's authorization endpoint. Completion returns to frontend callback with `status=linked`.
- Errors: `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 CSRF_INVALID`, `409 OAUTH_ACCOUNT_ALREADY_LINKED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.
- Notes: rejects before redirect when the authenticated user is missing, unverified, or already has a linked Google account. Stores link-mode state in the session with 10-minute validity.

### Users details

#### GET /api/v1/users/username-available

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `UsersController.checkUsername`; validates query with `usernameAvailabilityQuerySchema`.
- Query: `username` required; trimmed, lowercased, 3–32 chars matching `[a-z0-9_]+` (uppercase input is accepted and normalized); extra query keys are stripped.
- Success: `200 OK` with `{"data":{"username":"<normalized>","available":true|false}}`.
- Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: availability excludes the current user (own username is available).

#### GET /api/v1/users/me

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `UsersController.getProfile`.
- Path/query/body: none.
- Success: `200 OK` with `{"data":{"user":{"id","username","email","codeforcesHandle","isVerified","createdAt","displayName","bio","links","avatarUrl","deactivatedAt"}}}`. `links` is always an object with `website/github/linkedin/twitter/codeforces` values as trimmed strings or `null`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (user row missing), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; session tracking middleware touches the current session.

#### PATCH /api/v1/users/me

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `UsersController.updateProfile`.
- Body: strict object with at least one field:
  - `username`: trimmed/lowercased 3–32 chars `[a-z0-9_]+`.
  - `codeforcesHandle`: trimmed 3–24 chars `[A-Za-z0-9_-]+`, or `null`.
  - `displayName`: trimmed 1–80 chars or `null`; blank string normalizes to `null`.
  - `bio`: trimmed max 500 chars or `null`; blank string normalizes to `null`.
  - `links`: strict object of optional nullable URL fields `website`, `github`, `linkedin`, `twitter`, `codeforces`; each trimmed max 300 and must be an `http:`/`https:` URL, blank string normalizes to `null`; provided link keys merge with existing stored links, preserving omitted keys.
- Success: `200 OK` with updated `{"data":{"user":{...}}}` in profile shape.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 CONFLICT` (username taken; message says username is already in use), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: updates only provided fields; returns updated profile including `avatarUrl` and links.

#### DELETE /api/v1/users/me

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.deleteAccount`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; empty body or `{}` allowed. Local accounts require the correct current password; Google-only accounts require a Google login within the last 15 minutes (`authenticatedAt`) and may omit it.
- Success: `204 No Content`; destroys current session and clears `cfai.sid` cookie; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: hard-deletes the user (DB cascades user-owned rows), deletes all session rows for the user, records audit `account_deleted` with null user id, and best-effort removes the avatar file. Re-authentication failures return 403 codes.

#### POST /api/v1/users/me/email

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.requestEmailChange`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), optional `password` (1–72 UTF-8 bytes). Local account requires valid current password; Google-only account requires recent Google login (within 15 minutes) and may omit password.
- Success: `202 Accepted` with `{"data":{"message":"If the address is available, verification instructions will be sent."}}`.
- Errors: `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_UNCHANGED`, `409 EMAIL_IN_USE`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires a verified current account; rejects same email before re-auth. Sets `pending_email` and issues a 6-digit code (15-minute expiry, max 5 attempts) only if no email-change verification was issued in the last 60 seconds (the cooldown check includes recently confirmed rows); records audit `email_change_requested` even when cooldown suppresses issuance; email delivered asynchronously to the new address. Old email remains active until confirmation.

#### POST /api/v1/users/me/email/confirm

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.confirmEmailChange`.
- Body (strict): `code` (exactly six decimal digits), optional `password` (1–72 UTF-8 bytes; required for local accounts, optional for Google-only accounts with recent Google login within 15 minutes).
- Success: `200 OK` with updated `{"data":{"user":{...}}}` profile.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_IN_USE`, `422 VALIDATION_ERROR`, `422 INVALID_VERIFICATION_CODE` (missing/invalid/expired/used pending change), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the pending email-change code, updates `email` and sets `pending_email` null/`is_verified=true`; records audit `email_changed` and asynchronously notifies the old address. Verifies re-auth before checking the code.

#### POST /api/v1/users/me/password

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.changePassword`.
- Body (strict): optional `currentPassword` (1–72 UTF-8 bytes), `newPassword` (12–72 UTF-8 bytes). Local accounts require matching `currentPassword`; Google-only accounts require recent Google login (within 15 minutes) and may omit `currentPassword` to set a first password.
- Success: `204 No Content`; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: updates password hash and records audit `password_changed`; existing sessions are not revoked by this route.

#### GET /api/v1/users/me/oauth-accounts

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `AccountController.listGoogleAccounts`.
- Path/query/body: none validated.
- Success: `200 OK` with `{"data":{"accounts":[{"provider":"google","linkedAt":"<ISO>"}]}}` (newest first).
- Errors: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only list of linked OAuth identities.

#### GET /api/v1/users/me/preferences

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `PreferencesController.get`.
- Path/query/body: none.
- Success: `200 OK` with `{"data":{"preferences":{...}}}`. Defaults when none stored: `theme:"system"`, `language:"en"`, `timezone:"UTC"`, `dateFormat:"mdy"`, `defaultLandingPage:"dashboard"`, `tableDensity:"comfortable"`, `defaultAnalysisStatus:"all"`, `notifications:{securityAlerts:true,analysisEmails:true,weeklySummary:true,productUpdates:true,mentions:true}`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (no stored row and user row missing), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: stored notification objects are merged with defaults on read.

#### PATCH /api/v1/users/me/preferences

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `PreferencesController.update`.
- Body: strict partial object (empty object allowed; no extra fields): `theme` `system|light|dark`; `language` `en|ar`; `timezone` trimmed 1–64 chars valid IANA timezone via `Intl.DateTimeFormat`; `dateFormat` `mdy|dmy|ymd`; `defaultLandingPage` `dashboard|settings`; `tableDensity` `compact|comfortable`; `defaultAnalysisStatus` `all|completed|failed|cancelled`; `notifications` strict partial object of optional booleans `securityAlerts`, `analysisEmails`, `weeklySummary`, `productUpdates`, `mentions`.
- Success: `200 OK` with resulting full `{"data":{"preferences":{...}}}`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (user row missing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: upserts preferences; insert uses defaults for omitted fields and supplied notifications merge over defaults; update merges provided notification keys into existing values.

#### DELETE /api/v1/users/me/preferences

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `PreferencesController.reset`.
- Body: none.
- Success: `200 OK` with default preferences in `{"data":{"preferences":{...}}}` (same shape as GET defaults).
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: deletes the user's `user_preferences` row and returns defaults; idempotent even if no row exists.

#### POST /api/v1/users/me/avatar

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `avatarUpload` middleware then `AvatarController.upload`.
- Body: `multipart/form-data` with single file field `avatar`. Multer memory limits: file ≤ 2 MB (`MAX_AVATAR_BYTES`), 1 file, max 2 fields, max 3 parts, field size ≤ 1024 bytes. Missing file or generic multipart/Multer limit errors return `422 VALIDATION_ERROR`; exceeding 2 MB returns `413 AVATAR_TOO_LARGE`. Service independently checks non-empty buffer and magic-byte type JPEG (`image/jpeg`), PNG (`image/png`), or WebP (`image/webp`); otherwise `422 AVATAR_INVALID_TYPE`.
- Success: `200 OK` with `{"data":{"user":{... "avatarUrl":"/api/v1/avatars/<userId>?v=<avatarKey>"}}}` (same profile shape).
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `413 AVATAR_TOO_LARGE`, `422 VALIDATION_ERROR`, `422 AVATAR_INVALID_TYPE`, `404 NOT_FOUND` (user missing; new file cleaned up), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: stores the file under `UPLOAD_DIR`, atomically updates `avatar_key`, and best-effort deletes the previous file; deletes newly stored file if DB update fails.

#### DELETE /api/v1/users/me/avatar

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AvatarController.remove`.
- Body: none.
- Success: `200 OK` with updated profile where `avatarUrl` is `null`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: clears `avatar_key` and best-effort removes the stored file; removing when none exists still succeeds if user exists.

#### POST /api/v1/users/me/deactivate

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.deactivateAccount`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; local accounts require correct password; Google-only accounts require recent Google login within 15 minutes and may omit password.
- Success: `204 No Content`; destroys current session and clears `cfai.sid` cookie; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: soft-deactivates (`deactivated_at`), deletes all session rows for the user in a transaction, records audit `account_deactivated`. Deactivated accounts are blocked from local login (`403 ACCOUNT_DEACTIVATED`); analysis emails pause while deactivated and notification preference is off.

#### GET /api/v1/users/me/sessions

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `SessionsController.list`.
- Path/query/body: none validated.
- Success: `200 OK` with `{"data":{"sessions":[{"id","current","ip","userAgent","createdAt","lastSeenAt"}]}}`; only unexpired DB sessions owned by the user, ordered by last seen desc then created desc; `current` marks the request's session ID; `ip`/`userAgent` may be null.
- Errors: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: touches/records the current session before listing.

#### DELETE /api/v1/users/me/sessions

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `SessionsController.revokeOthers`.
- Body: none.
- Success: `200 OK` with `{"data":{"revoked":<number>}}`; deletes all session rows for the user except the current session ID.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: current session remains valid; revoked count may be 0.

#### DELETE /api/v1/users/me/sessions/:sessionId

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `SessionsController.revokeOne`; params `sessionId` trimmed string length 1–128 (not necessarily UUID).
- Path: `sessionId` (string 1–128).
- Success: `204 No Content`; no JSON body. If `sessionId` equals current request session ID, destroys current session and clears `cfai.sid`; otherwise deletes one DB session owned by the user.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing or not owned), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: deleting another user's session returns 404 (ownership enforced by `sess->>'userId'`).

#### GET /api/v1/users/me/activity

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `ActivityController.list`; query validated by `activityQuerySchema`.
- Query: optional `limit` coerced integer 1–100 (default 20); optional `cursor` trimmed 1–300 chars (opaque base64url `ISO-createdAt|uuid`); extra query keys are stripped. Invalid cursor format returns `422 VALIDATION_ERROR` from audit service.
- Success: `200 OK` with `{"data":{"events":[{"id","event","ip","userAgent","createdAt"}],"nextCursor":string|null}}`; newest first, millisecond-truncated `created_at` plus UUID id. Event values: `signup`, `login`, `login_failed`, `logout`, `password_changed`, `password_reset`, `email_change_requested`, `email_changed`, `google_linked`, `google_unlinked`, `account_deactivated`, `account_reactivated`, `account_deleted`.
- Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only security audit log; `nextCursor` is null when no more rows.

#### GET /api/v1/users/me/export

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `ExportController.download`; query validated by `exportQuerySchema`.
- Query: optional `format` enum `json|csv` (default `json`); extra query keys are stripped.
- Success: `200 OK` raw attachment (not envelope) with `Cache-Control: no-store, private`, `Content-Disposition: attachment; filename="upsolve-export-YYYY-MM-DD.json|csv"`, and `Content-Type: application/json; charset=utf-8` (JSON) or `text/csv; charset=utf-8` (CSV). CORS exposes `Content-Disposition`.
  - JSON: `{exportedAt, profile, preferences, analyses}`; `profile` is the profile shape (no password hash), `analyses` are all owned records newest first including `fullContent` when present and fields `id`, `userId`, `codeforcesUsername`, `status`, `fullContent`, `errorCode`, `startedAt`, `completedAt`, `createdAt`.
  - CSV header `record_type,username,email,display_name,bio,codeforces_handle,analysis_id,analysis_handle,status,error_code,started_at,completed_at,created_at`; CRLF lines; one `profile` row then one `analysis` row per owned analysis; cells starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'` (formula-injection protection) and quoted when containing comma/quote/newline.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (profile row missing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; no password hashes, API keys, or session secrets are included.

#### DELETE /api/v1/users/me/oauth-accounts/google

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.unlinkGoogle`.
- Body (strict): `password` required (1–72 UTF-8 bytes); must match local password.
- Success: `204 No Content`; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND` (user missing or account not linked), `409 LOCAL_PASSWORD_REQUIRED` (Google-only account with null password hash), `422 VALIDATION_ERROR` (including missing/malformed password), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: unlinks the Google identity inside a transaction after current-password check; records audit `google_unlinked`.

### Avatar details

#### GET /api/v1/avatars/:userId

- Auth/CSRF/rate: public; no CSRF; rate category `profile-read` (anonymous user key falls back to IP). Handler: `AvatarController.get`; params validated by `avatarParamsSchema`; router mounted separately on `/api/v1/avatars` when `avatarRouter` dependency is present (runtime always provides it).
- Path: `userId` must be a UUID (`422 VALIDATION_ERROR` otherwise). Query: `?v=<avatarKey>` accepted and ignored; body none.
- Success: `200 OK` raw image bytes; headers `Content-Type: image/jpeg|image/png|image/webp` derived from stored key extension, `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: public, max-age=300, stale-while-revalidate=60`. Not a JSON envelope.
- Errors: `404 NOT_FOUND` (no avatar key/file), `422 VALIDATION_ERROR` (invalid UUID), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: browser-cacheable public route; no cookie required.

### Analysis details

#### POST /api/v1/analyses

- Auth/CSRF/rate: `A` at route; verified email is enforced inside `PostgresAnalysisRepository.createAndStart` and missing verification returns `403 EMAIL_VERIFICATION_REQUIRED`; CSRF required; rate category `analysis-create` (3/hour/user + 10/hour/IP). Handler: `AnalysisController.create`.
- Headers/body: `Content-Type: application/json`, `Accept: text/event-stream`, optional `Idempotency-Key` (trimmed 1–128 chars matching `[A-Za-z0-9._:-]+`; invalid -> `422 VALIDATION_ERROR` before streaming). Body is strict `createAnalysisSchema`: optional `codeforcesUsername` (trimmed 3–24 chars `[A-Za-z0-9_-]+`), optional `aiProvider` (enum `gemini|xai|deepseek|opencode|custom`), optional `aiModel` (trimmed 1–128 chars); `aiProvider` and `aiModel` must be provided together, otherwise `422 VALIDATION_ERROR`. Extra fields fail validation.
- Handle resolution: omitted `codeforcesUsername` falls back to saved profile `codeforcesHandle`; if neither exists, `422 VALIDATION_ERROR` ("A Codeforces username is required.") before streaming.
- Idempotency: per user + key. Reusing a key returns the existing analysis (`created:false`) if handle matches; the stream emits `meta` for the existing analysis ID and replays terminal events, waiting via polling while it is still pending/processing. Reusing a key with a different resolved handle returns `409 IDEMPOTENCY_CONFLICT` before streaming. AI selection is used only for a newly created run; replayed runs keep the original result.
- Success: `200 OK` SSE response (not JSON) with headers `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`. Frames are `event: <name>\ndata: <single-line JSON>\n\n`: `meta` first (`{analysisId,status:"processing",createdAt}`), then zero or more `progress` (`{stage,progress,message,section?}`), `section` (`{section,output}`), optional `: heartbeat` comment every 15s, and terminal `complete` (`{analysisId,status:"completed",completedAt,reportUrl}`) or `error` (`{code,message,retryable,stage,section?}`). Full protocol: [SSE_PROTOCOL.md](SSE_PROTOCOL.md).
- Errors before streaming: `400 BAD_REQUEST`, `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 CSRF_INVALID`, `409 IDEMPOTENCY_CONFLICT`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`. Processing failures after headers open are one terminal SSE `error` event; Codeforces/provider failures expose stable safe codes, other errors become `ANALYSIS_FAILED` with `retryable:false` and `stage:"analysis_failed"`.
- Notes: records an owned pending row, transitions to processing before `meta`; on success atomically persists validated full report and only then emits `complete`; failure persists `failed` + sanitized `error_code` and never stores a partial report. Client disconnect does not stop an owned run (discovery via status/history), explicit cancel aborts in-flight work; completion/failure sends async email via outbox when account has email, is not deactivated, and `notifications.analysisEmails` is not false. Optional `aiProvider`/`aiModel` selection is resolved when processing starts; omitted uses saved preference if valid, else server Gemini; an explicit selection without saved credential/allowed model fails the run with SSE `error` (`ANALYSIS_FAILED`) and marks it failed rather than returning a pre-stream 4xx.

#### GET /api/v1/analyses

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.list`; route requires configured history service.
- Query: strict object (`listAnalysesQuerySchema`; unknown query keys fail): optional `limit` coerced integer 1–50 (default 20), optional `cursor` string 1–256 chars (opaque base64url `{createdAt,id}` from `nextCursor`; malformed/mismatched encoding returns `422 VALIDATION_ERROR`).
- Success: `200 OK` with `{"data":{"analyses":[{"id","codeforcesUsername","status","startedAt","completedAt","createdAt"}],"nextCursor":string|null}}`; only the authenticated user's analyses, newest first by millisecond-truncated `created_at` desc then `id` desc; no `fullContent`.
- Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only paginated history.

#### GET /api/v1/analyses/:analysisId/visualizations

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.visualizations`; route requires configured history service.
- Path: `analysisId` must be a UUID (`422 VALIDATION_ERROR` otherwise). Query/body: none.
- Success: `200 OK` with `{"data":{"analysisId":"<uuid>","ratingProgression":[...],"topicSolveRates":[{"tag","attemptedProblems","solvedProblems","solveRate"}],"difficultySolveRates":[{"label","attemptedProblems","solvedProblems","solveRate"}]}}`; chart-ready series derived from the validated stored completed report. Empty source data yields empty arrays.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (also another user's ID), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR` or stored-report-invalid code for corrupted stored content.
- Notes: requires owned analysis with status `completed`; parsing stored `full_content` must match report schema.

#### GET /api/v1/analyses/:analysisId

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.get`; route requires configured history service.
- Path: `analysisId` UUID. Query/body: none.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt","fullContent"}}}`; `errorCode` is null unless failed/cancelled/etc; `fullContent` is null unless status `completed`, in which case it is the complete validated report defined in [ANALYSIS_DATA_CONTRACT.md](ANALYSIS_DATA_CONTRACT.md) (never partial).
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (missing or another user's ID), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / stored-report-invalid.
- Notes: ownership enforced by `user_id`; read-only.

#### DELETE /api/v1/analyses/:analysisId

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisHistoryController.delete`; route requires configured history service.
- Path: `analysisId` UUID. Body: none.
- Success: `204 No Content`; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing/not owned), `409 ANALYSIS_IN_PROGRESS` (only when current status is `processing`), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: deletes the owned analysis row and persisted report (DB cascades `analysis_shares`); a `pending` row is currently deletable because the repository blocks only `processing`; check status if strict processing-only semantics are needed.

#### GET /api/v1/analyses/:analysisId/status

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.status`; route requires configured history service.
- Path: `analysisId` UUID. Query/body: none.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt"}}}`; lightweight polling view without `fullContent`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: clients may disconnect from SSE and poll this route; values include `pending|processing|completed|failed|cancelled` and persisted sanitized `errorCode`.

#### GET /api/v1/analyses/:analysisId/export

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.exportReport`; route requires configured history service.
- Path: `analysisId` UUID. Query: strict object (`exportQuerySchema`; unknown query keys fail): optional `format` enum `markdown` (default) or `csv`.
- Success: `200 OK` raw report attachment with `Content-Type: text/markdown; charset=utf-8` or `text/csv; charset=utf-8` and `Content-Disposition: attachment; filename="analysis-<analysisId>.md|csv"`; CORS exposes `Content-Disposition`. Markdown includes profile/activity/topics/difficulty/strengths/growth/interpretations; CSV has `section,label,metric,value` rows.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / stored-report-invalid.
- Notes: read-only; requires owned completed analysis with valid stored report.

#### POST /api/v1/analyses/:analysisId/cancel

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisController.cancel` (always mounted from `AnalysisService`).
- Path: `analysisId` UUID. Body: none.
- Success: `202 Accepted` with `{"data":{"analysisId":"<uuid>","status":"cancelled"}}`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_ACTIVE` (only pending or processing can be cancelled), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: atomically marks owned pending/processing row `cancelled` (sets `started_at` if null) and aborts any registered in-flight pipeline controller; in-flight handler persists/emits `ANALYSIS_CANCELLED` and sends failure notification with code `ANALYSIS_CANCELLED` (subject to email prefs/deactivation). Terminal analyses return 409; no partial report persisted.

#### POST /api/v1/analyses/:analysisId/retry

- Auth/CSRF/rate: `A` at route (verified check intended via repository null result, see notes); CSRF required; rate category `analysis-write` (10/hour/user + 10/hour/IP). Handler: `AnalysisController.retry` (always mounted).
- Path: `analysisId` UUID. Headers: optional `Idempotency-Key` same validation as create (`422 VALIDATION_ERROR` before stream). Body: same strict `createAnalysisSchema` as create: optional `codeforcesUsername` (validated but handle used for retry is always the original analysis's `codeforcesUsername`), optional `aiProvider` + `aiModel` together (selection for a newly created retry; ignored on replay).
- Success: `200 OK` SSE stream identical in headers, framing, events, heartbeat, terminal semantics to `POST /api/v1/analyses`; returns a new analysis row linked by `retried_from_analysis_id`; original row unchanged.
- Errors before streaming: `400 BAD_REQUEST`, `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (original missing/not owned), `409 ANALYSIS_NOT_RETRYABLE` (original status not `failed` or `cancelled`), `409 IDEMPOTENCY_CONFLICT`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`. Errors after headers open use SSE `error`.
- Notes: `createRetry` inserts a new pending row then transitions to processing; service maps a null result to `403 EMAIL_VERIFICATION_REQUIRED`, but `PostgresAnalysisJobRepository.createRetry` currently does not itself check `users.is_verified` (source/doc caveat). Idempotent replay follows the same wait/replay behavior as create.

#### POST /api/v1/analyses/:analysisId/share

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisShareController.create`; route requires configured share service.
- Path: `analysisId` UUID. Body: none.
- Success: `200 OK` with `{"data":{"share":{"analysisId":"<uuid>","token":"<base64url>","path":"/api/v1/shared/<token>"}}}`; token is 32 random bytes base64url-encoded, no expiry; repeated calls return the existing token.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing/not owned), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: only completed owned analyses can be shared; `createOrGet` is idempotent per analysis; public access via `/shared/:token`.

#### DELETE /api/v1/analyses/:analysisId/share

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisShareController.revoke`; route requires configured share service.
- Path: `analysisId` UUID. Body: none.
- Success: `204 No Content`; deletes any share row for the owned analysis (idempotent; succeeds if none existed); no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing/not owned analysis), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: does not require analysis status `completed`; ownership checked before revoke.

### Contests details

Both contest endpoints: `A` authenticate, no CSRF, rate category `analysis-read`; controller creates an `AbortController` and aborts it on response `close` before completion (cancellation isolated from shared cache loads). `handle` query override is optional and is public Codeforces data: any authenticated user may query any valid handle; cache key is trimmed lowercase handle; omitted override falls back to saved profile `codeforcesHandle` (user missing -> `404 NOT_FOUND`; no saved handle -> `422 CODEFORCES_HANDLE_REQUIRED`). A malformed query `handle` fails route Zod as `422 VALIDATION_ERROR`; a saved/validated handle failing Codeforces client validation returns `422 CODEFORCES_INVALID_HANDLE`. Responses return the canonical Codeforces profile `handle` in `data.handle`.

Analysis/cache rules: only rated contests from `user.rating`; newest first by `ratingUpdateTimeSeconds` desc then `contestId` desc. Per-handle data (`user.info`, `user.rating`, `user.status`) and `contest.list` metadata are cached independently in process memory for 15 minutes; caches allow max 100 handle entries, max 200,000 cached submissions total (insertion-oldest eviction), max 4 pending loads per cache, single-flight per key, caller abort does not cancel the shared loader; cold handle load has a 75,000 ms deadline (`504 CODEFORCES_TIMEOUT`), pending cap returns `503 CODEFORCES_BUSY`. Codeforces client rate-gates 2s between requests, per-request timeout 10s, retries up to 2 (backoff/Retry-After bounded), rejects responses over 5 MB (`CODEFORCES_RESPONSE_TOO_LARGE`), pages submissions in 2,000 chunks up to 50,000 then probes one extra for `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED`. Duplicate submission IDs are checked over the full handle history before contest filtering: exact duplicates dedupe, conflicting rows return `502 CONFLICTING_SUBMISSION_ID`. Malformed metadata (`CODEFORCES_INVALID_RESPONSE`) fails `502`; other metadata failures use last-known-good stale metadata if present, else log and use empty metadata fallback (so `windowSource` may fall back). Submission `author.participantType` is preserved: `CONTESTANT` is official; `PRACTICE`/`VIRTUAL`/`OUT_OF_COMPETITION` are non-official; null/absent falls back to timestamp classification and is approximate. `windowSource` is `contest_metadata` when metadata has `startTimeSeconds` (window `[startTimeSeconds, startTimeSeconds+durationSeconds]` inclusive; official in-contest check uses that window; after-window is `> end`) else `rating_update_cutoff` (window ends at `ratingUpdateTimeSeconds`, `startAt`/`durationSeconds` null; approximate). Problem status: `solved_in_contest` when there is an official accepted submission inside window; otherwise `upsolved` if any accepted submission is non-official or after window; otherwise `unsolved`. `missedOpportunity` is true when status is not `solved_in_contest`; `priority` is `high` when missed and problem rating is known and `<= ratingBefore`, else `medium` (null when solved). `firstAcceptedAt` is lifetime first accepted; `solveDurationSeconds` is only set for in-contest solves; ratios (`acceptanceRate`, `solveRate`) are unrounded quotients in `[0,1]` or `null` when denominator is zero. No database rows are written. Full deterministic contract: [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md).

#### GET /api/v1/contests

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `ContestsController.list`; query validated by `listContestsQuerySchema`.
- Query: strict object (unknown keys fail): optional `handle` (trimmed 3–24 chars `[A-Za-z0-9_-]+`), optional `limit` coerced integer 1–50 (default 20), optional `cursor` string 1–256 chars (opaque base64url JSON `{ratingUpdateTimeSeconds: nonnegative safe int, contestId: positive safe int}`; invalid/malformed cursor returns `422 VALIDATION_ERROR`).
- Success: `200 OK` with `{"data":{"handle":"<canonical>","contests":[{"contestId","contestName","date","ratingBefore","ratingAfter","ratingChange","rank","windowSource","attemptedProblems","solvedProblems","upsolvedProblems","stillUnsolvedProblems","missedOpportunityCount","highPriorityMissedCount","mediumPriorityMissedCount","submissionCount","failedSubmissionCount"}],"nextCursor":string|null}}`; paginated newest first with summary metrics and `windowSource`; `nextCursor` is encoded from last page item when more contests exist.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (session user row missing), `422 VALIDATION_ERROR` (query/cursor/handle), `422 CODEFORCES_HANDLE_REQUIRED`, `422 CODEFORCES_INVALID_HANDLE`, `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `404 CODEFORCES_PROFILE_NOT_FOUND`, `502 CODEFORCES_UNAVAILABLE`, `502 CODEFORCES_HTTP_ERROR`, `502 CODEFORCES_INVALID_RESPONSE`, `502 CODEFORCES_RESPONSE_TOO_LARGE`, `502 CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: handle/public data cached; metadata stale/empty fallback affects `windowSource` but not failure except `CODEFORCES_INVALID_RESPONSE`.

#### GET /api/v1/contests/:contestId

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `ContestsController.get`; params validated by `contestParamsSchema`, then query by `contestDetailQuerySchema`.
- Path: `contestId` coerced positive safe integer (`422 VALIDATION_ERROR` otherwise). Query: strict object optional `handle` same rules as list; unknown keys fail.
- Success: `200 OK` with `{"data":{"handle":"<canonical>","contest":{"contestId","contestName","date","ratingBefore","ratingAfter","ratingChange","rank","startAt","durationSeconds","windowSource","summary":{"attemptedProblems","solvedProblems","missedOpportunityCount","highPriorityMissedCount","mediumPriorityMissedCount","upsolvedProblems","stillUnsolvedProblems","submissionCount","failedSubmissionCount","acceptanceRate","solveRate","averageSolveDurationSeconds","medianSolveDurationSeconds"},"problems":[{"problemIdentity","problemIndex","rating","tags","status","attemptedInContest","solvedInContest","missedOpportunity","priority","wrongAttempts","verdictCounts":{"accepted","failed","unjudged"},"firstAttemptAt","lastAttemptAt","firstAcceptedAt","solveDurationSeconds"}],"missedOpportunities":[{"problemIdentity","problemIndex","rating","tags","priority","wrongAttempts","firstAttemptAt","lastAttemptAt","upsolved","firstAcceptedAt"}]}}}`. `problems` sorted by `problemIndex`, includes only problems attempted in-contest; `missedOpportunities` contains only missed problems sorted priority `high` before `medium`, then `problemIndex`. `rank`, `startAt`, `durationSeconds`, `firstAcceptedAt`, `solveDurationSeconds`, ratios, `average/medianSolveDurationSeconds` may be null; `rating`/priority rules as above.
- Errors: same as list, plus `404 CONTEST_NOT_FOUND` when `contestId` is not in the handle's rated contest history.
- Notes: no DB writes; detail loads handle data + metadata with same cache/timeout rules.

### Shared details

#### GET /api/v1/shared/:token

- Auth/CSRF/rate: public (no cookie/CSRF required); rate category `analysis-read` with anonymous IP fallback for identity limiter. Handler: `AnalysisShareController.getPublic`; params validated by `shareTokenParamsSchema`.
- Path: `token` 1–128 chars matching `[A-Za-z0-9_-]+` (`422 VALIDATION_ERROR` otherwise). Query/body: none.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt","fullContent"}}}` using the same owned-analysis view shape; `fullContent` is the validated complete report.
- Errors: `404 NOT_FOUND` (unknown/revoked token or analysis no longer completed), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / stored-report-invalid.
- Notes: read-only public report; lookup joins only shares whose analysis status is `completed`; revoke via `DELETE /analyses/:analysisId/share` makes token return 404.

### Operations details

All three are registered on the app before `express.json`, session, CSRF, and module routers; they still pass through `requestId`, metrics, helmet, CORS, and global rate limit (120/min/IP), and return plain JSON/text rather than the `{data}`/`{error}` envelope.

#### GET /healthz

- Auth/CSRF/rate: public; no CSRF; global limiter only. Handler: inline in `src/app.ts`.
- Query/body: none.
- Success: `200 OK` with `{"status":"ok"}` (JSON, not `{data}`).
- Errors: `429 RATE_LIMITED` (global limiter); otherwise no service checks.
- Notes: liveness probe; no DB access.

#### GET /readyz

- Auth/CSRF/rate: public; no CSRF; global limiter only. Handler: inline in `src/app.ts`.
- Query/body: none.
- Success: `200 OK` with `{"status":"ready"}` after `readinessCheck` resolves (runtime wiring runs `SELECT 1` against PostgreSQL).
- Errors: `503 Service Unavailable` with `{"status":"not_ready"}` when the readiness check throws; `429 RATE_LIMITED` from global limiter.
- Notes: readiness probe; if `readinessCheck` dependency is omitted, optional-call succeeds and returns ready.

#### GET /metrics

- Auth/CSRF/rate: public; no CSRF; global limiter only. Handler: inline in `src/app.ts`.
- Query/body: none.
- Success: `200 OK` with `Content-Type: text/plain; version=0.0.4; charset=utf-8` and Prometheus exposition body containing `cfai_http_requests_total{method,status}` counters (in-memory) and `cfai_process_uptime_seconds` gauge.
- Errors: `429 RATE_LIMITED` from global limiter.
- Notes: metrics middleware runs before the global limiter and records finished requests; the current `/metrics` request is included on finish, not in its own response.

### AI settings details

All AI routes require authenticated session (`A`); writes require CSRF; GET is `profile-read`, writes are `profile-write`. Responses use the standard `{data}` envelope. Full API keys are write-only; credentials returned mask the key to `keyLast4`.

#### GET /api/v1/ai/settings

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `AiSettingsController.getSettings`.
- Query/body: none.
- Success: `200 OK` with `{"data":{"catalog":{"capabilities":["fast","reasoning","coding"],"tiers":["free","paid"],"providers":[{"id","label","kind","baseUrl","models":[{"id","label","tier","capabilities"}]}]},"credentials":[{"provider","keyLast4","status","lastValidatedAt","baseUrl","customName","customModels"}],"preference":{"provider","model"}|null}}`; catalog providers are `gemini`, `xai`, `deepseek`, `opencode`, `custom` (curated models included; Gemini free presets include `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`, `gemini-flash-latest`, `gemini-3-flash-preview`); credentials sorted by provider; preference is the saved default or null.
- Errors: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; never returns encrypted/full key.

#### PUT /api/v1/ai/keys/:provider

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AiSettingsController.saveKey`; params validated by `aiProviderParamsSchema` (`provider` enum `gemini|xai|deepseek|opencode|custom`), body by `saveAiKeySchema`.
- Path: `provider` must be one of the five provider IDs (else `422 VALIDATION_ERROR`).
- Body (strict): `apiKey` trimmed 4–512 chars; optional `baseUrl` trimmed 1–500; optional `customName` trimmed 1–80; optional `customModels` array max 50 of strict objects `{id: trimmed 1–128 (required), label?: trimmed 1–128, tier?: "free"|"paid", capabilities?: array of "fast"|"reasoning"|"coding" max 3}`. For non-custom providers `baseUrl/customName/customModels` are ignored and stored as null/null/`[]`; for `custom`, `baseUrl` required (`422 AI_BASE_URL_REQUIRED`), `baseUrl` must be `http:`/`https:` with no username/password/query/hash and is normalized by stripping trailing slashes; in production must use HTTPS and resolve via DNS to public addresses only (otherwise `422 AI_BASE_URL_INVALID`); `customName` defaults to `"Custom provider"`; custom models are deduped by trimmed `id` (last wins).
- Success: `200 OK` with `{"data":{"provider","keyLast4","status":"valid","lastValidatedAt":"<ISO>","baseUrl","customName","customModels"}}` (masked credential; `status` is `valid` on successful upsert and `lastValidatedAt` set to now).
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 AI_BASE_URL_REQUIRED`, `422 AI_BASE_URL_INVALID`, `422 AI_KEY_INVALID`, `502 AI_PROVIDER_UNAVAILABLE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: validates key before saving by calling provider's free `GET /models` endpoint (Gemini REST models list with `key=`; OpenAI-compatible `/models` with `Authorization: Bearer`), 10s timeout, redirects manual: 2xx valid; 400/401/403/404 or 3xx -> `422 AI_KEY_INVALID`; network/timeout/5xx -> `502 AI_PROVIDER_UNAVAILABLE`. Invalid keys preserve previously saved key; success encrypts key (`BYOK_ENCRYPTION_KEY`) and upserts per user+provider; does not change saved preference.

#### DELETE /api/v1/ai/keys/:provider

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AiSettingsController.deleteKey`; params validated by `aiProviderParamsSchema`.
- Path: `provider` enum of five provider IDs. Body: none (no body validation).
- Success: `200 OK` with `{"data":{"provider":"<provider>"}}`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR` (invalid provider), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: transaction deletes saved credential for user+provider (idempotent if absent) and simultaneously clears `users.ai_provider/ai_model` only when the saved preference used that provider, resetting default to server Gemini fallback (preference null).

#### PUT /api/v1/ai/preference

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AiSettingsController.setPreference`; body validated by `aiPreferenceSchema`.
- Body (strict): `provider` enum `gemini|xai|deepseek|opencode|custom`, `model` trimmed 1–128.
- Success: `200 OK` with `{"data":{"provider":"<provider>","model":"<model>"}}`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 AI_PROVIDER_NOT_CONFIGURED` (no saved credential for provider), `422 AI_MODEL_INVALID` (model not in catalog for non-custom provider or not in saved custom provider's `customModels` list), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: saves default provider/model on the user row after checking saved credential and allowed model; no provider network validation here. Analysis runs without explicit `aiProvider/aiModel` use this preference when valid, else server Gemini (`GOOGLE_GENAI_API_KEY`/`GOOGLE_GENAI_MODEL`); explicit per-run selection requires a saved credential and allowed model.
