# API endpoint contract

**Status:** contract for the implemented API. The routes are mounted by the application; the examples below describe the current behavior.

## Conventions

- Base path: `/api/v1`; JSON field names are camelCase.
- JSON success envelope: `{"data": ...}`. Error envelope: `{"error":{"code":"...","message":"..."}}`; `details` may appear for safe field-level validation errors.
- Unless noted, JSON requests use `Content-Type: application/json`, and clients send `Accept: application/json`.
- Browser requests use `credentials: "include"` and an `Origin` matching `FRONTEND_URL` or an allowed `CORS_ORIGINS` entry. All `POST`, `PUT`, `PATCH`, and `DELETE` requests require `X-CSRF-Token` obtained from `GET /auth/csrf`.
- Authenticated requests send the `cfai.sid` session cookie. Identity always comes from the session, never a request body.
- Authenticated sessions and the session cookie share a seven-day non-rolling lifetime from local or Google login (to avoid store writes on every response); account linking does not extend the lifetime. Login rotates the session ID while preserving the session-bound CSRF token.
- Codes `VALIDATION_ERROR` (422), `AUTH_REQUIRED` (401), `FORBIDDEN`/`CSRF_INVALID` (403), `NOT_FOUND` (404), `CONFLICT`/`LAST_ADMIN_REQUIRED`/`ANALYSIS_NOT_COMPLETED`/`ANALYSIS_IN_PROGRESS`/`ANALYSIS_STATE_CONFLICT` (409), `RATE_LIMITED` (429), and `INTERNAL_ERROR` (500) use the error envelope. Analysis Intelligence codes: `COMPARE_HANDLE_MISMATCH` (422), `COMPARE_INCOMPATIBLE` (422); `ANALYSIS_SELECTION_EMPTY` is emitted as an SSE `error` event (not a pre-stream HTTP status) and persisted as the failed analysis `error_code`. RBAC-specific codes: `FORBIDDEN` (403 wrong/missing role, unverified, or deactivated), `LAST_ADMIN_REQUIRED` (409), `ROLE_NOT_ELIGIBLE` (422), `COACH_LINK_NOT_ELIGIBLE` (422). Training-specific codes: `TRAINING_ANALYSIS_REQUIRED` (422 regenerate with no completed analysis or FK race when the analysis/user was deleted), `CODEFORCES_TIMEOUT` (504 regenerate/sync). `Retry-After` is returned and exposed for 429.
- Invalid JSON is `400 BAD_REQUEST`; a JSON body over the 100 KB parser limit is `413 PAYLOAD_TOO_LARGE`; unsupported request charset or content encoding is `415 UNSUPPORTED_MEDIA_TYPE`; other exposed body-parser 4xx errors are mapped to standard envelope codes (`400 BAD_REQUEST`, `403 FORBIDDEN`, `413 PAYLOAD_TOO_LARGE`, `415 UNSUPPORTED_MEDIA_TYPE`, or `BAD_REQUEST` for other 4xx statuses).
- Global limiter: 600 requests/minute/IP anti-abuse floor plus 120 requests/minute per authenticated user (anonymous requests use the IP floor only). Route categories: `auth` 30/min/IP; `signup` 30/15min/IP + 5/15min normalized email; `login` 30/min/IP + 5/min normalized account (failure-only counting via `skipSuccessfulRequests`); `two-factor` 20/15 min/IP + 5/15 min normalized account (failure-only); `oauth` 30/15 min/IP; `verification` 20/15 min/IP + 5/15 min normalized account; `recovery` 20/15 min/IP + 5/15 min normalized account (counts every attempt because forgot-password always returns 202); `csrf` 60/min/IP; `profile-read` 60/min/user + IP; `profile-write` 20/min/user + IP; `account-export` 10/hour/user + 20/hour/IP; `analysis-create` 10/hour/user and 20/hour/IP; `analysis-read` 60/min/user + IP; `analysis-write` 10/hour/user + IP; `training-item-write` 60/hour/user and 120/hour/IP; `training-plan-write` 3/hour/user and 6/hour/IP; `training-sync-write` 10/hour/user and 20/hour/IP (dedicated stricter sync quota). `/auth/login` and `/auth/reactivate` use `login`; both `/auth/login/two-factor*` routes use `two-factor` (separate from email verification); signup uses `signup`; logout uses `auth`. Login resolves username/email to one canonical email when the DB resolver is configured so the identity bucket is not doubled. Verification issuance (resend, forgot, email change, two-factor) enforces a 60-second per-user/purpose cooldown in addition to rate limits; signup collisions inside the cooldown reuse the existing pending code and send at most one claim mail. Forgot-password keeps timing/HMAC work for unknown addresses but sends mail only to known accounts. When `REDIS_URL` is configured, all limiters use the shared Redis store; connect is bounded to 2 seconds and each Redis command has a 500ms timeout with `rejectInFlight`, errors/timeouts/end events trip a 30-second failure circuit breaker that destroys the client; auth-sensitive buckets (`auth`, `signup`, `login`, `two-factor`, `oauth`, `verification`, `recovery`, `csrf`) fail **closed** with 429 when Redis is configured but unavailable, while non-auth categories fall back to in-memory. Without `REDIS_URL`, limiters stay process-local.

## Authentication

### `GET /api/v1/auth/csrf`

Returns or creates an anonymous session-bound CSRF token. No authentication required. Rate category: `csrf`. The initial-admin bootstrap middleware runs on all `/api/v1` requests, including this route, before the CSRF-token route/CSRF protection (so the first Vercel API request bootstrap attempt still runs).

**Headers:** `Accept: application/json`; browser `Origin` must be the configured frontend origin.
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"csrfToken":"base64url-session-bound-token"}}
```
**Errors:** `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/signup`

Creates an unverified account and initiates verification delivery. The response does not disclose whether an email or username is already registered. No authentication required. Rate category: `auth`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{username: string (3–32; letters, digits, underscore), email: valid email (max 254), password: string (12–72 UTF-8 bytes)}`. Username and email are normalized to lowercase.
```json
{"username":"coder_17","email":"coder@example.com","password":"correct horse battery"}
```
**Success:** `202 Accepted`.
```json
{"data":{"message":"If registration can proceed, verification instructions will be sent."}}
```
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/email-verifications/confirm`

Consumes a valid email verification code. No authentication required. Rate category: `verification`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{email: valid email, code: exactly six decimal digits}`.
```json
{"email":"coder@example.com","code":"038451"}
```
**Success:** `200 OK`.
```json
{"data":{"message":"Email verified. You can now log in."}}
```
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR` or `INVALID_VERIFICATION_CODE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/email-verifications/resend`

Requests another verification message without disclosing account existence. No authentication required. Rate category: `verification`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{email: valid email}`.
```json
{"email":"coder@example.com"}
```
**Success:** `202 Accepted`.
```json
{"data":{"message":"If the account needs verification, instructions will be sent."}}
```
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/login`

Progressive per-account failed-login lockout returns `429 ACCOUNT_LOCKED` while locked (5 failures -> 1 minute, 10 -> 15 minutes, 25 -> 24-hour lockout + `account_locked` audit event and email). Successful login clears the failure counter.

Authenticates a verified account, regenerates the session ID, and sets the session cookie. No prior authentication required. Rate category: `login`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{identifier: username or email, password: string}`.
```json
{"identifier":"coder_17","password":"correct horse battery"}
```
**Success:** `200 OK`; sets `HttpOnly` cookie `cfai.sid` and returns `{"data":{"user":{...publicUser}}}`. If two-factor authentication is enabled, returns `202 Accepted` without a session, emails a 6-digit code, and returns a signed, time-limited `challengeToken` bound to the password-verified challenge:
```json
{"data":{"twoFactorRequired":true,"email":"coder@example.com","challengeToken":"signed-challenge-token"}}
```
```json
{"data":{"user":{"id":"62f7c315-7fd0-4b13-8ab0-fcc04fe2c9b0","username":"coder_17","email":"coder@example.com","role":"user","isVerified":true,"twoFactorEnabled":false,"createdAt":"2026-01-03T10:15:00.000Z"}}}
```
`publicUser` includes `role` (`user|admin|coach`) and `twoFactorEnabled` in login, verify-two-factor, reactivate, and profile responses. `challengeToken` must be sent to verify or resend the login code.
**Errors:** `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 EMAIL_VERIFICATION_REQUIRED` or `ACCOUNT_DEACTIVATED` or `CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`. Deactivated local accounts return `403 ACCOUNT_DEACTIVATED`; self-deactivated Google-linked accounts reactivate on successful Google login, while admin-deactivated Google-only accounts stay blocked until admin reactivation.

### `POST /api/v1/auth/login/two-factor`

Completes a two-factor login started by `POST /auth/login`. No prior authentication required. Rate category: `two-factor`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** strict `{email: valid email, code: exactly six decimal digits, challengeToken: string}`; `challengeToken` is required and must match the challenge issued by `POST /auth/login` (202) or the Google `status=two_factor` redirect, binding the code to that password/Google-verified login attempt.
**Success:** `200 OK`; rotates session, sets `cfai.sid`, records `login` audit, and atomically consumes the single-use persisted challenge row (`two_factor_challenges`). Replaying a consumed challenge returns `422 INVALID_TWO_FACTOR_CHALLENGE` and creates no session, and resend for a consumed challenge is rejected.
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID` or `ACCOUNT_DEACTIVATED` or `EMAIL_VERIFICATION_REQUIRED`, `422 VALIDATION_ERROR` or `INVALID_TWO_FACTOR_CHALLENGE` (invalid/expired/consumed/mismatched challenge token) or `INVALID_VERIFICATION_CODE` (invalid/expired code), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/login/two-factor/resend`

Requests a new login two-factor code without disclosing account existence. No prior authentication required. Rate category: `two-factor`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** strict `{email: valid email, challengeToken: string}`; `challengeToken` from the original password login (202) or Google `two_factor` redirect is required so resend cannot be triggered from email alone.
**Success:** `202 Accepted` with `{"data":{"message":"If two-factor is enabled, a new code will be sent."}}`.
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR` or `INVALID_TWO_FACTOR_CHALLENGE` (invalid/expired/replayed/mismatched challenge token or email/user mismatch; resend requires an active unconsumed database challenge row), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/logout`

Destroys the current server-side session and expires its cookie. Authentication required. Rate category: `auth`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Request body:** none.
**Success:** `204 No Content`; no JSON body.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/reactivate`

Reactivates a soft-deactivated local account with verified credentials. No prior authentication required. Rate category: `login`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{email: valid email, password: string}`.
**Success:** `200 OK`.
```json
{"data":{"user":{"id":"62f7c315-7fd0-4b13-8ab0-fcc04fe2c9b0","username":"coder_17","email":"coder@example.com","role":"user","isVerified":true,"twoFactorEnabled":false,"createdAt":"2026-01-03T10:15:00.000Z","deactivatedAt":null},"message":"Account reactivated. You can now log in."}}
```
**Errors:** `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 CSRF_INVALID` or `ACCOUNT_DEACTIVATED` (admin-deactivated accounts cannot self-reactivate) or `EMAIL_VERIFICATION_REQUIRED`, `409 ACCOUNT_NOT_DEACTIVATED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/password/forgot`

Requests a password-reset message without disclosing whether the email is registered. No authentication required. Rate category: `recovery`. Unknown addresses perform the same HMAC/timing work but do not receive a real reset email.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{email: valid email}`.
```json
{"email":"coder@example.com"}
```
**Success:** `202 Accepted`.
```json
{"data":{"message":"If an account matches, password-reset instructions will be sent."}}
```
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/auth/password/reset`

Consumes a one-time reset token and replaces the password; existing sessions are revoked. No authentication required. Rate category: `recovery`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `X-CSRF-Token`.
**Body schema:** `{email: valid email, token: 43-character base64url token, newPassword: string (12–72 UTF-8 bytes)}`.
```json
{"email":"coder@example.com","token":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","newPassword":"a different secure passphrase"}
```
**Success:** `204 No Content`; user must log in again.
**Errors:** `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR` or `INVALID_RESET_TOKEN`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/auth/google`

Starts Google OpenID Connect authorization-code login with PKCE. No authentication required. Rate category: `oauth`.

**Headers:** browser navigation with `Accept: text/html`; the browser must retain the `cfai.sid` cookie.
**Query/body:** none. Server creates session-bound state, nonce, and PKCE verifier.
**Success:** `302 Found` with `Location` set to Google's authorization endpoint; scopes are `openid email profile`.
```http
HTTP/1.1 302 Found
Location: https://accounts.google.com/o/oauth2/v2/auth?...
```
**Errors:** `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/auth/google/callback`

Handles Google's OAuth callback, validates state/PKCE/nonce and the verified ID token, then creates the authenticated session for login or completes a previously initiated account link. No prior authentication is required for login callbacks; link callbacks require the initiating authenticated session. Rate category: `oauth`.

**Headers:** browser navigation; `Cookie: cfai.sid=...`.
**Query schema:** provider supplies either `{code: string, state: string}` or `{error: string, state: string}`. No request body. Other provider query fields are ignored.
```text
/api/v1/auth/google/callback?code=authorization-code&state=one-time-state
```
**Success:** `302 Found` to the fixed frontend path `/auth/callback` with one of:
- `status=success` after login (session regenerated; no OAuth token returned to the browser). A self-deactivated Google-only account is reactivated automatically and audited as `login` + `account_reactivated`. A Google login matching an existing unverified local email account claims it by mailbox proof (marks verified, links Google, clears any pre-set local password); verified local accounts still return `ACCOUNT_LINK_REQUIRED`.
- `status=linked` after linking.
- `status=two_factor&email=<email>&challengeToken=<token>` when two-factor is enabled; no session is created until the emailed code is verified with `POST /auth/login/two-factor` using `{email, code, challengeToken}`. Google-only accounts have no password login, so their 2FA is enforced through this Google redirect challenge.
```http
HTTP/1.1 302 Found
Location: https://frontend.example/auth/callback?status=success
Set-Cookie: cfai.sid=...; HttpOnly; Path=/; SameSite=Lax
```
**Errors:** callback handling errors redirect to the fixed frontend callback with `status=error&code=<ERROR_CODE>` (never provider error text or tokens), using stable codes such as `OAUTH_FAILED` (Google denial/token failure), `ACCOUNT_LINK_REQUIRED` (existing verified local account not silently linked), `ACCOUNT_DEACTIVATED` (deactivated linked local account or admin-deactivated Google-only account), `EMAIL_VERIFICATION_REQUIRED`, `OAUTH_EMAIL_MISMATCH`, `AUTH_REQUIRED` (expired/missing link session), `BAD_REQUEST` (expired/mismatched state), and `OAUTH_ACCOUNT_CREATE_FAILED`. Malformed callback query validation (`400 BAD_REQUEST`) and pre-handler OAuth rate limiting (`429 RATE_LIMITED`) return JSON before the controller. Admin-deactivated Google-only accounts stay blocked until admin reactivation; deactivated local accounts with linked Google must reactivate with email + password.

### `GET /api/v1/auth/google/link` (and `POST` compatibility)

Starts linking Google to the currently authenticated, verified account. GET is the browser-friendly form (session cookie required, no CSRF); POST `/api/v1/auth/google/link` remains available with CSRF protection. The callback accepts only the same verified email as that account. Authentication required. Rate category: `oauth`.

**Headers:** `Accept: text/html`, `Cookie: cfai.sid=...`; POST also requires `X-CSRF-Token`.
**Request body:** none.
**Success:** `302 Found` to Google's authorization endpoint; completion returns to the fixed frontend callback with `status=linked`.
```http
HTTP/1.1 302 Found
Location: https://accounts.google.com/o/oauth2/v2/auth?...
```
**Errors:** `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` (or `CSRF_INVALID` for POST), `409 OAUTH_ACCOUNT_ALREADY_LINKED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` (callback errors redirect with `status=error&code=...`). An account that already has a Google identity is rejected before redirecting.

## Users

### `GET /api/v1/users/username-available`

Checks whether a username is available for the authenticated account (case-insensitive, normalized lowercase). Authentication required. Rate category: `profile-read`.

**Query:** `username` (3–32 lowercase letters, digits, underscore).
**Success:** `200 OK`.
```json
{"data":{"username":"new_coder_17","available":true}}
```
**Errors:** `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me`

Returns the authenticated user's account profile (`role`, `twoFactorEnabled`, plus identity/settings fields `displayName`, `bio`, `links`, `avatarUrl`, `deactivatedAt`) and the IDs of active, verified, assigned coaches. Authentication required. Rate category: `profile-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"user":{"id":"62f7c315-7fd0-4b13-8ab0-fcc04fe2c9b0","username":"coder_17","email":"coder@example.com","role":"user","isVerified":true,"twoFactorEnabled":false,"createdAt":"2026-01-03T10:15:00.000Z"},"coachIds":["0f8c7a2e-9d6f-4b3a-b2d1-9d5e6f1a2b3c"]}}
```
`coachIds` contains only coaches linked to the user who currently have `role='coach'`, `is_verified=true`, and `deactivated_at IS NULL`.
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND` (user row missing), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me/coaches`

Lists active, verified, assigned coaches for the authenticated student as basic profiles (no `email`, no `deactivatedAt`). Authentication required. Rate category: `profile-read`.

**Success:** `200 OK`.
```json
{"data":{"coaches":[{"id":"0f8c7a2e-9d6f-4b3a-b2d1-9d5e6f1a2b3c","username":"coach_1","role":"coach","codeforcesHandle":"coach_cf","isVerified":true,"createdAt":"2026-01-02T10:15:00.000Z","displayName":"Coach One","bio":"Helps students","links":{"website":null,"github":null,"linkedin":null,"twitter":null,"codeforces":null},"avatarUrl":null}]}}
```
Only rows linked in `coach_students` with coach `role='coach'`, `is_verified=true`, `deactivated_at IS NULL`, ordered by coach `username ASC`. **Errors:** `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `PATCH /api/v1/users/me`

Changes the authenticated user's profile fields. Authentication required. Rate category: `profile-write`.

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Body schema:** strict object with at least one of `username` (3–32 lowercase letters/digits/underscore), `codeforcesHandle` (`3–24` letters/digits/underscore/hyphen or `null`), `displayName` (1–80 or `null`), `bio` (max 500 or `null`), `links` (`{website?,github?,linkedin?,twitter?,codeforces?: http(s) URL max 300 | null}`; partial links merge with existing values).
```json
{"username":"new_coder_17"}
```
**Success:** `200 OK` with updated profile including `role`.
```json
{"data":{"user":{"id":"62f7c315-7fd0-4b13-8ab0-fcc04fe2c9b0","username":"new_coder_17","email":"coder@example.com","role":"user","isVerified":true,"twoFactorEnabled":false,"createdAt":"2026-01-03T10:15:00.000Z"}}}
```
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 CONFLICT`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/email`

Requests an email change after strict re-auth. The new address receives a 6-digit code; the old email stays active for login until confirmation. A 60-second cooldown applies to repeat requests. Authentication required. Rate category: `profile-write`.

**Body schema:** `{email: valid email, password?: string}`; local accounts require `password`; Google-only accounts require a recent (15 minute) Google login and may omit it.
**Success:** `202 Accepted`.
**Errors:** `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` or `REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_UNCHANGED` or `EMAIL_IN_USE`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/email/confirm`

Confirms the new email after strict re-auth with the code and notifies the old address. Authentication required. Rate category: `profile-write`.

**Body schema:** `{code: exactly six decimal digits, password?: string}`; local accounts require `password`; Google-only accounts require a recent (15 minute) Google login and may omit it.
**Success:** `200 OK` with the updated `{data:{user}}` publicUser profile including `role` and `twoFactorEnabled`.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_IN_USE`, `422 INVALID_VERIFICATION_CODE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/password`

Changes the password (current password required) or sets a first password for a Google-only account after recent (15 minute) Google login re-auth. Authentication required. Rate category: `profile-write`.

**Body schema:** `{currentPassword?: string, newPassword: string (12–72 UTF-8 bytes)}`.
**Success:** `204 No Content`; revokes all other serialized sessions in the same transaction (current session kept).
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/users/me`

Hard-deletes the account and cascades user-owned rows (including coach links); all serialized sessions for the user are revoked, `auth_events` rows lose `user_id`/IP/user-agent PII, `admin_audit_events` actor/target metadata snapshots drop email and username PII (and IP/user-agent), and `mail_outbox` rows for the user's email are purged. Local accounts require the current password; Google-only accounts require a recent (15 minute) Google login. Authentication required. Rate category: `profile-write`.

**Body schema:** `{password?: string}` (required for local accounts).
**Success:** `204 No Content` and clears the session cookie.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `409 LAST_ADMIN_REQUIRED` (only active admin), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me/oauth-accounts`

Lists linked OAuth identities. Authentication required. Rate category: `profile-read`.

**Success:** `200 OK`.
```json
{"data":{"accounts":[{"provider":"google","linkedAt":"2026-01-03T10:15:00.000Z"}]}}
```

### `DELETE /api/v1/users/me/oauth-accounts/google`

Unlinks the Google identity. Requires a local password and current-password re-auth; Google-only accounts must set a password first. Authentication required. Rate category: `profile-write`.

**Body schema:** `{password: string}`.
**Success:** `204 No Content`.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `404 NOT_FOUND`, `409 LOCAL_PASSWORD_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/two-factor`

Requests enabling email-OTP two-factor authentication after re-authentication. Local accounts require current `password`; Google-only accounts require recent Google login re-auth. Sends a 6-digit setup code. Authentication required. Rate category: `profile-write`.

**Body schema:** strict `{password?: string}`.
**Success:** `202 Accepted` with `{"data":{"message":"If two-factor setup can proceed, a verification code will be sent."}}`.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID` or `ACCOUNT_DEACTIVATED` or `EMAIL_VERIFICATION_REQUIRED`, `404 NOT_FOUND` (account row missing), `409 TWO_FACTOR_ALREADY_ENABLED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/two-factor/confirm`

Consumes the setup code and enables two-factor authentication. Authentication required. Rate category: `profile-write`.

**Body schema:** strict `{code: exactly six decimal digits}`.
**Success:** `200 OK` with `{"data":{"user":{...publicUser}}}` and `twoFactorEnabled: true`.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (account row missing before/after confirmation), `409 TWO_FACTOR_ALREADY_ENABLED`, `422 INVALID_VERIFICATION_CODE` or `VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/users/me/two-factor`

Disables two-factor authentication after re-authentication. Local accounts require current `password`; Google-only accounts require recent Google login re-auth. Authentication required. Rate category: `profile-write`.

**Body schema:** strict `{password?: string}`.
**Success:** `200 OK` with `{"data":{"user":{...publicUser}}}` and `twoFactorEnabled: false`.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `422 VALIDATION_ERROR`, `404 NOT_FOUND`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/users/me/deactivate`

Soft-deactivates the account after re-authentication. Local accounts require `password`; Google-only accounts require a recent (15 minute) Google login. Revokes all serialized sessions and clears the session cookie. Deactivated users cannot log in (local accounts return `403 ACCOUNT_DEACTIVATED`); analysis emails pause while deactivated. The only active admin is rejected with `409 LAST_ADMIN_REQUIRED`. Authentication required. Rate category: `profile-write`.

**Body schema:** `{password?: string}`.
**Success:** `204 No Content` and clears `cfai.sid`.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` or `INVALID_CURRENT_PASSWORD` or `CSRF_INVALID`, `404 NOT_FOUND`, `409 LAST_ADMIN_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me/preferences`

Returns server-side preferences, or defaults when none are stored. Authentication required. Rate category: `profile-read`.

**Success:** `200 OK {"data":{"preferences":{"theme":"system","language":"en","timezone":"UTC","dateFormat":"mdy","defaultLandingPage":"dashboard","tableDensity":"comfortable","defaultAnalysisStatus":"all","notifications":{"securityAlerts":true,"analysisEmails":true,"weeklySummary":true,"productUpdates":true,"mentions":true}}}}`.

### `PATCH /api/v1/users/me/preferences`

Updates preferences; strict object partial body. `theme`: `system|light|dark`; `language`: `en|ar`; `timezone`: valid IANA timezone; `dateFormat`: `mdy|dmy|ymd`; `defaultLandingPage`: `dashboard|settings`; `tableDensity`: `compact|comfortable`; `defaultAnalysisStatus`: `all|completed|failed|cancelled`; `notifications`: partial booleans (`securityAlerts`, `analysisEmails`, `weeklySummary`, `productUpdates`, `mentions`). Notification objects merge. Authentication required. Rate category: `profile-write`.

**Success:** `200 OK {"data":{"preferences":{...}}}`.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/users/me/preferences`

Resets preferences to defaults without deleting the account. Authentication required. Rate category: `profile-write`.

**Success:** `200 OK` with default preferences in the same envelope; `403 CSRF_INVALID`; `429 RATE_LIMITED`.

### `POST /api/v1/users/me/avatar`

Uploads and replaces the avatar. Multipart field `avatar`; accepted magic-byte types JPEG/PNG/WebP; maximum 2 MB. Authentication required. Rate category: `profile-write`.

**Success:** `200 OK {"data":{"user":{... "role":"user|admin|coach", "avatarUrl":"/api/v1/avatars/<userId>?v=<avatarKey>"}}}` (profile includes `role`).
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `413 AVATAR_TOO_LARGE`, `422 VALIDATION_ERROR` or `AVATAR_INVALID_TYPE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/users/me/avatar`

Removes the avatar file and sets `avatarUrl` to `null`. Authentication required. Rate category: `profile-write`.

**Success:** `200 OK {"data":{"user":{... "role":"user|admin|coach", "avatarUrl":null}}}` (profile includes `role`); `403 CSRF_INVALID`; `401 AUTH_REQUIRED`; `429 RATE_LIMITED`.

### `GET /api/v1/avatars/:userId?v=<avatarKey>`

Public avatar bytes. `:userId` must be a UUID. Requires `v` equal to the current avatar key shown in `avatarUrl` (`404` on mismatch/fetch; `422` when missing); legacy pre-fix rows are lazily re-encoded with sharp so EXIF/GPS metadata is stripped on first read. Returns detected `Content-Type` (`image/jpeg`, `image/png`, or `image/webp`) with `Cross-Origin-Resource-Policy: cross-origin` and `Cache-Control: private, no-store`. No authentication required. Rate category: `profile-read`.

**Success:** `200 OK` raw image bytes with `Content-Type`, `Cross-Origin-Resource-Policy: cross-origin`, and `Cache-Control: private, no-store`.
**Errors:** `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me/sessions`

Lists active sessions for the authenticated account. Authentication required. Rate category: `profile-read`.

**Success:** `200 OK`.
```json
{"data":{"sessions":[{"id":"sess_...","current":true,"ip":"127.0.0.1","userAgent":"Mozilla/5.0","createdAt":"2026-01-03T10:15:00.000Z","lastSeenAt":"2026-01-03T10:15:00.000Z"}]}}
```
**Errors:** `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/users/me/sessions`

Revokes all sessions for the authenticated account except the current session. Authentication required. Rate category: `profile-write`.

**Success:** `200 OK {"data":{"revoked":2}}`; `401 AUTH_REQUIRED`; `403 CSRF_INVALID`; `429 RATE_LIMITED`.

### `DELETE /api/v1/users/me/sessions/:sessionId`

Revokes one owned session. Revoking the current session destroys it and clears the cookie. Authentication required. Rate category: `profile-write`.

**Success:** `204 No Content`; `401 AUTH_REQUIRED`; `403 CSRF_INVALID`; `404 NOT_FOUND` for missing/not-owned session; `422 VALIDATION_ERROR`; `429 RATE_LIMITED`.

### `GET /api/v1/users/me/activity`

Paginated security audit log for the authenticated account. Authentication required. Rate category: `profile-read`.

**Query:** `limit` 1–100 (default 20), `cursor` opaque cursor from `nextCursor`.
**Success:** `200 OK {"data":{"events":[{"id":"uuid","event":"login","ip":"127.0.0.1","userAgent":"Mozilla/5.0","createdAt":"2026-01-03T10:15:00.000Z"}],"nextCursor":"..."}}`. Event values: `signup`, `login`, `login_failed`, `account_locked`, `logout`, `password_changed`, `password_reset`, `email_change_requested`, `email_changed`, `google_linked`, `google_unlinked`, `account_deactivated`, `account_reactivated`, `account_deleted`, `two_factor_enabled`, `two_factor_disabled`, `data_exported`. Cursor compares millisecond-truncated timestamps plus event UUID.
**Errors:** `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/preferences/unsubscribe`

Read-only validation of a weekly digest unsubscribe token. No authentication or CSRF required. Rate category: `profile-read` (unauthenticated: IP bucket).

**Query:** `token` signed HMAC unsubscribe token from the digest link (90-day lifetime).
**Success:** `200 OK {"data":{"valid":true}}`; does not change preferences.
**Errors:** `422 VALIDATION_ERROR` (missing token), `422 INVALID_UNSUBSCRIBE_TOKEN` (invalid or expired token), `429 RATE_LIMITED`.

### `POST /api/v1/preferences/unsubscribe`

Confirms the public opt-out from weekly digest emails. No authentication; exact `Origin` and `X-CSRF-Token` are required (fetch a session CSRF token from `GET /api/v1/auth/csrf`). Rate category: `profile-read` (unauthenticated: IP bucket).

**Body (strict):** `{"token":"..."}` signed HMAC unsubscribe token from the digest link (90-day lifetime).
**Success:** `200 OK {"data":{"weeklySummary":false}}`; idempotent if the user is already opted out.
**Errors:** `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 INVALID_UNSUBSCRIBE_TOKEN` (invalid or expired token), `429 RATE_LIMITED`.

### `POST /api/v1/preferences/unsubscribe/one-click`

RFC 8058 one-click unsubscribe for mail clients (weekly digest `List-Unsubscribe`/`List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers). No authentication, session, `Origin`, or CSRF token required. Rate category: `profile-read` (unauthenticated: IP bucket).

**Token:** `token` query parameter (preferred; URL from `List-Unsubscribe`) or JSON body `{"token":"..."}` signed HMAC unsubscribe token from the digest link (90-day lifetime).
**Success:** `200 OK {"data":{"weeklySummary":false}}`; idempotent if already opted out.
**Errors:** `422 VALIDATION_ERROR` (missing/blank token), `422 INVALID_UNSUBSCRIBE_TOKEN` (invalid or expired token), `429 RATE_LIMITED`.

### `POST /api/v1/users/me/export` (preferred)

Downloads the authenticated account data as an attachment with the step-up password in the JSON body (not in URLs/logs). Authentication, CSRF, and step-up re-authentication required. Rate category: `account-export` (10/hour/user + 20/hour/IP, stricter than `profile-read`).

**Query:** `format` = `json` (default) or `csv`.
**Body (strict, optional):** `password` = current account password for local accounts (`currentPassword` accepted as alias). Google-only accounts (no local password) must have authenticated with Google in the last 15 minutes and may omit the password.
**Success:** `200 OK` with `Cache-Control: no-store, private` and `Content-Disposition: attachment; filename="upsolve-export-YYYY-MM-DD.json|csv"` (CORS exposes `Content-Disposition`). Writes a `data_exported` auth audit event on successful completion.
- JSON: `{exportedAt, profile, preferences, analyses}` where `profile` includes `role` and each analysis includes `fullContent` when present and its persisted `selection` (nullable). Excludes password hashes, API keys, session secrets.
- CSV: header `record_type,username,email,role,display_name,bio,codeforces_handle,analysis_id,analysis_handle,status,error_code,started_at,completed_at,created_at`; both `profile` and `analysis` rows include `role`; one `profile` row followed by one `analysis` row per owned analysis; cells starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'` to prevent spreadsheet formula injection.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `403 REAUTH_REQUIRED` (missing password/step-up), `403 INVALID_CURRENT_PASSWORD`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/users/me/export` (legacy)

Same export behavior with only the `format` query parameter (strict; `password`/`currentPassword` query params are rejected with `422 VALIDATION_ERROR`; no CSRF). Prefer `POST` so the password is carried in the JSON body. Without a password GET works only for Google-only accounts with a recent 15-minute Google login; local-password accounts must use POST. Rate category: `account-export`.
**Success:** `200 OK` with `Cache-Control: no-store, private` and `Content-Disposition: attachment; filename="upsolve-export-YYYY-MM-DD.json|csv"` (CORS exposes `Content-Disposition`). Writes a `data_exported` auth audit event on successful completion.
- JSON: `{exportedAt, profile, preferences, analyses}` where `profile` includes `role` and each analysis includes `fullContent` when present and its persisted `selection` (nullable). Excludes password hashes, API keys, session secrets.
- CSV: header `record_type,username,email,role,display_name,bio,codeforces_handle,analysis_id,analysis_handle,status,error_code,started_at,completed_at,created_at`; both `profile` and `analysis` rows include `role`; one `profile` row followed by one `analysis` row per owned analysis; cells starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'` to prevent spreadsheet formula injection.
**Errors:** `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED` (missing step-up/Google reauth), `422 VALIDATION_ERROR` (including password query params), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

## Analysis

Server-key AI quota is 50 Gemini **section requests** per account per UTC day (~10 full analyses at 5 sections each), with a shared server-wide ceiling of 1,000 section requests/day; `POST /api/v1/analyses` allows up to 10 new analyses/hour/user (20/hour/IP).

Full-analysis Codeforces profile/rating/submission data is cached in process memory by `CachedCodeforcesClient` (separate instances for `AnalysisPipeline` and `TrainingService`) for 15 minutes: max 100 profile and 100 rating entries (entry-count bound), max 4 pending loads per resource, single-flight, caller cancellation isolated, 180-second shared load deadline, and a submission byte budget of 64 MiB estimated (~250k average submissions; 250,000-submission historical bound) using bounded estimated-byte weights. Expired entries are purged on lookup; an oversized single entry is kept after evicting all others and evicted on the next insert. `user.status` paginates in 5,000-row pages until a short page; the safety cap is 250,000 submissions (probes one extra row at the cap and returns `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED` only if present). `CodeforcesHttpClient` caps each response body at 10 MiB (`CODEFORCES_RESPONSE_TOO_LARGE`) and aborted signals without `reason` reject with an `AbortError` fallback. The problemset catalog cache is single-flight for 24h with short failure backoff and bounds its stored catalog to 20,000 problems / 16 MiB estimated (empty/all-malformed catalogs are treated as failures with ~60s backoff), freezing the stored array/items/tags and returning mutable copies. The analysis submission cache (64 MiB estimated) and contest submission cache (64 MiB estimated / 200,000 count cap) are independently bounded for a combined worst-case ~128 MiB of cached submissions. Analysis processing uses 5-minute leases (`lease_owner`/`lease_expires_at`) with owner fencing on completion/failure/cancellation/checkpoint writes; the 60-second heartbeat aborts on lost lease, ownership is rechecked before AI sections and completion, and cross-instance cancel is observed through DB status/lease checks. Stale `pending`/`processing` rows with null/expired leases are claimed with `FOR UPDATE SKIP LOCKED` and resumed with bounded concurrency 4 from `analyses.section_checkpoint` (completed AI sections persist and replay on recovery/retry). An overall 180-second deadline persists retryable `ANALYSIS_TIMEOUT` before the Vercel 300-second `maxDuration` kill, leaving 120 seconds for persistence/notification; the deadline timer clears on exit and completion/failure notifications are awaited.

Codeforces traffic uses separate bounded request gates: analysis (2s interval, queue 8, wait 20s), training (2s, queue 8, wait 20s), problemset (2s, queue 4, wait 15s), and contests (2s, queue 16, wait 30s); `ContestService` uses a dedicated raw `CodeforcesHttpClient` with its own gate and `ContestCache` (10 submission pages / 50k cap).

### `POST /api/v1/analyses`

Creates an owned analysis and streams progress. Authentication and verified email required. `codeforcesUsername` may be omitted when a saved handle exists on the profile. Rate category: `analysis-create` (10/hour/user + 20/hour/IP).

**Headers:** `Content-Type: application/json`, `Accept: text/event-stream`, `Cookie: cfai.sid=...`, `X-CSRF-Token`, optional `Idempotency-Key: 1–128 chars matching [A-Za-z0-9._:-]+`.
**Body schema:** strict object `{codeforcesUsername?: string (3–24; letters, digits, underscore, hyphen), selection?: AnalysisSelection, aiProvider?, aiModel?}`; omit `codeforcesUsername` to use the saved profile handle (missing both returns `422 VALIDATION_ERROR`). Optional strict `selection` is either `{contestIds: number[]}` (1–100 unique positive safe integers, normalized sorted ascending) or `{dateRange:{from:"YYYY-MM-DD",to:"YYYY-MM-DD"}}` (real UTC calendar dates, `from <= to`, inclusive whole UTC days; no future-date or span restriction). Extra or mixed keys are rejected (`422 VALIDATION_ERROR`). Omit `selection` for full-history analysis. Selection filters submissions by `creationTimeSeconds` and rating changes by `ratingUpdateTimeSeconds`; `contestIds` filters both by contest id. Full Codeforces history is fetched internally and then filtered; zero selected submissions does not fail before streaming: after HTTP 200 and SSE `meta`, it emits a terminal `error` event with code `ANALYSIS_SELECTION_EMPTY` (`retryable:false`, `stage:"analysis_failed"`), persists the row as `failed` with that `error_code`, and sends no AI calls. Scoped runs reuse existing AI sections and budget accounting. The normalized selection is persisted on the analysis and included as `metadata.selection` in the report only when scoped.
**Idempotency:** Reusing the same key for the same user and handle replays the existing analysis without recomputing AI sections, regardless of a changed request payload. If it is still processing, the stream waits and emits terminal events once it finishes. Reusing a key with a different handle returns `409 IDEMPOTENCY_CONFLICT`. Retry preserves the original analysis selection (a `selection` in the retry body is ignored).
```json
{"codeforcesUsername":"tourist","selection":{"dateRange":{"from":"2026-01-01","to":"2026-03-31"}}}
```
**Success:** `200 OK`, `Content-Type: text/event-stream; charset=utf-8`; not a JSON response. The exact framing, event payloads, ordering, and disconnect behavior are defined in [SSE_PROTOCOL.md](SSE_PROTOCOL.md).
```text
event: meta
data: {"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","status":"processing","createdAt":"2026-01-03T10:15:00.000Z"}

event: progress
data: {"stage":"fetching_codeforces","progress":5,"message":"Fetching Codeforces activity"}

event: complete
data: {"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","status":"completed","completedAt":"2026-01-03T10:16:00.000Z","reportUrl":"/api/v1/analyses/c4721c7d-5b90-4743-8db9-7ab3dfd95754"}
```
**Errors before streaming:** `400 BAD_REQUEST`, `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` (verified and active account required; deactivated also rejected) or `CSRF_INVALID`, `409 IDEMPOTENCY_CONFLICT` or `ANALYSIS_STATE_CONFLICT` (state changed before start), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`. Upstream or processing errors after the stream opens use the `error` event (including `ANALYSIS_SELECTION_EMPTY`, Codeforces/provider codes, and `ANALYSIS_CANCELLED` for cancel/complete/fail races); no partial report is persisted.

### `GET /api/v1/analyses`

Lists only the authenticated user's analyses, newest first. Authentication required. Rate category: `analysis-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Query schema:** strict object; optional `limit` integer 1–50 (default 20), optional opaque `cursor`, optional `status` enum `pending|processing|completed|failed|cancelled`, optional `handle` exact trimmed case-insensitive Codeforces handle. Unknown query keys fail `422 VALIDATION_ERROR`.
```text
/api/v1/analyses?limit=20&status=completed&handle=tourist&cursor=eyJjcmVhdGVkQXQiOi...
```
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"analyses":[{"id":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","codeforcesUsername":"tourist","status":"completed","selection":{"dateRange":{"from":"2026-01-01","to":"2026-03-31"}},"startedAt":"2026-01-03T10:15:01.000Z","completedAt":"2026-01-03T10:16:00.000Z","createdAt":"2026-01-03T10:15:00.000Z"}],"nextCursor":null}}
```
`selection` is the persisted normalized selection or `null` for a full-history analysis.
**Errors:** `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/analyses/:analysisId`

Retrieves one owned analysis, including its validated full report when complete. Authentication required. Rate category: `analysis-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Path schema:** `analysisId` is a UUID.
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"analysis":{"id":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","codeforcesUsername":"tourist","status":"processing","selection":null,"errorCode":null,"startedAt":"2026-01-03T10:15:01.000Z","completedAt":null,"createdAt":"2026-01-03T10:15:00.000Z","fullContent":null}}}
```
`selection` is the persisted normalized selection or `null` for full history. When `status` is `completed`, `fullContent` is the complete report defined in [ANALYSIS_DATA_CONTRACT.md](ANALYSIS_DATA_CONTRACT.md); it is never partial. Completed `fullContent` reports for new analyses also include optional deterministic `topicStrengthMap` (strong/improving/weak per tag) and optional `recommendedProblems` (Codeforces problem links with deterministic reasons); legacy stored reports may omit them.
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND` (also used for another user's ID), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/analyses/:analysisId/visualizations`

Returns chart-ready series derived from an owned completed report. Authentication required. Rate category: `analysis-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Path schema:** `analysisId` is a UUID.
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","ratingProgression":[{"contestId":1234,"contestName":"Codeforces Round #1234","date":"2026-01-01T00:00:00.000Z","ratingBefore":1500,"ratingAfter":1580,"change":80}],"topicSolveRates":[{"tag":"dp","attemptedProblems":12,"solvedProblems":8,"solveRate":0.6667}],"difficultySolveRates":[{"label":"1400-1599","attemptedProblems":10,"solvedProblems":6,"solveRate":0.6}]}}
```
Empty source data produces empty series. **Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND` (also for another user's ID), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/analyses/:analysisId`

Deletes an owned analysis and its persisted report. Authentication required. A processing analysis must finish or be explicitly cancelled before it can be deleted. Rate category: `analysis-write`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Path schema:** `analysisId` is a UUID.
**Request body:** none.
**Success:** `204 No Content`; no JSON body.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (also for another user's ID), `409 ANALYSIS_IN_PROGRESS`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/analyses/:analysisId/status`

Lightweight polling view for an owned analysis; clients can disconnect from SSE and poll this endpoint. Authentication required. Rate category: `analysis-read`.

**Success:** `200 OK` with `{data:{analysis:{id,codeforcesUsername,status,selection,errorCode,startedAt,completedAt,createdAt}}}` (`selection` is normalized object or `null`).
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/analyses/:analysisId/cancel`

Explicitly cancels an owned `pending` or `processing` analysis, aborting in-flight pipeline work and persisting `cancelled`; completion/failure email notification is sent with code `ANALYSIS_CANCELLED`. Terminal analyses return `409`. Authentication required. Rate category: `analysis-write`.

**Success:** `202 Accepted` with `{data:{analysisId,status:"cancelled"}}`.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_ACTIVE`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/analyses/:analysisId/retry`

Starts a new analysis linked to an owned `failed` or `cancelled` analysis; the original row is unchanged. Streams the same SSE events as `POST /api/v1/analyses`. Optional `Idempotency-Key` supported. Authentication required. Rate category: `analysis-write`.

**Body:** same optional fields as create; the original analysis's normalized `selection` is always preserved and any `selection` in the retry body is ignored. Retry enforces verified and active user (`403 EMAIL_VERIFICATION_REQUIRED` otherwise).
**Success:** `200 OK`, `text/event-stream`; a zero-submission scoped retry follows the same SSE `error` event `ANALYSIS_SELECTION_EMPTY` contract as create.
**Errors before streaming:** `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` or `CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_RETRYABLE`, `IDEMPOTENCY_CONFLICT`, or `ANALYSIS_STATE_CONFLICT`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/analyses/compare`

Owner-only deterministic comparison of two completed owned analyses. Authentication required. No CSRF. Rate category: `analysis-read`.

**Query schema:** strict object with required `baseId` UUID and `targetId` UUID.
**Prerequisites:** both analyses must exist and be owned by the authenticated user (`404 NOT_FOUND` if missing or not owned), both `completed` (`409 ANALYSIS_NOT_COMPLETED`), same user, same Codeforces handle compared case-insensitively, and same `schemaVersion`/`metricVersion` (`422 COMPARE_HANDLE_MISMATCH` or `422 COMPARE_INCOMPATIBLE`). Different selections/date ranges are allowed; no chronological order is required. Identical IDs fail `422 VALIDATION_ERROR`.
**Success:** `200 OK`.
```json
{"data":{"base":{"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","codeforcesUsername":"tourist","createdAt":"2026-01-03T10:15:00.000Z","selection":null,"schemaVersion":"1.0.0","metricVersion":"1.0.0"},"target":{"analysisId":"d5822d8e-6ca1-4854-9a7c-8bc4e0e06865","codeforcesUsername":"tourist","createdAt":"2026-02-03T10:15:00.000Z","selection":{"dateRange":{"from":"2026-02-01","to":"2026-02-28"}},"schemaVersion":"1.0.0","metricVersion":"1.0.0"},"scalar":{"activityMetrics":{"submissionCount":{"base":100,"target":40,"delta":-60,"direction":"down"}},"performanceMetrics":{},"consistencyMetrics":{}},"collections":{"topicStatistics":[{"key":"dp","base":{"tag":"dp"},"target":{"tag":"dp"},"status":"changed"}],"difficultyStatistics":[],"languageStatistics":[],"ratingProgression":[]}}}
```
Scalar metrics include `{base,target,delta,direction}` for each deterministic metric in `activityMetrics`, `performanceMetrics`, and `consistencyMetrics`; `delta` is `target - base` or `null` when either value is null; `direction` is only `up|down|same|unknown`. Collections (`topicStatistics`, `difficultyStatistics`, `languageStatistics`, `ratingProgression`) use the sorted union of keys with `base`/`target` item or `null` and `status` `added|removed|changed|unchanged`. Comparison is deterministic only (no new AI sections, cache, or PDF output).
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND` (missing or not owned), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR` (invalid query or same IDs), `422 COMPARE_HANDLE_MISMATCH`, `422 COMPARE_INCOMPATIBLE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `POST /api/v1/analyses/bulk-delete`

Atomically deletes selected owned analyses. Authentication required. CSRF required. Rate category: `analysis-write`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Body schema:** strict object `{analysisIds: UUID[]}` with 1–100 unique UUIDs. Extra keys fail `422 VALIDATION_ERROR`.
```json
{"analysisIds":["c4721c7d-5b90-4743-8db9-7ab3dfd95754","d5822d8e-6ca1-4854-9usca-8bc4e0e06865"]}
```
**Success:** `200 OK` with `{data:{deletedIds:[...]}}` returned in input order.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (any ID missing or not owned; none deleted), `409 ANALYSIS_IN_PROGRESS` (any selected analysis is `processing`; none deleted), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`. Deletion is owner-only and atomic; `pending` analyses are deletable.

### `GET /api/v1/analyses/:analysisId/export`

Exports an owned completed report. Query: `format=markdown` (default), `format=csv`, or `format=pdf`. Authentication required. Rate category: `analysis-read`.

**Success:** `200 OK` with `Content-Type: text/markdown; charset=utf-8`, `text/csv; charset=utf-8`, or `application/pdf` and an attachment `Content-Disposition` (`analysis-<id>.md|csv|pdf`). Markdown includes profile/activity, topics/difficulty tables, languages, topic strength, recommended problems, strengths/growth/AI interpretations, plus `Selection: ...` when scoped, and escapes Markdown/HTML metacharacters, pipes, and newlines in untrusted/free text; CSV has `section,label,metric,value` rows including `metadata.selection` (when scoped), `language`, `topicStrength`, and `recommendedProblem` rows; PDF is a paginated WinAnsi-encoded text-rendered attachment of the same Markdown report (Helvetica/Courier text). Accented Latin renders via WinAnsi/CP1252; if text contains characters outside WinAnsi (for example Arabic), they are replaced with `?` and the response includes `X-Export-Warning: PDF_UNICODE_UNSUPPORTED: <n> character kind(s) outside WinAnsi replaced with ?.` Scoped reports include `metadata.selection`.
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/analyses/:analysisId/share`

Returns the current revocable share (or `null`) for an owned completed analysis. Shares expire after 90 days (`expiresAt`). Authentication required. Rate category: `analysis-read`.

**Success:** `200 OK` with `{"data":{"share":null}}` when not shared, or:
```json
{"data":{"share":{"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","token":"base64url-token","path":"/api/v1/shared/base64url-token","createdAt":"2026-01-03T10:16:00.000Z","expiresAt":"2026-04-03T10:16:00.000Z"}}}
```
**Errors:** `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

### `POST /api/v1/analyses/:analysisId/share`

Creates, returns, or renews (when expired) the revocable share token for an owned completed analysis. Expires after 90 days (`expiresAt`). Authentication required. Rate category: `analysis-write`.

**Success:** `200 OK`.
```json
{"data":{"share":{"analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","token":"base64url-token","path":"/api/v1/shared/base64url-token","createdAt":"2026-01-03T10:16:00.000Z","expiresAt":"2026-04-03T10:16:00.000Z"}}}
```
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `DELETE /api/v1/analyses/:analysisId/share`

Revokes the share token for an owned analysis (idempotent). Authentication required. Rate category: `analysis-write`.

**Success:** `204 No Content`.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/shared/:token`

Public read-only completed analysis report by share token; no cookie or CSRF required. Returns `404 NOT_FOUND` when the share is expired or the owner is deactivated. Rate category: `analysis-read`.

**Success:** `200 OK` with `{data:{analysis}}` using the same owned-analysis view shape.
**Errors:** `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

## Contest performance

Deterministic, participant-aware contest analysis for authenticated users. Both endpoints use `{"data": ...}` envelopes and rate category `analysis-read`. `handle` is optional on both endpoints and falls back to the user's saved `codeforcesHandle`; when neither exists the API returns `422 CODEFORCES_HANDLE_REQUIRED`. A malformed query `handle` fails route Zod validation as `422 VALIDATION_ERROR`; `422 CODEFORCES_INVALID_HANDLE` applies to validated/saved handles reaching Codeforces client validation. Handle overrides read public Codeforces data: any authenticated user may query any valid handle, and the cache shares public normalized history by trimmed lowercase handle. Only rated contests from Codeforces `user.rating` are listed, newest first. `ContestService` uses the raw `CodeforcesHttpClient` (not the analysis cache) with its own `ContestCache`. Per-handle data and `contest.list` metadata are cached independently in process memory for 15 minutes. Cache limits: max 100 handles, max 200,000 cached submissions total, max 4 pending handle loads, single-flight per key, insertion-oldest eviction, expired entries evicted on lookup, caller cancellation isolated from shared loader; cold loads have a 180-second deadline aligned with `vercel.json` `maxDuration`. No database rows are written and no schema changes are required. Normalized submissions preserve `author.participantType`: only `CONTESTANT` is official; `PRACTICE`, `VIRTUAL`, and `OUT_OF_COMPETITION` are non-official; null/absent falls back to timestamp classification and is approximate. Problem status: `solved_in_contest` for official accepted in-contest; otherwise `upsolved` if any accepted submission is non-official or after the contest window; otherwise `unsolved`. `firstAcceptedAt` remains lifetime first accepted; `missedOpportunity` is true when status is not `solved_in_contest`. Duplicate submission IDs are validated over the full handle history before contest filtering: exact duplicates dedupe and conflicting rows return `502 CONFLICTING_SUBMISSION_ID`. Malformed metadata (`CODEFORCES_INVALID_RESPONSE`) fails `502`; other Codeforces metadata errors reuse last-known-good metadata, else log and use an empty fallback; non-Codeforces programming errors fail `500`. Ratios are unrounded quotients in `[0, 1]`. Full deterministic rules and response definitions are in [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md).

### `GET /api/v1/contests/icpc`

Lists Codeforces Gym contests whose `type` is `ICPC`. Public (no authentication, no CSRF). Rate category: `profile-read`.

**Headers:** `Accept: application/json`.
**Success:** `200 OK`.
```json
{"data":{"contests":[{"contestId":100,"name":"ICPC Gym 100","phase":"FINISHED","startTimeSeconds":1700000000,"durationSeconds":18000,"url":"https://codeforces.com/gym/100"}]}}
```
Reads Codeforces `contest.list?gym=true`, keeps only `type === "ICPC"`, orders by `startTimeSeconds` descending (null last, tie `contestId` descending), and caps at 50 items. The result is cached in process memory for 1 hour with single-flight, max 50 stored items, and 30-second failure backoff. `phase` and `startTimeSeconds` may be null.
**Errors:** `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/contests`

Lists the selected handle's rated contests newest first with summary metrics and `windowSource`. Authentication required. Rate category: `analysis-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Query schema:** optional `handle` (3–24 letters, digits, underscore, hyphen; omitted falls back to saved handle), optional `limit` integer 1–50 (default 20), optional opaque `cursor` (max 256 characters) from a previous page.
**Success:** `200 OK` (example with `limit=1`; more contests exist on the next page).
```json
{"data":{"handle":"tourist","contests":[{"contestId":1900,"contestName":"Codeforces Round 900 (Div. 1)","date":"2023-09-28T15:35:00.000Z","ratingBefore":3500,"ratingAfter":3490,"ratingChange":-10,"rank":12,"windowSource":"contest_metadata","attemptedProblems":3,"solvedProblems":2,"upsolvedProblems":1,"stillUnsolvedProblems":0,"missedOpportunityCount":1,"highPriorityMissedCount":0,"mediumPriorityMissedCount":1,"submissionCount":6,"failedSubmissionCount":4}],"nextCursor":"eyJyYXRpbmdVcGRhdGVUaW1lU2Vjb25kcyI6MTY5NTkxNTMwMCwiY29udGVzdElkIjoxOTAwfQ"}}
```
**Errors:** `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR` (query/cursor; malformed query `handle` returns this generic code), `422 CODEFORCES_HANDLE_REQUIRED`, `422 CODEFORCES_INVALID_HANDLE` (validated/saved handle fails client validation), `404 CODEFORCES_PROFILE_NOT_FOUND`, `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`/`CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY` (pending handle-load cap), `504 CODEFORCES_TIMEOUT` (180-second cold-load deadline), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/contests/:contestId`

Returns deterministic participant-aware performance analysis for one rated contest. Authentication required. Rate category: `analysis-read`.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Path schema:** `contestId` positive integer.
**Query schema:** optional `handle`, same validation, authorization, and fallback as the list endpoint.
**Success:** `200 OK`.
```json
{"data":{"handle":"tourist","contest":{"contestId":1900,"contestName":"Codeforces Round 900 (Div. 1)","date":"2023-09-28T15:35:00.000Z","ratingBefore":3500,"ratingAfter":3490,"ratingChange":-10,"rank":12,"startAt":"2023-09-28T13:35:00.000Z","durationSeconds":7200,"windowSource":"contest_metadata","summary":{"attemptedProblems":3,"solvedProblems":2,"missedOpportunityCount":1,"highPriorityMissedCount":0,"mediumPriorityMissedCount":1,"upsolvedProblems":1,"stillUnsolvedProblems":0,"submissionCount":6,"failedSubmissionCount":4,"acceptanceRate":0.3333333333333333,"solveRate":0.6666666666666666,"averageSolveDurationSeconds":1260,"medianSolveDurationSeconds":1260},"problems":[{"problemIdentity":"1900:A","problemIndex":"A","rating":3200,"tags":["dp","graphs"],"status":"solved_in_contest","attemptedInContest":true,"solvedInContest":true,"missedOpportunity":false,"priority":null,"wrongAttempts":1,"verdictCounts":{"accepted":1,"failed":1,"unjudged":0},"firstAttemptAt":"2023-09-28T13:40:00.000Z","lastAttemptAt":"2023-09-28T14:02:00.000Z","firstAcceptedAt":"2023-09-28T14:02:00.000Z","solveDurationSeconds":1320},{"problemIdentity":"1900:B","problemIndex":"B","rating":3600,"tags":["constructive"],"status":"upsolved","attemptedInContest":true,"solvedInContest":false,"missedOpportunity":true,"priority":"medium","wrongAttempts":2,"verdictCounts":{"accepted":1,"failed":2,"unjudged":0},"firstAttemptAt":"2023-09-28T13:55:00.000Z","lastAttemptAt":"2023-09-29T08:00:00.000Z","firstAcceptedAt":"2023-09-29T08:00:00.000Z","solveDurationSeconds":null},{"problemIdentity":"1900:C","problemIndex":"C","rating":3300,"tags":["greedy"],"status":"solved_in_contest","attemptedInContest":true,"solvedInContest":true,"missedOpportunity":false,"priority":null,"wrongAttempts":1,"verdictCounts":{"accepted":1,"failed":1,"unjudged":0},"firstAttemptAt":"2023-09-28T14:20:00.000Z","lastAttemptAt":"2023-09-28T14:40:00.000Z","firstAcceptedAt":"2023-09-28T14:40:00.000Z","solveDurationSeconds":1200}],"missedOpportunities":[{"problemIdentity":"1900:B","problemIndex":"B","rating":3600,"tags":["constructive"],"priority":"medium","wrongAttempts":2,"firstAttemptAt":"2023-09-28T13:55:00.000Z","lastAttemptAt":"2023-09-29T08:00:00.000Z","upsolved":true,"firstAcceptedAt":"2023-09-29T08:00:00.000Z"}]}}}
```
`windowSource` is `contest_metadata` or `rating_update_cutoff`; list items and detail both include it, and fallback is approximate. Per-problem status is `solved_in_contest`, `upsolved`, or `unsolved` as defined above. `firstAcceptedAt` is lifetime first accepted; missed-opportunity priority is `high` when the problem rating is at or below the pre-contest rating, otherwise `medium`. `missedOpportunities` contains only missed problems, ordered by priority then problem index. `acceptanceRate` and `solveRate` are unrounded ratios in `[0, 1]` or `null`.
**Errors:** same as list plus `404 CONTEST_NOT_FOUND` when `contestId` is not in the handle's rated contest history.

## RBAC roles (`/api/v1/admin`, `/api/v1/coach`)

Single global `role` stored as `text NOT NULL DEFAULT 'user'` with check `user | admin | coach` (migration 009; not a PostgreSQL enum type); fixed capabilities, no custom roles, permissions, or role hierarchy. `admin` and `coach` are exclusive (`createRequireRole` / `requireRole('admin'|'coach')`); all admin routes require `A + admin`, all coach routes require `A + coach`. Guards run `authenticate` then reload `role`, `is_verified`, and `deactivated_at` from PostgreSQL on every request: missing user row -> `401 AUTH_REQUIRED`; wrong role, unverified, or deactivated -> `403 FORBIDDEN`. Existing `/api/v1/analyses*`, `/api/v1/contests*`, and self-service `/api/v1/users/me*` routes remain available to any authenticated user; admin `/api/v1/admin/analyses*` is a separate read-only admin view, while admins retain self-service `/api/v1/analyses*`. See [SECURITY.md](SECURITY.md) for the model, alternatives, risks, and implementation readiness details, and [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) for schema/index/lock details.

**Role exposure:** `role` is included in `publicUser` (`POST /api/v1/auth/login`, `POST /api/v1/auth/reactivate`), `GET /api/v1/users/me` (alongside `coachIds`), `PATCH /api/v1/users/me`, `POST/DELETE /api/v1/users/me/avatar`, `POST /api/v1/users/me/email/confirm`, admin user list/detail/coach links/coach-link students, coach student lists/profiles, JSON export `profile`, and the CSV `role` column on both profile and analysis rows. It is absent from `204`/`202`/no-user-body endpoints and `GET /api/v1/users/me/oauth-accounts`. Admin user responses include `email` and `deactivatedAt`; coach-facing profiles and `GET /api/v1/users/me/coaches` omit both. `GET /api/v1/users/me` `coachIds` and `GET /api/v1/users/me/coaches` share the active assigned coach predicate: link + coach `role='coach'` + `is_verified=true` + `deactivated_at IS NULL`, ordered coach `username ASC`.

**Bootstrap:** `INITIAL_ADMIN_EMAIL` is optional (empty string treated as unset; trimmed/lowercased and validated as an email when set). `RoleBootstrapService` runs at startup on non-Vercel runtimes and in middleware on all `/api/v1` requests (including `GET /api/v1/auth/csrf`) before the CSRF-token route, under transaction advisory lock `pg_advisory_xact_lock(740001)` (`RBAC_ADMIN_ADVISORY_LOCK_SQL`). If an active admin (`role='admin' AND deactivated_at IS NULL`) exists, or no matching active verified user exists, nothing changes. When no active admin exists and a matching active verified user exists with the same lowercased email, that user is promoted to `admin` and audited `admin_bootstrapped` (actor null, target = promoted user snapshot, metadata includes `{email}`, null IP/user-agent). Outcomes are `promoted`, `admin_exists` (cached per process), and `no_candidate` (retries with a 30-second cooldown and logs a warning); no default admin password exists. Bootstrap shares lock `740001` and the last-active-admin invariant with admin changeRole/deactivate and self deactivate/delete.

**Mutation precedence, idempotence, and audit:** Missing target is `404 NOT_FOUND`. State-changing admin mutations write one `admin_audit_events` row in the same transaction with request IP/User-Agent (User-Agent truncated to 512 chars) and metadata containing action fields plus `actor` and `target` keys holding `{id,username,email}` identity snapshots (`admin_bootstrapped` metadata `{email, actor:null, target:{...}}`; `role_changed {fromRole,toRole}`; `user_sessions_revoked {revokedSessions}`; `user_deactivated` with actor/target snapshots and `{previousDeactivatedByAdmin:false}` when upgrading a self-deactivated account; `user_reactivated` with actor/target snapshots; `coach_link_assigned` / `coach_link_unassigned {coachId,studentId}` targeting the student). No-op mutations return success with no audit. For `PATCH /api/v1/admin/users/:userId/role`: same-role PATCH returns idempotent `200` no-op **before** eligibility/last-admin (even unverified/deactivated target); active admin demotion to `user`/`coach` runs the last-active-admin guard **before** eligibility, so the sole unverified active admin demoted to `coach` returns `409 LAST_ADMIN_REQUIRED`; setting `admin`/`coach` on a real change requires active verified target (`is_verified=true`, `deactivated_at IS NULL`) else `422 ROLE_NOT_ELIGIBLE`; demotion to `user` is allowed. Deactivate: already admin-deactivated (`deactivated_by_admin=true`) is idempotent `200` no-op before session deletion/audit; a self-deactivated account (`deactivated_by_admin=false`) is upgraded to admin-deactivated (sets flag, revokes sessions, audits `user_deactivated`); sole active admin `409`. Reactivate: already active idempotent `200` no-op no audit; clears `deactivated_at` and `deactivated_by_admin` (+ `updated_at`), sessions not restored. Locking: admin changeRole/deactivate, bootstrap, and self `POST /api/v1/users/me/deactivate` / `DELETE /api/v1/users/me` use `pg_advisory_xact_lock(740001)` with unified last-admin guard; unrelated admin mutations (`reactivate`, `revokeSessions`, coach link assign/unassign) do not take the advisory lock; assign and unassign lock both user rows in `ORDER BY id ... FOR UPDATE` for serialization. All admin mutations require step-up re-authentication: send the current password as `currentPassword` (or `password`) in the JSON body for local-password admins, or use a Google-only admin login within the last 15 minutes; otherwise `403 REAUTH_REQUIRED` / `403 INVALID_CURRENT_PASSWORD`. Admin reads are unaffected and are not audited (see [SECURITY.md](SECURITY.md)).

All admin reads use `profile-read`, writes use `profile-write` (CSRF required on writes); responses use `{data}` except raw exports and 204. Strict Zod query/body schemas reject unknown keys (`422 VALIDATION_ERROR`); all RBAC cursors are canonical base64url JSON and whitespace or reordered-key encodings return `422 VALIDATION_ERROR`. `AdminUserSummary`: `{id, username, email, role, isVerified, codeforcesHandle|null, displayName|null, bio|null, links, avatarUrl|null, deactivatedAt|null, createdAt}`. Audit events record request IP/User-Agent in the same transaction.

| Method | Path | Rate | Success | Key errors / behavior |
|---|---|---|---|---|
| GET | `/api/v1/admin/users` | `profile-read` | `200 {data:{users,nextCursor}}` | Query `query` (1–100 case-insensitive prefix over username/email/codeforcesHandle/displayName), `role`, `status` (`active` or `deactivated`), `limit` 1–50 default 20, `cursor`. Ordered newest raw `(created_at, id)` desc; cursors are filter-bound (`422` on filter mismatch). |
| GET | `/api/v1/admin/users/:userId` | `profile-read` | `200 {data:{user:AdminUserDetail}}` | Detail = summary + `coachLinks:{students:[AdminUserSummary],coaches:[AdminUserSummary]}` (username asc); links returned regardless of eligibility. `404 NOT_FOUND`. |
| PATCH | `/api/v1/admin/users/:userId/role` | `profile-write` | `200 {data:{user}}` | Strict body `{role}`. Precedence: missing target `404`; same role `200` no-op before eligibility/last-admin, no audit; active admin demotion last-admin guard `409 LAST_ADMIN_REQUIRED` before eligibility (sole unverified admin -> coach is `409`); setting `admin`/`coach` on a real change requires active verified target else `422 ROLE_NOT_ELIGIBLE`; demotion to `user` allowed. Audit `role_changed {fromRole,toRole}` + actor/target snapshots. |
| POST | `/api/v1/admin/users/:userId/deactivate` | `profile-write` | `200 {data:{user}}` | Missing target `404`; already admin-deactivated idempotent `200` no-op before session deletion/audit; owns advisory lock `740001`; last active admin -> `409 LAST_ADMIN_REQUIRED`; active target sets `deactivated_at`+`deactivated_by_admin=true`; self-deactivated target sets `deactivated_by_admin=true` and audits `user_deactivated` with `{previousDeactivatedByAdmin:false}`; revokes all sessions, preserves fields, audits `user_deactivated` with actor/target snapshots. |
| POST | `/api/v1/admin/users/:userId/reactivate` | `profile-write` | `200 {data:{user}}` | Missing `404`; already active idempotent `200` no-op with no audit; clears `deactivated_at` and `deactivated_by_admin` (+ `updated_at`; preserves role/profile/fields, sessions not restored), audits `user_reactivated` with actor/target snapshots. No advisory lock. |
| DELETE | `/api/v1/admin/users/:userId/sessions` | `profile-write` | `200 {data:{userId,revokedSessions}}` | Missing user `404`; deletes all serialized session rows for target and audits `user_sessions_revoked {revokedSessions}` + actor/target snapshots (including 0 sessions). No advisory lock. |
| GET | `/api/v1/admin/coaches/:coachId/students` | `profile-read` | `200 {data:{coachId,students:[{student:AdminUserSummary,eligible,createdAt,createdBy|null}],nextCursor}}` | Query `limit` 1–50 default 20, canonical cursor `{username,studentId}`; coach must exist as user else `404 NOT_FOUND`. Shows **all stored links** with `eligible` flag (true only for active verified coach + active verified user pair), ordered student username asc; links persist across role/status changes. |
| PUT | `/api/v1/admin/coaches/:coachId/students/:studentId` | `profile-write` | `200 {data:{link:{coachId,studentId,createdBy,createdAt}}}` | Precedence: missing coach or student user `404`; distinct and eligibility (coach active verified `role=coach`, student active verified `role=user`) else `422 COACH_LINK_NOT_ELIGIBLE`; existing eligible link idempotent `200` no audit; an existing link whose pair is now ineligible returns `422` (eligibility before idempotence); new link audits `coach_link_assigned {coachId,studentId}` targeting student (+ actor/target snapshots). No body. |
| DELETE | `/api/v1/admin/coaches/:coachId/students/:studentId` | `profile-write` | `204` | Missing coach or student user `404`; absent link idempotent `204` no audit; removal audits `coach_link_unassigned {coachId,studentId}` targeting student (+ actor/target snapshots). No eligibility check; no body. |
| GET | `/api/v1/admin/analyses` | `profile-read` | `200 {data:{analyses:[AdminAnalysisSummary],nextCursor}}` | Strict query `userId?` UUID, `status?` pending/processing/completed/failed/cancelled, `limit` 1–50 default 20, filter-bound `cursor` (`{createdAt,id}`). All users, newest raw `(created_at, id)` first; `422` on filter mismatch. Summary `{id,userId,owner:{id,username,email},codeforcesUsername,status,startedAt,completedAt,createdAt}`. |
| GET | `/api/v1/admin/analyses/:analysisId` | `profile-read` | `200 {data:{analysis:{...AnalysisView,userId}}}` | Read-only across owners: `{id,userId,codeforcesUsername,status,errorCode,startedAt,completedAt,createdAt,fullContent}`; `fullContent` null unless completed; `404 NOT_FOUND`. |
| GET | `/api/v1/admin/analyses/:analysisId/status` | `profile-read` | `200 {data:{analysis:{id,userId,codeforcesUsername,status,errorCode,startedAt,completedAt,createdAt}}}` | Lightweight polling view; `404 NOT_FOUND`. |
| GET | `/api/v1/admin/analyses/:analysisId/visualizations` | `profile-read` | `200 {data:{analysisId,ratingProgression,topicSolveRates,difficultySolveRates}}` | Requires completed + valid stored report else `409 ANALYSIS_NOT_COMPLETED`; `404 NOT_FOUND`. |
| GET | `/api/v1/admin/analyses/:analysisId/export` | `profile-read` | `200` raw attachment | Query `format=markdown` (default), `csv`, or `pdf`; attachment `analysis-<analysisId>.md`, `.csv`, or `.pdf` (PDF is paginated WinAnsi text-rendered Markdown with `X-Export-Warning` when non-WinAnsi characters are replaced; CSV rows `section,label,metric,value`); requires completed + valid stored report else `409 ANALYSIS_NOT_COMPLETED`; `404 NOT_FOUND`. |
| GET | `/api/v1/admin/audit-events` | `profile-read` | `200 {data:{events,nextCursor}}` | Strict query `actorUserId?`, `targetUserId?`, `action?` enum `admin_bootstrapped`, `role_changed`, `user_deactivated`, `user_reactivated`, `user_sessions_revoked`, `coach_link_assigned`, `coach_link_unassigned`, `limit` 1–50 default 20, filter-bound canonical cursor `{createdAt,id}` (`422` on filter mismatch). Event `{id,actorUserId|null,targetUserId|null,action,metadata,ip|null,userAgent|null,createdAt}` newest first by raw `(created_at, id)` matching index `(created_at DESC, id DESC)`. Metadata includes actor/target `{id,username,email}` snapshots plus action fields as above; bootstrap actor snapshot null with target promoted user and `{email}`. Rows append-only and retained indefinitely (revisit threshold 1M rows/volume; cleanup unchanged). |

Admin analysis/audit list filters and errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR` (plus `404 NOT_FOUND` for missing analyses/users; `409 ANALYSIS_NOT_COMPLETED` for report endpoints; `409 LAST_ADMIN_REQUIRED`/`422 ROLE_NOT_ELIGIBLE`/`422 COACH_LINK_NOT_ELIGIBLE` as above).

### Coach routes

All coach routes are read-only GETs with `A + coach` (CSRF not required), returning `{data}` except raw exports. Coach identity is the session user. Coach-side ineligibility (demoted, deactivated, or unverified) is rejected by the guard as `403 FORBIDDEN`; a missing coach user row is `401 AUTH_REQUIRED`. Once an eligible coach passes the guard, access is gated to active verified assigned students: student must be linked in `coach_students` and currently `role='user'`, `is_verified=true`, `deactivated_at IS NULL`; unassigned/student-side-ineligible students and their analyses return hidden `404 NOT_FOUND`. Admin link listing shows all stored links with `eligible` flag; coach lists exclude ineligible students. Coach student profiles `CoachStudentProfile`: `{id, username, role, codeforcesHandle|null, isVerified, createdAt, displayName|null, bio|null, links, avatarUrl|null}` — **no `email`, no `deactivatedAt`** (coach repository projection). Student list cursor canonical base64url `{username,studentId}`; list ordered username asc, id asc. Student analyses reuse `AnalysisHistoryService` scoped to `studentId`.

| Method | Path | Rate | Success | Key errors / behavior |
|---|---|---|---|---|
| GET | `/api/v1/coach/students` | `profile-read` | `200 {data:{students:[CoachStudentProfile],nextCursor}}` | Query `limit` 1–50 default 20, canonical cursor `{username,studentId}`; only active verified assigned eligible students. `401`, `403 FORBIDDEN`, `422 VALIDATION_ERROR`. |
| GET | `/api/v1/coach/students/:studentId` | `profile-read` | `200 {data:{student:CoachStudentProfile}}` | `404 NOT_FOUND` for unassigned, student-side ineligible, or missing student (hidden to eligible coach). |
| GET | `/api/v1/coach/students/:studentId/analyses` | `analysis-read` | `200 {data:{analyses:[{id,codeforcesUsername,status,startedAt,completedAt,createdAt}],nextCursor}}` | Query strict `limit` 1–50 default 20, `cursor` 1–256 (analysis cursor); eligibility checked before listing; `404` hidden. |
| GET | `/api/v1/coach/students/:studentId/analyses/:analysisId` | `analysis-read` | `200 {data:{analysis:{id,codeforcesUsername,status,errorCode,startedAt,completedAt,createdAt,fullContent}}}` | Scoped to student; `fullContent` null unless completed; `404` hidden student/analysis not owned by student. |
| GET | `/api/v1/coach/students/:studentId/analyses/:analysisId/status` | `analysis-read` | `200 {data:{analysis:{id,codeforcesUsername,status,errorCode,startedAt,completedAt,createdAt}}}` | Lightweight polling without `fullContent`; `404` hidden. |
| GET | `/api/v1/coach/students/:studentId/analyses/:analysisId/visualizations` | `analysis-read` | `200 {data:{analysisId,ratingProgression,topicSolveRates,difficultySolveRates}}` | Completed + valid stored report else `409 ANALYSIS_NOT_COMPLETED`; `404` hidden. |
| GET | `/api/v1/coach/students/:studentId/analyses/:analysisId/export` | `analysis-read` | `200` raw attachment | Query `format=markdown` (default), `csv`, or `pdf`; attachment `analysis-<analysisId>.md`, `.csv`, or `.pdf` (PDF is paginated WinAnsi text-rendered Markdown with `X-Export-Warning` when non-WinAnsi characters are replaced; CSV rows `section,label,metric,value`); completed required else `409 ANALYSIS_NOT_COMPLETED`; `404` hidden. |

Coach paths validate UUID params (`422 VALIDATION_ERROR`); failure modes are `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED` (visualizations/export), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR` (or stored-report-invalid code). Contests reuse existing authenticated `GET /api/v1/contests` and `GET /api/v1/contests/:contestId` with optional `handle` (public-to-auth handle override applies to coaches too).

## Training plans

Deterministic weekly training plan for the authenticated user. All routes require an authenticated session; non-GET routes also require `X-CSRF-Token` and validate strict empty JSON body/empty query (`{}` only; extra keys return `422 VALIDATION_ERROR`). Responses use the `{data}` envelope with `TrainingPlanResult = {plan: TrainingPlan | null, stats: {totalItems, doneItems, skippedItems, pendingItems, completionRatio, weeklyStreak}, history: TrainingHistoryEntry[]}`; `TrainingPlan = {id, userId, analysisId, handle, status, weekStart, summary, createdAt, archivedAt, lastSyncedAt, items: TrainingPlanItem[]}`; `TrainingPlanItem = {id, planId, problemIdentity, contestId, problemIndex, title, rating, tags, reason, origin, status, completedAt, skippedAt, createdAt}` where `origin` is `missed_contest | attempted_unsolved | weak_tag`; `TrainingHistoryEntry = {id, weekStart, createdAt, archivedAt, totalItems, doneItems}`. `summary` is plain text (single line, whitespace/control/markdown-normalized, max 1000 chars). Problem links use `https://codeforces.com/contest/{contestId}/problem/{index}`. `weekStart` is the Monday of the plan week in UTC. `completionRatio = doneItems / totalItems` (0 when empty); `weeklyStreak` counts consecutive UTC Monday-week buckets derived from `training_plan_items.completed_at` (`date_trunc('week', completed_at AT TIME ZONE 'UTC')`), each with at least one done item, ending the current week if it has a done item otherwise the prior week; completed-week query is bounded to the recent 104-week window.

Selector: deterministic; uses the latest completed analysis matching the saved handle (case-insensitive) + shared Codeforces problemset (24h bounded `ProblemsetCache` shared with the report recommender) + cached submissions (15-minute cache); unsolved only, deterministic reasons/tie-break, 5–7 items. Priority seeding comes first from high-priority missed-opportunity contest problems, then other attempted-unsolved contest problems (participating `CONTESTANT` misses labeled `missed_contest`, other attempted-unsolved labeled `attempted_unsolved`, including unrated problems), and remaining slots are filled only by weak-tag/rating-band practice (`weak_tag`); every item `reason` carries an explicit origin label (`Missed contest problem[ (high priority)]:`, `Attempted but unsolved:`, `Weak-tag practice:`). Missed-opportunity priority is derived from the analysis rating progression (`ratingBefore`) and submissions (same `high`/`medium` rule as contest analysis) or supplied explicitly by callers as `missedOpportunities`. When the analysis has no rating, fallback target rating uses the lowest-solve-rate difficulty bucket with at least 3 attempted problems (weighted by attempted count), capped by the highest accepted-submission rating (or default 1200 without solved history). Auto-create/replace happens after analysis completion; request/cron maintenance is single-flight and throttled per warm instance (cron runs force-immediately); the hook persists a `training_generation_jobs` marker before work and is drained on the next request/cron (with exponential retry backoff up to 3 failed attempts; busy/lease contention does not burn attempts, and completion/reschedule are fenced by the claim token) and `waitUntil`; it runs only when the analysis handle matches the saved handle, skips when generating or under 5 candidates, and DB-guards inserts by analysis recency/source id so stale hooks cannot overwrite newer plans; a failure logs `analysis.training_plan_failed` and does not fail the analysis. The auto hook uses cached submissions. Cross-instance generation is single-flight through `training_generation_leases` (150s token lease) plus local in-flight guard; manual regenerate uses the same source-recency guard (`allowSameAnalysis`) so a concurrent newer analysis plan is not overwritten by an older one. Previous active plan is archived and history retained (archived plans older than 180 days are deleted by cleanup); done/skipped/pending item state and first `completedAt` carry over for matching problem identities. Plan summary reuses the analysis report's AI recommendation interpretations (no new AI call) with deterministic fallback focus text, stored as plain text. Manual regenerate is scoped to the saved handle (case-insensitive), rejects concurrent generation with `409 TRAINING_GENERATION_IN_PROGRESS`, and requires at least 5 selected candidates (`422 TRAINING_INSUFFICIENT_PROBLEMS`, existing plan kept); it refetches Codeforces submissions once via raw `CodeforcesHttpClient` (bypasses the 15-minute cache) while problemset still uses the shared 24h bounded cache; generation has a 120-second outer timeout, aborts on request disconnect/fetch sibling failure, and timeout/abort maps to `504 CODEFORCES_TIMEOUT`. Regeneration carries over item state. `GET /training/plan` automatically archives an active plan whose `weekStart` is before the current UTC week (rollover; response returns `plan: null` and history includes the archived plan). Explicit `POST /training/plan/sync` auto-detects completion (cached submissions, 120-second timeout, dedicated `training-sync-write` quota, 30-second cooldown, concurrent calls deduped per user, abort on client disconnect, updates `lastSyncedAt`). A daily cron (`/api/cron/recover`) and server background timer enqueue weekly plain-text digest emails to verified active users with `weeklySummary` enabled into `mail_outbox` (each digest includes training, report, and signed 90-day unsubscribe links plus `List-Unsubscribe`/`List-Unsubscribe-Post` one-click headers pointing at `${FRONTEND_URL}/api/v1/preferences/unsubscribe/one-click?token=...`), scanned in keyset batches of 500 with a 24h minimum interval on the hourly server timer; candidates are limited to users with an active training plan or accounts created within the last 30 days, deduped per user/week via `training_weekly_digests`; outbox `headers` jsonb is passed to nodemailer and cleared on sent/terminal failure; stale/missing active plan digest text prompts a new analysis and includes a re-analysis/compare link; active-plan digest also includes the compare prompt/link. See [TRAINING_PLANS.md](training/TRAINING_PLANS.md).

### `GET /api/v1/training/plan`

Returns the active plan or `null`, computed stats, and archived history. If the active plan's `weekStart` is earlier than the current UTC Monday, it is archived first and returned as `plan: null` (rollover). Authentication required. Rate category: `analysis-read`; strict empty query only.

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`.
**Request body:** none.
**Success:** `200 OK`.
```json
{"data":{"plan":{"id":"9f0e2a1b-3c4d-4e5f-8a9b-0c1d2e3f4a5b","userId":"62f7c315-7fd0-4b13-8ab0-fcc04fe2c9b0","analysisId":"c4721c7d-5b90-4743-8db9-7ab3dfd95754","handle":"tourist","status":"active","weekStart":"2026-01-05","summary":"Focus on weak tags within your current rating band.","createdAt":"2026-01-05T10:15:00.000Z","archivedAt":null,"lastSyncedAt":null,"items":[{"id":"1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d","planId":"9f0e2a1b-3c4d-4e5f-8a9b-0c1d2e3f4a5b","problemIdentity":"1900:A","contestId":1900,"problemIndex":"A","title":"DP practice","rating":1400,"tags":["dp"],"reason":"Weak-tag practice: Target a weak tag in your rating band.","origin":"weak_tag","status":"pending","completedAt":null,"skippedAt":null,"createdAt":"2026-01-05T10:15:00.000Z"}]},"stats":{"totalItems":6,"doneItems":0,"skippedItems":0,"pendingItems":6,"completionRatio":0,"weeklyStreak":0},"history":[]}}
```
**Errors:** `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

### `POST /api/v1/training/plan/next-week`

One-click next-week rollover. Same authentication, CSRF, strict empty body/query, `training-plan-write` rate limit (3/hour/user, 6/hour/IP), response envelope (`TrainingPlanResult`), and errors as `regenerate`. Archives the active plan and generates a fresh current-week plan from the latest matching completed analysis.

**Success:** `200 OK` with the same `TrainingPlanResult` envelope as `GET /training/plan` / `POST /training/plan/regenerate`.
**Errors:** same as `POST /api/v1/training/plan/regenerate`.

### `POST /api/v1/training/plan/regenerate`

Archives the active plan and generates a new one from the latest completed analysis (auto hook after analysis completion is fire-and-forget, uses cached submissions, and Vercel uses `waitUntil`; regenerate is the explicit refresh and refetches submissions once via raw `CodeforcesHttpClient`, bypassing the 15-minute cache, while reusing the shared 24h bounded problemset cache). Authentication required. Rate category: `training-plan-write` (3/hour/user, 6/hour/IP).

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Request body:** none.
**Success:** `200 OK` with the same `TrainingPlanResult` envelope.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (user deleted during generation), `404 CODEFORCES_PROFILE_NOT_FOUND`, `409 TRAINING_GENERATION_IN_PROGRESS`, `422 VALIDATION_ERROR` (strict empty body/query) or `TRAINING_ANALYSIS_REQUIRED` (no matching completed analysis or FK race) or `TRAINING_INSUFFICIENT_PROBLEMS` (fewer than 5 candidates) or `CODEFORCES_INVALID_HANDLE` or `CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `429 RATE_LIMITED`, `500 STORED_REPORT_INVALID`/`DATABASE_ERROR`/`INTERNAL_ERROR`, `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`/`CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT` (120-second generation timeout or abort).

### `POST /api/v1/training/plan/sync`

Auto-detects solved items from Codeforces submissions for the active plan's handle. Authentication and CSRF required. Rate category: `training-sync-write` (10/hour/user, 20/hour/IP; dedicated separate from item writes). Strict empty body/query required. Concurrent sync requests for the same user share one in-flight operation (deduped), client disconnect aborts the Codeforces fetch, and a successful sync within 30 seconds is a cooldown no-op returning current state. No-op `200 OK` returning current plan/stats/history when the user has no active plan (does not call Codeforces). Otherwise fetches submissions via the cached Codeforces client (15-minute cache) with a 120-second outer timeout; timeout/abort maps to `504 CODEFORCES_TIMEOUT` and Codeforces errors propagate. Only accepted submissions (`verdict === 'accepted'`) with `creationTimeSeconds >= floor(Date.parse(plan.createdAt)/1000)` and a non-null problem identity that match a `pending` plan item are applied; each matched pending item becomes `done` with `completed_at = to_timestamp(earliestAcceptedSeconds)` (earliest accepted submission time after plan creation) and `skipped_at = NULL`. Already `done` or `skipped` items are unchanged (skipped stays skipped). Always sets `training_plans.last_synced_at = NOW()` for the active plan and returns the refreshed `TrainingPlanResult` (including updated `lastSyncedAt` and stats/history). Repeated sync is idempotent for matched items while `lastSyncedAt` refreshes (rapid calls within the 30-second cooldown are no-ops).

**Headers:** `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Request body:** none.
**Success:** `200 OK` with the refreshed `TrainingPlanResult` envelope.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 CODEFORCES_PROFILE_NOT_FOUND`, `422 VALIDATION_ERROR`/`CODEFORCES_INVALID_HANDLE`/`CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `429 RATE_LIMITED`, `500 DATABASE_ERROR`/`INTERNAL_ERROR`, `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`/`CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`.

### `PATCH /api/v1/training/items/:itemId`

Marks an item in the user's active plan as `done`, `skipped`, or `pending` (restore). Takes a per-user row lock for consistency with regenerate. Preserves first `completedAt` across done -> skipped/pending -> done transitions. Authentication required. Rate category: `training-item-write` (60/hour/user, 120/hour/IP).

**Headers:** `Content-Type: application/json`, `Accept: application/json`, `Cookie: cfai.sid=...`, `X-CSRF-Token`.
**Path schema:** `itemId` UUID.
**Body schema:** strict `{status: "done" | "skipped" | "pending"}`; extra keys rejected; strict empty query.
**Success:** `200 OK` with the updated `TrainingPlanResult` envelope.
**Errors:** `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (item not in the user's active plan; hidden for other users/archived plans), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

## Operations

### `GET /healthz`

Liveness probe. `200 OK` with `{"status":"ok"}`.

### `GET /readyz`

Readiness probe; checks PostgreSQL with `SELECT 1`. `200 OK` with `{"status":"ready"}` or `503 Service Unavailable` with `{"status":"not_ready"}`. In production, pool/outbox/redis `checks` detail is only included when a valid `Authorization: Bearer <METRICS_TOKEN>` is supplied; without a token (or with a wrong one) the response is minimal `{status}` only. In development/test, checks are included when wired.

### `GET /metrics`

Prometheus text exposition format (`text/plain; version=0.0.4`). Includes `cfai_http_requests_total{method,status}` counters (method whitelisted to `GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD`, otherwise `OTHER`; label values escape backslash, quote, and newline) and `cfai_process_uptime_seconds`. Accessible without auth in development/test. In production, requires `Authorization: Bearer <METRICS_TOKEN>` when configured (`401 AUTH_REQUIRED` on missing/wrong token) and returns hidden `404 NOT_FOUND` when `METRICS_TOKEN` is unset.

## Error behavior

All JSON errors use `{"error":{"code":"MACHINE_CODE","message":"Safe description","details":{}}}`; `details` is omitted when it could expose secrets or account existence. Invalid JSON is `400 BAD_REQUEST`; unsupported charset/content encoding or exposed body-parser 4xx errors use the standard envelope (`415 UNSUPPORTED_MEDIA_TYPE` for charset/encoding unsupported). An error after SSE headers are sent is an SSE `error` event followed by stream closure; status cannot then be changed. Provider details, tokens, passwords, SQL, and stack traces are never returned.

## AI settings (bring your own keys)

All routes require an authenticated session; writes require `X-CSRF-Token`. Rate category: `profile-read` for GET, `profile-write` for writes. Full API keys are write-only; responses return only `keyLast4`.

### `GET /api/v1/ai/settings`

Returns the curated provider/model catalog (with `capabilities`, `tiers`, and category tags such as `fast`, `reasoning`, `coding`; Gemini free-plan presets currently use `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-flash-lite-latest`, `gemini-flash-latest`, and `gemini-3-flash-preview`), masked saved credentials, and the saved default `{provider, model} | null`.
Success: `200 OK {"data":{"catalog":{...},"credentials":[...],"preference":...}}`.

### `PUT /api/v1/ai/keys/:provider`

`provider` is one of `gemini`, `xai`, `deepseek`, `opencode`, `custom`.
Body: `{apiKey: string, baseUrl?: string, customName?: string, customModels?: Array<{id,label?,tier?,capabilities?}>}`. `baseUrl` is required for `custom`; production requires a public HTTPS URL and the backend re-validates the resolved address before every provider call (checks all resolved addresses, including expanded IPv6 private/mapped/NAT64/6to4/site-local/link-local/ULA/multicast ranges; DNS-rebinding residual risk remains because fetch re-resolves DNS), rejects redirects, cancels unread response bodies, and bounds response bodies. Key validation propagates `traceparent`. The backend validates the key through the provider's free model-list endpoint (`GET /models`; Gemini REST models list) before saving. Invalid keys preserve the previous saved key.
Success: `200 OK` with masked credential `{provider,keyLast4,status,lastValidatedAt,baseUrl,customName,customModels}`.
Errors: `422 AI_KEY_INVALID`, `422 AI_BASE_URL_REQUIRED`, `422 AI_BASE_URL_INVALID`, `502 AI_PROVIDER_UNAVAILABLE`, `422 VALIDATION_ERROR`.

### `DELETE /api/v1/ai/keys/:provider`

Deletes the saved provider key; if it was the active default, resets the user's default to the server Gemini fallback. Success: `200 OK {"data":{"provider":"..."}}`.

### `PUT /api/v1/ai/preference`

Body: `{provider, model}`. The provider must have a saved credential and the model must exist in the catalog or the custom provider's model list. Success: `200 OK` with the saved preference.

### `GET /api/v1/ai/usage`

Returns the authenticated user's `AiUsageSnapshot` (`{day,limit,used,remaining,resetAt,appliesTo,byokBypassesQuota,byokEndpoint}`); rate category `profile-read`. `limit`/`used`/`remaining` count server-key Gemini **section requests** (default 50 ≈ 10 analyses at 5 sections each; shared server-wide ceiling 1,000 section requests/day). Error: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

### Analysis requests

`POST /api/v1/analyses` and `POST /api/v1/analyses/:analysisId/retry` accept optional `aiProvider` + `aiModel` (provided together) for a one-off per-run override. Without them, the saved default is used, falling back to server Gemini (`GOOGLE_GENAI_API_KEY`/`GOOGLE_GENAI_MODEL`). User-key provider failures fall back to server Gemini for that run; only server-key Gemini section requests count against the shared server-wide `GEMINI_DAILY_REQUEST_BUDGET` (default 1,000 section requests/day) and per-account `GEMINI_PER_USER_DAILY_BUDGET` (default 50 section requests/day, ~10 analyses at 5 sections each). Gemini `404` responses map to non-retryable `AI_CONFIGURATION_ERROR`; OpenAI-compatible error/redirect branches cancel unread bodies. Reports record the actual `metadata.ai.provider` (`google-genai`, `xai`, `deepseek`, `opencode`, `custom`) and `model`.
