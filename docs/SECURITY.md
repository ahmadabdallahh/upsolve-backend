# Security

This document records the runtime controls and the remaining production hardening decisions.

## Passwords and verification

- Hash passwords with bcrypt using configurable `BCRYPT_ROUNDS`, default 12. Benchmark on deployment hardware and enforce a bounded supported range. Do not truncate passwords; cap UTF-8 encoded length at bcrypt's 72-byte limit.
- Generate six-digit email codes with `crypto.randomInt`, with a short documented lifetime and a maximum of five failed attempts. Because six-digit values have low entropy, store only an HMAC-SHA-256 of `purpose:userId:code`, keyed with `TOKEN_HMAC_SECRET`; compare fixed-length digests with `timingSafeEqual`. Never use plain SHA-256 for numeric codes.
- Reset tokens contain 32 random bytes encoded base64url. Store only a domain-separated HMAC digest, set a bounded expiry, consume atomically once, and never log or return the token outside the one-time email.
- Verification rows are purpose-bound (`email_verification`, `password_reset`, `email_change`), single-use, expired/replaced on resend, attempt-limited, and updated transactionally. Email verification/change codes expire after **15 minutes**; password-reset tokens expire after **30 minutes**. Password reset revokes the user's existing sessions. Email changes require strict re-auth, confirming the new address before switching, then notify the old address; duplicate emails return `409 EMAIL_IN_USE`.
- Sensitive account actions require re-authentication: current password for local accounts, or a Google login within the last 15 minutes for Google-only accounts. Unlinking Google requires a local password. Account deletion hard-deletes the user, cascades owned rows, and revokes serialized sessions. Soft deactivation also requires re-auth, revokes all sessions, and clears the cookie; local accounts reactivate with `POST /auth/reactivate` (email+password), while deactivated Google-only accounts reactivate on successful Google sign-in.

## Google OAuth

- Use Google authorization-code flow with PKCE S256, random single-use session-bound `state`, and OIDC `nonce`.
- Validate the ID token signature, audience, issuer, expiration, `sub`, nonce, and `email_verified=true`; request only `openid email profile`.
- Do not persist Google access/refresh tokens. Store only provider + subject and the verified email on the user.
- Never auto-link by matching email. A logged-in user can link only a Google identity with the same verified email; duplicate Google subjects are rejected.
- OAuth callback routes are GET redirects, not API bearer-token endpoints. The server regenerates the session on login and redirects to a fixed path on configured `FRONTEND_URL`; never redirect to a user-provided URL.
- Keep OAuth state, nonce, and PKCE verifier in the session for one callback, expiring after 10 minutes; consume them before token exchange to prevent replay.

## Sessions and CSRF

- Store `express-session` state in PostgreSQL through `connect-pg-simple`, never the default in-memory store.
- Use a cryptographically random `SESSION_SECRET` of at least 32 characters. Rotate it deliberately; rotation invalidates existing cookies.
- Session cookie name `cfai.sid`; `HttpOnly`, `Path=/`, no `Domain`, `Secure` in production, configurable `SameSite` (`lax` by default; `none` is permitted only with HTTPS). `strict` is not supported because the top-level Google OAuth callback must receive the session cookie.
- Regenerate the session ID after local or Google login and clear server-side session state on logout. The current cookie has a rolling 24-hour idle expiry and authenticated sessions have a seven-day absolute lifetime; the absolute timestamp is preserved during Google account linking. Expired authenticated sessions destroy their server session and clear the `cfai.sid` cookie. Google link callbacks also require a current authenticated session.
- All unsafe browser requests require an unpredictable synchronizer CSRF token stored in the session and sent as `X-CSRF-Token`; validate exact `Origin` against `FRONTEND_URL`. CORS allows only that origin, credentials, and exposes `X-Request-Id`, `Retry-After`, and `Content-Disposition`. Do not treat CORS as CSRF protection.
- Active sessions are tracked in `user_sessions` (session id, IP, user-agent, created/last-seen timestamps) and exposed only to the owning account. Logout-others deletes serialized `session` rows for the user except the current sid; revoking a single session checks ownership. Security audit events store IP and user-agent; no external geolocation lookup is performed. Avatar files are restricted to JPEG/PNG/WebP magic bytes, max 2 MB, multipart part/field limits enforced, stored locally under `UPLOAD_DIR`, and served publicly at `/api/v1/avatars/:userId` with `Cross-Origin-Resource-Policy: cross-origin`. Export JSON/CSV sets `Cache-Control: no-store, private`, excludes password hashes, encrypted AI keys, and session secrets, and prefixes formula-leading CSV cells with `'`; notification `analysisEmails` preference and soft-deactivation suppress analysis notification emails at enqueue time.
- Cookie `SameSite` must match the deployed frontend origin topology. For truly cross-site frontend/API domains use `SameSite=None; Secure` and retain CSRF + origin checks.

## Rate limits and enumeration

Apply the global and route-specific quotas in `API_ENDPOINTS.md`. Authentication, verification, recovery, profile-write, and analysis creation need tighter categories. The initial in-memory limiter is per process; multi-replica production needs a shared store or trusted edge enforcement before relying on aggregate quotas.

Signup, verification resend, and forgot-password responses do not reveal account existence. Verification/resend/email-change issuance has a 60-second per-user/purpose cooldown. Outbound mail is queued in the durable `mail_outbox` table after state changes and delivered by a single-instance background processor with up to 5 attempts and exponential backoff (capped at 1 hour); enqueue failures are logged, and overlapping processor runs are guarded in-process. Incorrect login credentials use a generic invalid-credentials response; a correct password for an unverified account receives the documented verification-required response.

## Validation and authorization

- Validate environment, HTTP bodies/params/query, and third-party Codeforces/Gemini response structures with Zod at boundaries.
- Reject unknown keys in security-sensitive request bodies. Bound strings, JSON size, arrays, and upstream response sizes/timeouts.
- Derive user identity from the authenticated session; repositories scope every user-owned query by session user ID. Return not-found for both absent and non-owned analysis IDs.
- Use parameterized SQL only. Never return hashes, raw tokens, stack traces, SQL, provider errors, or secrets.

## Gemini input safety

Send only aggregate, validated metrics and a normalized Codeforces handle when needed. Do not send raw submission text/source code, email, password, session data, or verification/reset material. Treat handles and any external strings as untrusted data, never prompt instructions. Use fixed versioned prompts and validate every structured response before persistence.

## Secrets and transport

Provide secrets through the deployment secret manager or local untracked `.env`. `.env.example` contains placeholders only. Required secrets include `SESSION_SECRET`, `TOKEN_HMAC_SECRET`, SMTP credentials, and `GOOGLE_GENAI_API_KEY`; never print them during startup or include them in logs. Require HTTPS in production and protect PostgreSQL/SMTP/provider credentials with least privilege.

## Operational settings selected

Resend/email-change cooldown is 60 seconds; cleanup deletes expired verifications/sessions and terminal analyses older than 30 days; mail uses the durable PostgreSQL outbox with 5 attempts and single-instance overlap guard; Gemini daily request budget is configured by `GEMINI_DAILY_REQUEST_BUDGET` (default 1000), persisted in `gemini_daily_usage`, and returns `AI_BUDGET_EXCEEDED` when exceeded; `/metrics` exposes Prometheus text metrics. Still choose production `SameSite`, trusted proxy hops, shared rate-limit coordination (Redis) when moving beyond one instance, and external key rotation process before production deployment.

## BYOK AI provider keys

User provider keys live encrypted in `user_ai_credentials` using AES-256-GCM with a per-row random nonce and the base64 32-byte `BYOK_ENCRYPTION_KEY` from environment secrets; `key_version` is stored for future rotation. Only masked `keyLast4`, provider status, custom base URL, and custom model metadata are returned after save. Keys are validated before storage through the provider's model-list endpoint (no generation tokens). Custom base URLs are normalized; production requires HTTPS and blocks loopback/private/link-local DNS addresses (SSRF guard), while development allows local/HTTP endpoints. Runtime provider failures fall back to the server Gemini key; only server-key calls consume the daily Gemini budget.
