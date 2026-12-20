# Routes

Base path: `/api/v1`. All routes require `Accept` and use the `{"data": ...}` / `{"error": {...}}` envelopes described in [API_ENDPOINTS.md](API_ENDPOINTS.md). `A` = session cookie required, `V` = verified email required, `CSRF` = `X-CSRF-Token` required on write routes.

The CSRF token endpoint is mounted directly on the app before the CSRF-protected `/api/v1` router (see `src/app.ts`). The initial-admin bootstrap middleware runs on all `/api/v1` requests, including `GET /api/v1/auth/csrf`, before the CSRF-token route/CSRF protection.

Access/roles: every user has one global role stored as `text` with check `user | admin | coach` (default `user`; not a PostgreSQL enum type); fixed capabilities are enforced per route, with no custom roles or per-user permissions. Public routes and authenticated self-service routes are available to all users; `/api/v1/admin/*` requires `admin` (with `/api/v1/admin/analyses*` as a separate read-only admin view while admins keep self-service `/api/v1/analyses*`), `/api/v1/coach/*` requires `coach`, and existing `/api/v1/analyses/*`, `/api/v1/users/me*`, and `/api/v1/contests/*` remain available to any authenticated user. `admin` and `coach` are separate exclusive guards (`createRequireRole` bound as `requireRole('admin'|'coach')` / `requireAdmin` / `requireCoach`; an `admin` is not implicitly a `coach`); coaches only see active, verified, assigned students. Identity always comes from the session (`req.auth.userId`), never from request bodies. Identity/role is checked from the database on every guarded request by `require-role` after `authenticate` (no role caching in the session): a valid session row whose user is missing returns `401 AUTH_REQUIRED`; a signed-in user with the wrong role, unverified email, or soft-deactivated account returns `403 FORBIDDEN`. Coach-side ineligibility (demoted/deactivated/unverified) therefore returns `403 FORBIDDEN` from the guard (missing coach row `401 AUTH_REQUIRED`), while an eligible coach sees unassigned/student-side-ineligible students and their analyses as hidden `404 NOT_FOUND`. Links persist across role/status changes; admin link listing shows all stored links with an `eligible` flag while coach lists exclude ineligible students. Role changes apply immediately; deactivating a user or revoking sessions invalidates access per existing session rules. Full RBAC model, alternatives, risks, and implementation readiness: [SECURITY.md](SECURITY.md); canonical endpoint shapes: [API_ENDPOINTS.md](API_ENDPOINTS.md); schema: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

Cross-cutting behavior:

- Every response receives `X-Request-Id` and W3C `traceparent`/`X-Trace-Id` headers (incoming `traceparent` version `00` or valid future W3C versions is continued, otherwise a trace is generated; outbound Codeforces, Gemini via `@google/genai` `httpOptions`, and OpenAI-compatible BYOK requests propagate `traceparent`; provider key validation also propagates trace headers). CORS allows `FRONTEND_URL` plus optional comma-separated `CORS_ORIGINS` (production requires HTTPS and excludes localhost unless `ALLOW_LOCALHOST_ORIGINS=true`; dev/test allow localhost); CORS uses credentials, methods `GET/POST/PUT/PATCH/DELETE/OPTIONS`, headers `Accept`, `Content-Type`, `Idempotency-Key`, `X-CSRF-Token`, `X-Request-Id`, `traceparent`, and exposes `X-Request-Id`, `X-Trace-Id`, `traceparent`, `Retry-After`, `Content-Disposition`.
- JSON parsing is strict with a 100 KB limit. Invalid JSON returns `400 BAD_REQUEST`; an oversized JSON body returns `413 PAYLOAD_TOO_LARGE`; unsupported charset/content encoding returns `415 UNSUPPORTED_MEDIA_TYPE`; other exposed body-parser 4xx errors are mapped to the standard error envelope (413 -> `PAYLOAD_TOO_LARGE`, 415 -> `UNSUPPORTED_MEDIA_TYPE`, 403 -> `FORBIDDEN`, other 4xx -> `BAD_REQUEST`).
- Body/query/param Zod failures return `422 VALIDATION_ERROR` with `details` (`[{path, code}]`), except the Google callback query which uses `400 BAD_REQUEST`.
- CSRF protection (mounted on `/api/v1` before all module routers) skips `GET`, `HEAD`, and `OPTIONS`. Other methods require `Origin` equal to `FRONTEND_URL` or an allowed `CORS_ORIGINS` entry and `X-CSRF-Token` equal to the session token; otherwise `403 CSRF_INVALID`. One exception: `POST /auth/logout` skips CSRF when the session has no current authenticated user, so it can reach `authenticate` and return `401 AUTH_REQUIRED`.
- `cfai.sid` session cookie is `HttpOnly`, `Path=/`, `SameSite` from `SESSION_COOKIE_SAME_SITE`, `Secure` in production, with a non-rolling 7-day lifetime from login, matching the 7-day absolute authenticated-session lifetime. Login rotates the session ID while preserving the session-bound CSRF token. Session metadata touch is fire-and-forget and throttled to at most once per 5 minutes per session row.
- Global limiter: 600 requests/minute/IP anti-abuse floor plus 120 requests/minute per authenticated user. Category limits: `auth` 30/min/IP; `signup` 30/15min/IP + 5/15min normalized email; `login` 30/min/IP + 5/min normalized account (failure-only counting, username/email canonicalized); `two-factor` 20/15 min/IP + 5/15 min normalized account (failure-only); `oauth` 30/15 min/IP; `verification` 20/15 min/IP + 5/15 min normalized account; `recovery` 20/15 min/IP + 5/15 min normalized account (failure-only); `csrf` 60/min/IP; `profile-read` 60/min/user + IP; `profile-write` 20/min/user + IP; `account-export` 10/hour/user + 20/hour/IP; `analysis-create` 10/hour/user + 20/hour/IP; `analysis-read` 60/min/user + IP; `analysis-write` 10/hour/user + IP; `training-item-write` 60/hour/user + 120/hour/IP; `training-plan-write` 3/hour/user + 6/hour/IP; `training-sync-write` 10/hour/user + 20/hour/IP. Limits return `429 RATE_LIMITED`; `Retry-After` is exposed for 429. When `REDIS_URL` is set, limiters use the shared Redis store; connect is bounded to 2 seconds, Redis commands time out at 500ms with `rejectInFlight`, error/timeout/end events trip a 30-second failure circuit breaker that destroys the client, and failures fall back to in-memory counters (auth-sensitive buckets (`auth`, `signup`, `login`, `two-factor`, `oauth`, `verification`, `recovery`, `csrf`) fail closed with 429 while non-auth buckets fall back to in-memory); shutdown closes the Redis client. Production requires `REDIS_URL` for the shared store unless `ALLOW_IN_MEMORY_RATE_LIMIT=true` (single-instance override); development/test without `REDIS_URL` use process-local counters.
- All `500` responses use the error envelope with a generic message; DB failures may use code `DATABASE_ERROR`, otherwise `INTERNAL_ERROR`. Unknown `/api/v1` routes return `404 NOT_FOUND`.

## Auth — `/api/v1/auth`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/auth/csrf` | – | – | `csrf` | `createCsrfTokenHandler` (app.ts) |
| POST | `/auth/signup` | – | yes | `auth` | `AuthController.signup` |
| POST | `/auth/email-verifications/confirm` | – | yes | `verification` | `AuthController.confirmEmail` |
| POST | `/auth/email-verifications/resend` | – | yes | `verification` | `AuthController.resendVerification` |
| POST | `/auth/login` | – | yes | `login` | `AuthController.login` |
| POST | `/auth/login/two-factor` | – | yes | `two-factor` | `AuthController.loginTwoFactor` |
| POST | `/auth/login/two-factor/resend` | – | yes | `two-factor` | `AuthController.resendTwoFactor` |
| POST | `/auth/logout` | A | yes | `auth` | `AuthController.logout` |
| POST | `/auth/reactivate` | – | yes | `login` | `AuthController.reactivate` |
| POST | `/auth/password/forgot` | – | yes | `recovery` | `AuthController.forgotPassword` |
| POST | `/auth/password/reset` | – | yes | `recovery` | `AuthController.resetPassword` |
| GET | `/auth/google` | – | – | `oauth` | `GoogleOAuthController.startLogin` |
| GET | `/auth/google/callback` | – | – | `oauth` | `GoogleOAuthController.callback` |
| GET | `/auth/google/link` | A | – | `oauth` | `GoogleOAuthController.startLink` (no CSRF) |
| POST | `/auth/google/link` | A | yes | `oauth` | `GoogleOAuthController.startLink` (CSRF compatibility) |

Google routes are registered only when a Google OAuth service and frontend URL are configured (`src/modules/auth/auth.routes.ts`).

## Users — `/api/v1/users`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/users/me` | A | – | `profile-read` | `UsersController.getProfile` |
| GET | `/users/me/coaches` | A | – | `profile-read` | `UsersController.listCoaches` |
| PATCH | `/users/me` | A | yes | `profile-write` | `UsersController.updateProfile` |
| DELETE | `/users/me` | A | yes | `profile-write` | `AccountController.deleteAccount` |
| POST | `/users/me/email` | A | yes | `profile-write` | `AccountController.requestEmailChange` |
| POST | `/users/me/email/confirm` | A | yes | `profile-write` | `AccountController.confirmEmailChange` |
| POST | `/users/me/password` | A | yes | `profile-write` | `AccountController.changePassword` |
| POST | `/users/me/two-factor` | A | yes | `profile-write` | `AccountController.enableTwoFactor` |
| POST | `/users/me/two-factor/confirm` | A | yes | `profile-write` | `AccountController.confirmTwoFactor` |
| DELETE | `/users/me/two-factor` | A | yes | `profile-write` | `AccountController.disableTwoFactor` |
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
| GET | `/users/me/export` | A + step-up | – | `account-export` | `ExportController.download` (format-only query; recent Google reauth for Google-only accounts) |
| POST | `/users/me/export` | A + step-up | yes | `account-export` | `ExportController.downloadPost` (password in body) |
| DELETE | `/users/me/oauth-accounts/google` | A | yes | `profile-write` | `AccountController.unlinkGoogle` |

## Preferences — `/api/v1/preferences`

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/preferences/unsubscribe` | – | – | `profile-read` | `PreferencesController.validateUnsubscribe` (read-only signed-token check) |
| POST | `/preferences/unsubscribe/one-click` | – | – | `profile-read` | `PreferencesController.unsubscribeOneClick` (RFC 8058 mail one-click; sets `weeklySummary=false`) |
| POST | `/preferences/unsubscribe` | – | yes | `profile-read` | `PreferencesController.unsubscribe` (sets `weeklySummary=false`) |

## Avatars — `/api/v1/avatars`

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/avatars/:userId?v=<avatarKey>` | – | – | `profile-read` | `AvatarController.get` (key capability; 404 mismatch; legacy avatars lazily re-encoded) |

## Analysis — `/api/v1/analyses`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| POST | `/analyses` | A + V | yes | `analysis-create` | `AnalysisController.create` (SSE stream) |
| GET | `/analyses` | A | – | `analysis-read` | `AnalysisHistoryController.list` |
| GET | `/analyses/compare` | A | – | `analysis-read` | `AnalysisHistoryController.compare` |
| POST | `/analyses/bulk-delete` | A | yes | `analysis-write` | `AnalysisHistoryController.bulkDelete` |
| GET | `/analyses/:analysisId/visualizations` | A | – | `analysis-read` | `AnalysisHistoryController.visualizations` |
| GET | `/analyses/:analysisId` | A | – | `analysis-read` | `AnalysisHistoryController.get` |
| DELETE | `/analyses/:analysisId` | A | yes | `analysis-write` | `AnalysisHistoryController.delete` |
| GET | `/analyses/:analysisId/status` | A | – | `analysis-read` | `AnalysisHistoryController.status` |
| GET | `/analyses/:analysisId/export` | A | – | `analysis-read` | `AnalysisHistoryController.exportReport` |
| POST | `/analyses/:analysisId/cancel` | A | yes | `analysis-write` | `AnalysisController.cancel` |
| POST | `/analyses/:analysisId/retry` | A | yes | `analysis-write` | `AnalysisController.retry` (SSE stream) |
| GET | `/analyses/:analysisId/share` | A | – | `analysis-read` | `AnalysisShareController.get` |
| POST | `/analyses/:analysisId/share` | A | yes | `analysis-write` | `AnalysisShareController.create` |
| DELETE | `/analyses/:analysisId/share` | A | yes | `analysis-write` | `AnalysisShareController.revoke` |

History routes (list, compare, bulk-delete, status, export, visualizations, get, delete) are registered only when an analysis history service is configured. Retry and cancel always mount from `AnalysisService`; share routes mount when a share service is configured (`src/modules/analysis/analysis.routes.ts`). `:analysisId` is a UUID. Static `/analyses/compare` and `/analyses/bulk-delete` routes are matched before `:analysisId` routes. Selection is persisted on `analyses.selection` (migration 011, nullable JSONB) and exposed on list/get/status responses. Compare and bulk-delete are owner-only user endpoints (no admin/coach variants); compare is deterministic (no AI/cache/PDF).

## Admin — `/api/v1/admin`

All admin routes require `A` + `admin` (`authenticate` then `requireAdmin`); `requireAdmin` performs the immediate DB role/verification/deactivation lookup and returns `401 AUTH_REQUIRED` when the user row is missing or `403 FORBIDDEN` for a non-admin/unverified/deactivated user. Reads use `profile-read`, writes use `profile-write`; all use CSRF protection on writes.

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/admin/users` | A + admin | – | `profile-read` | `AdminController.listUsers` |
| GET | `/admin/users/:userId` | A + admin | – | `profile-read` | `AdminController.getUser` |
| PATCH | `/admin/users/:userId/role` | A + admin | yes | `profile-write` | `AdminController.changeRole` |
| POST | `/admin/users/:userId/deactivate` | A + admin | yes | `profile-write` | `AdminController.deactivateUser` |
| POST | `/admin/users/:userId/reactivate` | A + admin | yes | `profile-write` | `AdminController.reactivateUser` |
| DELETE | `/admin/users/:userId/sessions` | A + admin | yes | `profile-write` | `AdminController.revokeSessions` |
| GET | `/admin/coaches/:coachId/students` | A + admin | – | `profile-read` | `AdminController.listCoachStudents` |
| PUT | `/admin/coaches/:coachId/students/:studentId` | A + admin | yes | `profile-write` | `AdminController.assignCoachStudent` |
| DELETE | `/admin/coaches/:coachId/students/:studentId` | A + admin | yes | `profile-write` | `AdminController.unassignCoachStudent` |
| GET | `/admin/analyses` | A + admin | – | `profile-read` | `AdminController.listAnalyses` |
| GET | `/admin/analyses/:analysisId` | A + admin | – | `profile-read` | `AdminController.getAnalysis` |
| GET | `/admin/analyses/:analysisId/status` | A + admin | – | `profile-read` | `AdminController.getAnalysisStatus` |
| GET | `/admin/analyses/:analysisId/visualizations` | A + admin | – | `profile-read` | `AdminController.getAnalysisVisualizations` |
| GET | `/admin/analyses/:analysisId/export` | A + admin | – | `profile-read` | `AdminController.exportAnalysis` |
| GET | `/admin/audit-events` | A + admin | – | `profile-read` | `AdminController.listAuditEvents` |

## Coach — `/api/v1/coach`

All coach routes require `A` + `coach` (`authenticate` then `requireCoach`); `requireCoach` performs the immediate DB role/verification/deactivation lookup and returns `401 AUTH_REQUIRED` when the user row is missing or `403 FORBIDDEN` for a non-coach/unverified/deactivated user. Read-only; all use GET (no CSRF). Student profile/list reads use `profile-read`; student analyses reads use `analysis-read`. Once an eligible coach passes the guard, unassigned or student-side-ineligible students (and their analyses) are hidden as `404 NOT_FOUND`; coach-side ineligibility is `403 FORBIDDEN` from the guard (missing coach row `401 AUTH_REQUIRED`). Coach lists exclude ineligible students while the admin link list returns all stored links with an `eligible` flag.

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/coach/students` | A + coach | – | `profile-read` | `CoachController.listStudents` |
| GET | `/coach/students/:studentId` | A + coach | – | `profile-read` | `CoachController.getStudent` |
| GET | `/coach/students/:studentId/analyses` | A + coach | – | `analysis-read` | `CoachController.listAnalyses` |
| GET | `/coach/students/:studentId/analyses/:analysisId` | A + coach | – | `analysis-read` | `CoachController.getAnalysis` |
| GET | `/coach/students/:studentId/analyses/:analysisId/status` | A + coach | – | `analysis-read` | `CoachController.getAnalysisStatus` |
| GET | `/coach/students/:studentId/analyses/:analysisId/visualizations` | A + coach | – | `analysis-read` | `CoachController.getAnalysisVisualizations` |
| GET | `/coach/students/:studentId/analyses/:analysisId/export` | A + coach | – | `analysis-read` | `CoachController.exportAnalysis` |

Contests for coaches (and admins/users) reuse the existing authenticated `/api/v1/contests` routes with optional `?handle=`; no separate coach contests endpoint exists.

## Contests — `/api/v1/contests`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/contests/icpc` | Public | – | `profile-read` | `ContestsController.listIcpc` |
| GET | `/contests` | A | – | `analysis-read` | `ContestsController.list` |
| GET | `/contests/:contestId` | A | – | `analysis-read` | `ContestsController.get` |

The public ICPC reader reads Codeforces `contest.list?gym=true`, keeps only `type === "ICPC"`, orders by `startTimeSeconds` descending (null last, tie `contestId` descending), and caps at 50 items; results are cached in memory for 1 hour with single-flight and 30-second failure backoff. The authenticated contest endpoints accept optional `handle` (public Codeforces data; any authenticated user may query any valid handle; falls back to saved `codeforcesHandle`) and read only rated contests from Codeforces `user.rating`. Analysis is deterministic and participant-aware: submissions preserve `author.participantType`, only `CONTESTANT` is official, non-official or post-window acceptances are `upsolved`, and fallback timestamp classification is marked with `windowSource` on list and detail responses. `ContestService` uses a dedicated raw `CodeforcesHttpClient` (not the analysis cache) with its own request gate separate from analysis, training, and problemset gates (contest gate 2s interval, queue depth 16, total wait 30s; analysis/training 2s/queue 8/wait 20s; problemset 2s/queue 4/wait 15s), capped `user.status` pagination (10 pages / 50,000 submissions), and its own `ContestCache`; handle data and contest metadata are cached in memory for 15 minutes with max 100 handles, max 200,000 cached submissions, max 4 pending handle loads, single-flight per key, insertion-oldest eviction, a 180-second cold-load deadline (`504 CODEFORCES_TIMEOUT`), `503 CODEFORCES_BUSY` at the pending cap, and caller cancellation isolated from shared loads. Conflicting duplicate submission IDs return `502 CONFLICTING_SUBMISSION_ID`; no database schema changes are made. `:contestId` is a positive integer. Full contract: [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md).

## Training — `/api/v1/training`

All training routes require `A`; non-GET routes require CSRF and validate strict empty body/query; responses use `{data: TrainingPlanResult}`. Rate categories: `analysis-read` for `GET /training/plan`; `training-item-write` (60/hour/user, 120/hour/IP) for item PATCH; `training-sync-write` (10/hour/user, 20/hour/IP) for `POST /training/plan/sync`; `training-plan-write` (3/hour/user, 6/hour/IP) for regenerate. Background: request/cron-drained pending-generation markers with retry backoff (claim-token fenced; busy claims do not burn attempts; per-request maintenance single-flight/throttled), daily `/api/cron/recover` weekly digest enqueue to verified opted-in users (keyset batches + 24h timer interval), and DB generation leases (migrations 020/031).

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/training/plan` | A | – | `analysis-read` | `TrainingController.getPlan` |
| POST | `/training/plan/regenerate` | A | yes | `training-plan-write` | `TrainingController.regenerate` |
| POST | `/training/plan/sync` | A | yes | `training-sync-write` | `TrainingController.syncPlan` |
| PATCH | `/training/items/:itemId` | A | yes | `training-item-write` | `TrainingController.updateItem` |

`:itemId` is a UUID. `PATCH` accepts strict `{status: "done"|"skipped"|"pending"}`, takes a per-user row lock (consistent with regenerate), preserves first `completedAt` across done/skipped/pending transitions, and returns `404 NOT_FOUND` when the item is not in the user's active plan. `GET /training/plan` archives an active plan whose `weekStart < current UTC Monday` before returning (`plan: null`, archived in history); `POST /training/plan/next-week` is the one-click next-week rollover (same auth/CSRF/rate limit and response/errors as regenerate; archives old plan, generates fresh current-week plan). Items include `origin` (`missed_contest|attempted_unsolved|weak_tag`); selector seeds high-priority missed-opportunity contest problems then attempted-unsolved contest problems (including unrated) first, and weak-tag fillers only fill remaining slots (with explicit `Weak-tag practice:` reason label); fallback rating ignores buckets with fewer than 3 attempted problems and caps at highest solved rating (default 1200). `POST /training/plan/sync` is deduped concurrently, has a 30-second cooldown, dedicated `training-sync-write` quota, and aborts on client disconnect. Summary is plain text. Archived plans older than 180 days and unverified accounts older than 48 hours are removed by cleanup; all cleanup deletes are batched chunks with statement/lock timeouts configured. `POST /training/plan/regenerate` is scoped to the saved handle (case-insensitive), returns `422 TRAINING_ANALYSIS_REQUIRED` when no matching completed analysis exists, `409 TRAINING_GENERATION_IN_PROGRESS` during an in-flight generation, and `422 TRAINING_INSUFFICIENT_PROBLEMS` when fewer than 5 candidates are available (existing plan kept); it refetches submissions once via raw `CodeforcesHttpClient` (bypassing the 15-minute cache) while problemset uses the shared 24h bounded cache, links sibling fetch aborts and request-disconnect aborts, and has a 120-second outer timeout (`504 CODEFORCES_TIMEOUT`). Regeneration preserves done/skipped item state for the same problem identity and archives the prior plan. `GET /training/plan` and the auto hook use cached submissions. Auto generation after analysis completion is fire-and-forget (does not hold the SSE stream open after `complete`; Vercel uses `waitUntil`; failure logged `analysis.training_plan_failed`, analysis unaffected); it runs only when the analysis handle matches the user's saved handle, skips when already generating or fewer than 5 candidates are available, and DB-guards inserts by source analysis id/recency so stale auto hooks cannot overwrite newer plans. Archived plans retained as history (180-day cleanup retention). Weekly streak buckets derive from `training_plan_items.completed_at` UTC Mondays, not `plan.week_start`. Codeforces problem link: `https://codeforces.com/contest/{contestId}/problem/{index}`. `POST /training/plan/sync` auto-detects accepted submissions after plan creation via cached Codeforces submissions (120s timeout -> `504 CODEFORCES_TIMEOUT`), marks only matching `pending` items `done` at earliest accepted time (skipped/done unchanged), always updates `training_plans.last_synced_at`, and is a 200 no-op when no active plan exists (idempotent matches; `lastSyncedAt` refreshes).

## Middleware order (src/app.ts)

`tracingMiddleware` → `requestId` → `metricsMiddleware` → `helmet` → `cors` → global rate limit → `/healthz`, `/readyz`, `/metrics` (before JSON/session) → `express.json` (100 KB) → session → session tracking touch → initial-admin bootstrap middleware (all `/api/v1` requests, before the CSRF-token route and CSRF protection) → CSRF token endpoint → `csrfProtection` → `authRouter` → `usersRouter` → `avatarRouter` → `aiSettingsRouter` → `analysisRouter` → `sharedAnalysisRouter` → `contestsRouter` → `trainingRouter` → `adminRouter` → `coachRouter` → `notFound` → `error`.

Role bootstrap (`INITIAL_ADMIN_EMAIL`, optional; empty = unset) also runs once at server startup on non-Vercel runtimes (`server.ts`); Vercel relies on the middleware on the first `/api/v1` request (including `GET /api/v1/auth/csrf`). Under transaction advisory lock `pg_advisory_xact_lock(740001)`, it promotes the matching active verified user to `admin` only when no active admin exists, records `admin_bootstrapped` (actor null, target promoted user, metadata includes `{email}` + actor/target snapshots), and caches `promoted`/`admin_exists` per process; `no_candidate` retries with a 30-second cooldown and logs a warning. If an active admin exists or no matching eligible user exists, nothing changes. Admin `changeRole`/`deactivate` and self `POST /users/me/deactivate` / `DELETE /users/me` share the same advisory lock and last-active-admin invariant; reactivate, session revocation, and coach-link assign/unassign do not take the advisory lock. `admin`/`coach` guards use a fresh DB lookup after `authenticate`; they are not cached in the session. Pending migrations run via the manually dispatched production-gated `.github/workflows/migrate.yml` (`environment: production`, `npm run db:migrate`) or explicit command; `vercel.json` `buildCommand` is `npm run build` only; non-Vercel server startup and a lazy once-per-runtime migration in `api/index.ts` remain as safety nets (migration failure returns the standard `500` envelope `{error:{code:"DATABASE_MIGRATION_FAILED",message:"Database migration failed."}}` with CORS headers and retries on a later request); `vercel.json` function `includeFiles` bundles `{src,dist}/database/migrations/**`; the loader tries module-relative `migrations` plus cwd `src`/`dist` candidates, skipping empty/missing directories and working independent of process cwd. Server startup and Vercel (`waitUntil`) run single-flight, throttled maintenance (mail outbox 15s, pending training drain 15s, cleanup/cron due check 60s, stale-analysis recovery 60s) with cron force-running all tasks immediately; server hourly timers use single-flight guards and `cleanupIfDue` stays at most once per 24h. Weekly digests are scanned in keyset batches (500 users/page) and server timer runs them at most once per 24h.

## Shared — `/api/v1/shared`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/shared/:token` | – | – | `analysis-read` | `AnalysisShareController.getPublic` |

## Operations — app root

| Method | Path | Auth | CSRF | Handler |
|--------|------|------|------|---------|
| GET | `/healthz` | – | – | `app.ts` |
| GET | `/readyz` | – | – | `app.ts` (DB readiness check) |
| GET | `/metrics` | – | – | `app.ts` (Prometheus text; dev/test public; production requires `Authorization: Bearer METRICS_TOKEN`, hidden `404` when unset) |

Sources: `src/app.ts`, `src/server.ts`, `src/modules/auth/auth.routes.ts`, `src/modules/users/users.routes.ts`, `src/modules/users/avatar.routes.ts`, `src/modules/analysis/analysis.routes.ts`, `src/modules/contests/contests.routes.ts`, `src/modules/training/training.routes.ts`, `src/modules/ai/ai-settings.routes.ts`, `src/modules/rbac/admin.routes.ts`, `src/modules/rbac/coach.routes.ts`, `src/middlewares/require-role.middleware.ts`, plus the controllers, validation schemas, services, and middleware files they reference.

## AI settings — `/api/v1/ai`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/ai/settings` | A | – | `profile-read` | `AiSettingsController.getSettings` |
| PUT | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.saveKey` |
| DELETE | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.deleteKey` |
| PUT | `/ai/preference` | A | yes | `profile-write` | `AiSettingsController.setPreference` |

`POST /analyses` and `POST /analyses/:analysisId/retry` accept optional `aiProvider` + `aiModel` for one-run AI selection; omitted values resolve from saved preference then server Gemini. `GET /api/v1/ai/usage` (`profile-read`) returns the daily server-key Gemini section-request usage snapshot (default 50 per account/day ≈ 10 analyses at 5 sections each; shared server-wide ceiling 1,000 section requests/day); analysis creation is limited to 10 new analyses/hour/user (20/hour/IP).

## Detailed route reference

### Auth details

#### GET /api/v1/auth/csrf

- Auth/CSRF/rate: public; CSRF not required; rate category `csrf`. Handler: `createCsrfTokenHandler(frontendUrl)` in `src/app.ts` (mounted before `csrfProtection`).
- Query/body: none.
- Success: `200 OK` with `Cache-Control: no-store, private`; body `{"data":{"csrfToken":"<base64url>"}}`. Reuses an existing session-bound token or creates one and saves the session. Missing `Origin` is allowed; a present `Origin` must equal `FRONTEND_URL` or the handler returns `403 CSRF_INVALID`.
- Errors: `403 CSRF_INVALID` (origin mismatch), `429 RATE_LIMITED` (category/global), `500 INTERNAL_ERROR`.
- Notes: anonymous session cookie may be established by the session middleware; token is preserved across login session-ID regeneration. The initial-admin bootstrap middleware runs before this route on all `/api/v1` requests.

#### POST /api/v1/auth/signup

- Auth/CSRF/rate: public; CSRF required; rate category `auth`. Handler: `AuthController.signup`.
- Body (strict, no extra fields): `username` (trimmed, lowercased, 3–32 chars, `[a-z0-9_]+`), `email` (trimmed, lowercased, valid email, max 254), `password` (12–72 UTF-8 bytes; no other composition rule).
- Success: `202 Accepted` with `{"data":{"message":"If registration can proceed, verification instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: creates an unverified local account plus a 15-minute verification code in one transaction; duplicate username/email silently returns the same 202 without revealing existence. When the account is created, verification mail delivery is awaited (runtime outbox enqueue; delivery failures are logged without failing the request); records audit event `signup`.

#### POST /api/v1/auth/email-verifications/confirm

- Auth/CSRF/rate: public; CSRF required; rate category `verification` (IP + normalized email account key). Handler: `AuthController.confirmEmail`.
- Body (strict): `email` (same normalization as signup), `code` (string of exactly six decimal digits).
- Success: `200 OK` with `{"data":{"message":"Email verified. You can now log in."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 INVALID_VERIFICATION_CODE` (unknown/invalid/expired/consumed or fifth failed attempt), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the code and marks the user verified, clearing any pre-set local `password_hash` so the first verified login requires password reset or Google sign-in. Wrong codes increment attempts (max 5 usable attempts); expired codes are consumed.

#### POST /api/v1/auth/email-verifications/resend

- Auth/CSRF/rate: public; CSRF required; rate category `verification` (IP + normalized email account key). Handler: `AuthController.resendVerification`.
- Body (strict): `email` (same normalization as signup).
- Success: `202 Accepted` with `{"data":{"message":"If the account needs verification, instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: only sends when an unverified account exists and no pending verification for that user/purpose was issued in the last 60 seconds; otherwise silently no-ops. Supersedes pending verification codes and awaits mail enqueue; unknown accounts perform a small configurable timing delay.

#### POST /api/v1/auth/login

- Auth/CSRF/rate: public; CSRF required; rate category `login`. Handler: `AuthController.login`.
- Body (strict): `identifier` (trimmed, lowercased, 1–254 chars; username or email), `password` (1–72 UTF-8 bytes).
- Success: `200 OK` with normal login, or `202 Accepted` when two-factor is enabled. `200` sets/rotates `cfai.sid` cookie and returns `{"data":{"user":{"id","username","email","role","codeforcesHandle","isVerified","twoFactorEnabled","createdAt","displayName","bio","links","avatarUrl","deactivatedAt"}}}` (`publicUser` shape; `role` is `user|admin|coach`; profile fields are nullable/optional). `202` creates no session, emails a 6-digit code, and returns `{"data":{"twoFactorRequired":true,"email":"<email>","challengeToken":"<signed-token>"}}`; the signed time-limited `challengeToken` binds the 2FA challenge to the password-verified login attempt and is required for verify/resend.
- Errors: `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 CSRF_INVALID`, `403 ACCOUNT_DEACTIVATED` (local deactivated account), `403 EMAIL_VERIFICATION_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: unknown user, Google-only account without local password, or wrong password all return `401 INVALID_CREDENTIALS` (failed login audit recorded when an account exists). For non-2FA login, regenerates session ID while preserving CSRF token, sets `authenticatedAt`, touches session tracker, records `login`. Deactivated check occurs before unverified check. For 2FA login, no session is created until `POST /auth/login/two-factor` verifies the code and `challengeToken`; `login` is audited only then.

#### POST /api/v1/auth/login/two-factor

- Auth/CSRF/rate: public; CSRF required; rate category `two-factor` (20/15 min/IP + 5/15 min per normalized account, failed attempts only). Handler: `AuthController.loginTwoFactor`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), `code` (exactly six decimal digits), `challengeToken` (required signed, 10-minute challenge token from `POST /auth/login` 202 or the Google `status=two_factor` redirect; bound to user/email and persisted `jti`).
- Success: `200 OK`; rotates session, preserves CSRF token, sets `cfai.sid`, records audit `login`, returns `{"data":{"user":{...publicUser}}}` including `role` and `twoFactorEnabled`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `403 ACCOUNT_DEACTIVATED`, `403 EMAIL_VERIFICATION_REQUIRED`, `422 VALIDATION_ERROR`, `422 INVALID_TWO_FACTOR_CHALLENGE` (invalid/expired/consumed/mismatched challenge token), `422 INVALID_VERIFICATION_CODE` (invalid/expired/consumed code), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: verifies the password/Google-issued challenge token and consumes the single-use `two_factor` code, then atomically consumes the persisted `two_factor_challenges` row; replay or consumed-row failure returns `422 INVALID_TWO_FACTOR_CHALLENGE` without creating a session; does not allow a passwordless login from email+code alone.

#### POST /api/v1/auth/login/two-factor/resend

- Auth/CSRF/rate: public; CSRF required; rate category `two-factor`. Handler: `AuthController.resendTwoFactor`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), `challengeToken` (required signed challenge token from the original login 202 or Google `two_factor` redirect).
- Success: `202 Accepted` with `{"data":{"message":"If two-factor is enabled, a new code will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `422 INVALID_TWO_FACTOR_CHALLENGE` (missing/invalid/expired/consumed/replayed challenge token, email/user mismatch, or no active persisted challenge row), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires an active unconsumed unexpired database challenge row (so resend after successful verify fails with `422`); silently no-ops unless two-factor is enabled, verified, and active; the challenge token is validated before any send; respects the 60-second issuance cooldown and never discloses account existence.

#### POST /api/v1/auth/logout

- Auth/CSRF/rate: `A`; CSRF required for a current authenticated session (explicitly bypassed when session has no current authenticated user); rate category `auth`. Handler: `AuthController.logout` (authenticate runs after rate limiter).
- Body: none.
- Success: `204 No Content`, destroys current server-side session and clears `cfai.sid` cookie (no JSON body).
- Errors: `401 AUTH_REQUIRED` (missing/expired session; can be reached without CSRF due to bypass), `403 CSRF_INVALID` (current session with bad/missing Origin or token), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: records audit event `logout` for the user before destroying the session.

#### POST /api/v1/auth/reactivate

- Auth/CSRF/rate: public; CSRF required; rate category `login`. Handler: `AuthController.reactivate`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), `password` (1–72 UTF-8 bytes).
- Success: `200 OK` with `{"data":{"user":{...},"message":"Account reactivated. You can now log in."}}`; `user` is the public profile shape including `role` and `twoFactorEnabled`; does not create an authenticated session.
- Errors: `400 BAD_REQUEST`, `401 INVALID_CREDENTIALS`, `403 CSRF_INVALID`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 ACCOUNT_DEACTIVATED` (admin-deactivated account; admin must reactivate), `409 ACCOUNT_NOT_DEACTIVATED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `404 NOT_FOUND` (state race), `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires local password and verified account; only clears self-deactivation (`deactivated_at` and `deactivated_by_admin = false`, query requires `deactivated_by_admin = false`), records audit `account_reactivated`. `403 EMAIL_VERIFICATION_REQUIRED` is returned before the deactivated check.

#### POST /api/v1/auth/password/forgot

- Auth/CSRF/rate: public; CSRF required; rate category `recovery` (IP + normalized email account key). Handler: `AuthController.forgotPassword`.
- Body (strict): `email` (trimmed/lowercased valid email max 254).
- Success: `202 Accepted` with `{"data":{"message":"If an account matches, password-reset instructions will be sent."}}`.
- Errors: `400 BAD_REQUEST`, `403 CSRF_INVALID`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: sends only if the email exists and no pending password-reset token was issued in the last 60 seconds; token lifetime is 30 minutes; supersedes pending reset codes; mail delivery is awaited (runtime outbox enqueue); unknown accounts perform a small configurable timing delay (`unknownAccountDelayMs`, default 5 ms).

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
- Success: `302 Found` to fixed frontend path `<FRONTEND_URL>/auth/callback`; login `?status=success` (session cookie set/regenerated), link `?status=linked`, or `?status=two_factor&email=<email>&challengeToken=<token>` when two-factor is enabled (no session yet; complete via `POST /auth/login/two-factor` with `{email, code, challengeToken}`). Google-only accounts have no password login, so 2FA is enforced via this Google redirect challenge.
- Errors: callback handling failures redirect to the fixed frontend callback with `?status=error&code=<ERROR_CODE>` using stable codes matching the error envelope (HttpError codes): `BAD_REQUEST` (expired/mismatched state or missing code), `AUTH_REQUIRED` (link callback with missing current user), `EMAIL_VERIFICATION_REQUIRED` or `OAUTH_EMAIL_MISMATCH` (link callback), `ACCOUNT_DEACTIVATED` (deactivated local/admin-deactivated Google-only account), `OAUTH_FAILED`, `ACCOUNT_LINK_REQUIRED`, `OAUTH_ACCOUNT_CREATE_FAILED`, and `OAUTH_CONFIGURATION_ERROR`. Malformed callback query itself fails pre-handler validation as `400 BAD_REQUEST` JSON, and the pre-handler OAuth limiter returns JSON `429 RATE_LIMITED`. Self-deactivated Google-only accounts reactivate automatically; admin-deactivated Google-only accounts stay blocked until admin reactivation.
- Notes: clears and saves `oauthState` before processing, so callbacks are one-time. Validates state, PKCE/token, issuer, verified email, subject, and nonce; Google identity links only when the verified email equals the logged-in account email. A Google login matching an existing unverified local email claims it (mailbox proof: verified, Google linked, local password cleared); verified local accounts still require `ACCOUNT_LINK_REQUIRED` explicit link. Login regenerates session/preserves CSRF, touches tracker, records audit `login` and, when reactivated, `account_reactivated`; link records `google_linked`. On an expired-session link failure the controller destroys the session and clears the cookie. Provider error text/tokens are never forwarded. When the Google user has 2FA enabled (`twoFactorEnabled`), callback issues a 10-minute bound challenge, emails a code, and returns `status=two_factor` with email + challengeToken without creating a session; reactivation is audited before redirect. HttpError callback failures redirect as `status=error&code=<error.code>`.

#### GET /api/v1/auth/google/link (and POST compatibility)

- Auth/CSRF/rate: `A`; GET needs no CSRF (browser redirect; session cookie still required), while the retained `POST /auth/google/link` requires CSRF; rate category `oauth`. Handler: `GoogleOAuthController.startLink` (with `authenticate`).
- Body: none (no body validation).
- Success: `302 Found` with `Location` to Google's authorization endpoint. Completion returns to frontend callback with `status=linked`.
- Errors: `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` (or `403 CSRF_INVALID` for POST), `409 OAUTH_ACCOUNT_ALREADY_LINKED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` (callback failures redirect with `status=error&code=...`).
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
- Success: `200 OK` with `{"data":{"user":{"id","username","email","role","codeforcesHandle","isVerified","twoFactorEnabled","createdAt","displayName","bio","links","avatarUrl","deactivatedAt"},"coachIds":["<uuid>",...]}}`. `role` is `user|admin|coach` (default `user`); `coachIds` lists IDs of active, verified, assigned coaches (only `role='coach'` with `is_verified=true` and `deactivated_at IS NULL`), ordered by coach username ascending. `links` is always an object with `website/github/linkedin/twitter/codeforces` values as trimmed strings or `null`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (user row missing), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; session tracking middleware touches the current session. `coachIds` is derived from `coach_students` links and omits inactive/ineligible coaches.

#### GET /api/v1/users/me/coaches

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `UsersController.listCoaches`.
- Path/query/body: none (no validation schema).
- Success: `200 OK` with `{"data":{"coaches":[{"id","username","role","codeforcesHandle","isVerified","createdAt","displayName","bio","links","avatarUrl"}]}}`. Only active, verified, assigned coaches (`coach_students` link for the requesting student, with coach `role='coach'`, `is_verified=true`, `deactivated_at IS NULL`), ordered by `username ASC`. This is the basic coach profile; it does **not** include `email` or `deactivatedAt`. `role` is always `coach`.
- Errors: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; derived from the same filtered coach set as `coachIds` on `GET /users/me`.

#### PATCH /api/v1/users/me

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `UsersController.updateProfile`.
- Body: strict object with at least one field:
  - `username`: trimmed/lowercased 3–32 chars `[a-z0-9_]+`.
  - `codeforcesHandle`: trimmed 3–24 chars `[A-Za-z0-9_-]+`, or `null`.
  - `displayName`: trimmed 1–80 chars or `null`; blank string normalizes to `null`.
  - `bio`: trimmed max 500 chars or `null`; blank string normalizes to `null`.
  - `links`: strict object of optional nullable URL fields `website`, `github`, `linkedin`, `twitter`, `codeforces`; each trimmed max 300 and must be an `http:`/`https:` URL, blank string normalizes to `null`; provided link keys merge with existing stored links, preserving omitted keys.
- Success: `200 OK` with updated `{"data":{"user":{...}}}` in publicUser profile shape including `role` and `twoFactorEnabled`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 CONFLICT` (username taken; message says username is already in use), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: updates only provided fields; returns updated profile including `avatarUrl` and links.

#### DELETE /api/v1/users/me

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.deleteAccount`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; empty body or `{}` allowed. Local accounts require the correct current password; Google-only accounts require a Google login within the last 15 minutes (`authenticatedAt`) and may omit it.
- Success: `204 No Content`; destroys current session and clears `cfai.sid` cookie; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `404 NOT_FOUND`, `409 LAST_ADMIN_REQUIRED` (caller is the only active admin), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: hard-deletes the user (DB cascades user-owned rows, including `coach_students` links where the user is coach/student; audit events keep `ON DELETE SET NULL` references plus identity snapshots in metadata), deletes all session rows for the user, records audit `account_deleted` with null user id, and best-effort removes the avatar file. Re-authentication failures return 403 codes. Self delete takes transaction advisory lock `pg_advisory_xact_lock(740001)` and protects the last active admin with `409 LAST_ADMIN_REQUIRED` before deletion/session revocation/avatar cleanup.

#### POST /api/v1/users/me/email

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.requestEmailChange`.
- Body (strict): `email` (trimmed/lowercased valid email max 254), optional `password` (1–72 UTF-8 bytes). Local account requires valid current password; Google-only account requires recent Google login (within 15 minutes) and may omit password.
- Success: `202 Accepted` with `{"data":{"message":"If the address is available, verification instructions will be sent."}}`.
- Errors: `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_UNCHANGED`, `409 EMAIL_IN_USE`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires a verified current account; rejects same email before re-auth. Sets `pending_email` and issues a 6-digit code (15-minute expiry, max 5 attempts) only if no email-change verification was issued in the last 60 seconds (the cooldown check includes recently confirmed rows); records audit `email_change_requested` even when cooldown suppresses issuance; mail delivery is awaited (runtime outbox enqueue). Old email remains active until confirmation.

#### POST /api/v1/users/me/email/confirm

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.confirmEmailChange`.
- Body (strict): `code` (exactly six decimal digits), optional `password` (1–72 UTF-8 bytes; required for local accounts, optional for Google-only accounts with recent Google login within 15 minutes).
- Success: `200 OK` with updated `{"data":{"user":{...}}}` profile shape including `role`.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 EMAIL_IN_USE`, `422 VALIDATION_ERROR`, `422 INVALID_VERIFICATION_CODE` (missing/invalid/expired/used pending change), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the pending email-change code, updates `email` and sets `pending_email` null/`is_verified=true`; records audit `email_changed` and awaits notification mail to the old address (runtime outbox enqueue). Verifies re-auth before checking the code.

#### POST /api/v1/users/me/password

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.changePassword`.
- Body (strict): optional `currentPassword` (1–72 UTF-8 bytes), `newPassword` (12–72 UTF-8 bytes). Local accounts require matching `currentPassword`; Google-only accounts require recent Google login (within 15 minutes) and may omit `currentPassword` to set a first password.
- Success: `204 No Content`; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: updates password hash, revokes all other serialized sessions for the user in the same transaction (current session is kept), and records audit `password_changed`.

#### GET /api/v1/users/me/oauth-accounts

- Auth/CSRF/rate: `A`; no CSRF; rate category `profile-read`. Handler: `AccountController.listGoogleAccounts`.
- Path/query/body: none validated.
- Success: `200 OK` with `{"data":{"accounts":[{"provider":"google","linkedAt":"<ISO>"}]}}` (newest first).
- Errors: `401 AUTH_REQUIRED`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only list of linked OAuth identities.

#### POST /api/v1/users/me/two-factor

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.enableTwoFactor`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; local accounts require correct current password; Google-only accounts require recent Google login within 15 minutes and may omit password.
- Success: `202 Accepted` with `{"data":{"message":"If two-factor setup can proceed, a verification code will be sent."}}`; issues a 6-digit `two_factor_setup` code (15-minute expiry, 60-second cooldown) when state allows.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `403 ACCOUNT_DEACTIVATED`, `403 EMAIL_VERIFICATION_REQUIRED`, `404 NOT_FOUND` (account row missing), `409 TWO_FACTOR_ALREADY_ENABLED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: enables only after confirming the emailed code via `/users/me/two-factor/confirm`; no session change.

#### POST /api/v1/users/me/two-factor/confirm

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.confirmTwoFactor`.
- Body (strict): `code` (exactly six decimal digits).
- Success: `200 OK` with `{"data":{"user":{...publicUser}}}` and `twoFactorEnabled: true`; records audit `two_factor_enabled`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (account row missing before or after confirmation), `409 TWO_FACTOR_ALREADY_ENABLED`, `422 VALIDATION_ERROR`, `422 INVALID_VERIFICATION_CODE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: consumes the single-use `two_factor_setup` code and enables 2FA atomically; subsequent password or Google logins require the emailed `two_factor` challenge.

#### DELETE /api/v1/users/me/two-factor

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.disableTwoFactor`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; local accounts require correct current password; Google-only accounts require recent Google login within 15 minutes and may omit password.
- Success: `200 OK` with `{"data":{"user":{...publicUser}}}` and `twoFactorEnabled: false`; records audit `two_factor_disabled` when state changed.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND` (account row missing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: requires re-authentication; no-op when already disabled.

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
- Success: `200 OK` with `{"data":{"user":{... "role":"user|admin|coach", "avatarUrl":"/api/v1/avatars/<userId>?v=<avatarKey>"}}}` (same profile shape, includes `role`).
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `413 AVATAR_TOO_LARGE`, `422 VALIDATION_ERROR`, `422 AVATAR_INVALID_TYPE`, `404 NOT_FOUND` (user missing; new file cleaned up), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: stores avatar bytes in PostgreSQL `avatar_files`, atomically updates `avatar_key`, and best-effort deletes the previous file; deletes newly stored file if DB update fails. Works across Vercel/serverless instances; `UPLOAD_DIR`/`LocalAvatarStorage` remains for local dev/test.

#### DELETE /api/v1/users/me/avatar

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AvatarController.remove`.
- Body: none.
- Success: `200 OK` with updated profile where `avatarUrl` is `null` (profile includes `role`).
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: clears `avatar_key` and best-effort removes the stored file; removing when none exists still succeeds if user exists.

#### POST /api/v1/users/me/deactivate

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.deactivateAccount`.
- Body: optional strict object `{password?: string (1–72 UTF-8 bytes)}`; local accounts require correct password; Google-only accounts require recent Google login within 15 minutes and may omit password.
- Success: `204 No Content`; destroys current session and clears `cfai.sid` cookie; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 LAST_ADMIN_REQUIRED` (caller is the only active admin), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: soft-deactivates (`deactivated_at`, clearing `deactivated_by_admin`), deletes all session rows for the user in a transaction, records audit `account_deactivated`; self deactivate takes transaction advisory lock `pg_advisory_xact_lock(740001)` and rejects deactivating the last active admin with `409 LAST_ADMIN_REQUIRED` before updating or revoking sessions. Deactivated accounts are blocked from local login (`403 ACCOUNT_DEACTIVATED`); analysis emails pause while deactivated and notification preference is off.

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
- Success: `200 OK` with `{"data":{"events":[{"id","event","ip","userAgent","createdAt"}],"nextCursor":string|null}}`; newest first, millisecond-truncated `created_at` plus UUID id. Event values: `signup`, `login`, `login_failed`, `logout`, `password_changed`, `password_reset`, `email_change_requested`, `email_changed`, `google_linked`, `google_unlinked`, `account_deactivated`, `account_reactivated`, `account_deleted`, `two_factor_enabled`, `two_factor_disabled`, `data_exported`.
- Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only security audit log; `nextCursor` is null when no more rows.

#### POST /api/v1/users/me/export

- Auth/CSRF/rate: `A` + step-up re-auth + CSRF; password in JSON body (`{password}` or `{currentPassword}` for local accounts; Google-only accounts use recent 15-minute Google login and may send `{}`); query `format=json|csv`; rate category `account-export` (10/hour/user + 20/hour/IP). Handler: `ExportController.downloadPost`; query validated by `exportPostQuerySchema`, body by strict `exportBodySchema`. Writes `data_exported` auth event on success; errors include `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`.
- Success/response shape: same attachment response as `GET /api/v1/users/me/export` (`Cache-Control: no-store, private`).

#### GET /api/v1/users/me/export (legacy)

- Auth/CSRF/rate: `A` + step-up re-auth (recent 15-minute Google login for Google-only accounts; local-password accounts must use POST); no CSRF; rate category `account-export` (10/hour/user + 20/hour/IP). Handler: `ExportController.download`; strict query schema `exportQuerySchema` allows only `format` (password/currentPassword query params -> `422 VALIDATION_ERROR`). Writes `data_exported` auth event on success; errors include `403 REAUTH_REQUIRED` / `422 VALIDATION_ERROR`.
- Query: only optional `format` enum `json|csv` (default `json`); `password`/`currentPassword` query params and other unknown keys are rejected with `422 VALIDATION_ERROR` (use POST body for local-account password). Google-only accounts need a recent 15-minute Google login.
- Success: `200 OK` raw attachment (not envelope) with `Cache-Control: no-store, private`, `Content-Disposition: attachment; filename="upsolve-export-YYYY-MM-DD.json|csv"`, and `Content-Type: application/json; charset=utf-8` (JSON) or `text/csv; charset=utf-8` (CSV). CORS exposes `Content-Disposition`.
  - JSON: `{exportedAt, profile, preferences, analyses}`; `profile` is the profile shape including `role` (no password hash), `analyses` are all owned records newest first including `fullContent` when present and fields `id`, `userId`, `codeforcesUsername`, `status`, `selection`, `fullContent`, `errorCode`, `startedAt`, `completedAt`, `createdAt` (`selection` is the persisted normalized object or `null`).
  - CSV header `record_type,username,email,role,display_name,bio,codeforces_handle,analysis_id,analysis_handle,status,error_code,started_at,completed_at,created_at`; CRLF lines; one `profile` row then one `analysis` row per owned analysis; both row types include the user's `role` column; cells starting with `=`, `+`, `-`, `@`, tab, or CR are prefixed with `'` (formula-injection protection) and quoted when containing comma/quote/newline.
- Errors: `401 AUTH_REQUIRED`, `403 REAUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `404 NOT_FOUND` (profile row missing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only; writes `data_exported` auth event on success; no password hashes, API keys, or session secrets are included.

#### DELETE /api/v1/users/me/oauth-accounts/google

- Auth/CSRF/rate: `A`; CSRF required; rate category `profile-write`. Handler: `AccountController.unlinkGoogle`.
- Body (strict): `password` required (1–72 UTF-8 bytes); must match local password.
- Success: `204 No Content`; no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 INVALID_CURRENT_PASSWORD`, `403 CSRF_INVALID`, `404 NOT_FOUND` (user missing or account not linked), `409 LOCAL_PASSWORD_REQUIRED` (Google-only account with null password hash), `422 VALIDATION_ERROR` (including missing/malformed password), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: unlinks the Google identity inside a transaction after current-password check; records audit `google_unlinked`.

### Avatar details

#### GET /api/v1/avatars/:userId?v=<avatarKey>

- Auth/CSRF/rate: public; no CSRF; rate category `profile-read` (anonymous user key falls back to IP). Handler: `AvatarController.get`; params validated by `avatarParamsSchema`, query by `avatarQuerySchema`; router mounted separately on `/api/v1/avatars` when `avatarRouter` dependency is present (runtime always provides it).
- Path: `userId` must be a UUID (`422 VALIDATION_ERROR` otherwise). Query: required `v=<avatarKey>` capability matching the current avatar key (`404 NOT_FOUND` on mismatch); body none.
- Success: `200 OK` raw image bytes; headers `Content-Type: image/jpeg|image/png|image/webp`, `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: private, no-store`. Legacy pre-fix rows are lazily re-encoded with sharp (EXIF/GPS stripped) and marked processed on first read. Not a JSON envelope.
- Errors: `404 NOT_FOUND` (no avatar key/file, deactivated user, key mismatch, or corrupt legacy image), `422 VALIDATION_ERROR` (invalid UUID or missing `v`), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: public capability route; no cookie required.

### Analysis details

#### POST /api/v1/analyses

- Auth/CSRF/rate: `A` at route; verified email is enforced inside `PostgresAnalysisRepository.createAndStart` and missing verification returns `403 EMAIL_VERIFICATION_REQUIRED`; CSRF required; rate category `analysis-create` (10/hour/user + 20/hour/IP). Handler: `AnalysisController.create`.
- Headers/body: `Content-Type: application/json`, `Accept: text/event-stream`, optional `Idempotency-Key` (trimmed 1–128 chars matching `[A-Za-z0-9._:-]+`; invalid -> `422 VALIDATION_ERROR` before streaming). Body is strict `createAnalysisSchema`: optional `codeforcesUsername` (trimmed 3–24 chars `[A-Za-z0-9_-]+`), optional strict `selection` (`{contestIds: number[]}` with 1–100 unique positive safe integers normalized sorted ascending, OR `{dateRange:{from:"YYYY-MM-DD",to:"YYYY-MM-DD"}}` with real UTC calendar dates and `from <= to`, inclusive whole UTC days (no future-date or span restriction; mixed/extra keys rejected), optional `aiProvider` (enum `gemini|xai|deepseek|opencode|custom`), optional `aiModel` (trimmed 1–128 chars); `aiProvider` and `aiModel` must be provided together, otherwise `422 VALIDATION_ERROR`. Extra fields fail validation. Omit `selection` for full history.
- Selection: full Codeforces history is fetched internally then filtered; submissions filter on `creationTimeSeconds`, rating changes on `ratingUpdateTimeSeconds`, and `contestIds` filters both by contest id. Zero selected submissions is not a pre-stream 422: the response is `200` SSE with `meta`, then a terminal `error` event `{code:"ANALYSIS_SELECTION_EMPTY",message,retryable:false,stage:"analysis_failed"}`, the row persists `failed` with `error_code: ANALYSIS_SELECTION_EMPTY`, and no AI section runs. Scoped runs reuse existing AI sections/budget. The normalized selection is persisted in `analyses.selection` (migration `011_analysis_selection.sql`), exposed in history/get/status responses and as optional `metadata.selection` in report V1 only when scoped; `schemaVersion`/`metricVersion` remain `1.0.0` and legacy reports omit `selection`.
- Handle resolution: omitted `codeforcesUsername` falls back to saved profile `codeforcesHandle`; if neither exists, `422 VALIDATION_ERROR` ("A Codeforces username is required.") before streaming.
- Idempotency: per user + key. Reusing a key returns the existing analysis (`created:false`) if handle matches regardless of changed payload/selection; the stream emits `meta` for the existing analysis ID and replays terminal events, waiting via polling while it is still pending/processing. Reusing a key with a different resolved handle returns `409 IDEMPOTENCY_CONFLICT` before streaming. AI selection is used only for a newly created run; replayed runs keep the original result and selection.
- Success: `200 OK` SSE response (not JSON) with headers `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`, `X-Accel-Buffering: no`. Frames are `event: <name>\ndata: <single-line JSON>\n\n`: `meta` first (`{analysisId,status:"processing",createdAt}`), then zero or more `progress` (`{stage,progress,message,section?}`), `section` (`{section,output}`), optional `: heartbeat` comment every 15s, and terminal `complete` (`{analysisId,status:"completed",completedAt,reportUrl}`) or `error` (`{code,message,retryable,stage,section?}`). Full protocol: [SSE_PROTOCOL.md](SSE_PROTOCOL.md).
- Errors before streaming: `400 BAD_REQUEST`, `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED` (verified and active), `403 CSRF_INVALID`, `409 IDEMPOTENCY_CONFLICT` or `ANALYSIS_STATE_CONFLICT` (created/retried row could not transition to processing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`. Processing failures after headers open are one terminal SSE `error` event; Codeforces/provider failures expose stable safe codes, any 4xx/5xx `HttpError` maps to its code with `retryable` true for status >= 500 and false otherwise, and other errors become `ANALYSIS_FAILED` with `retryable:false` and `stage:"analysis_failed"`.
- Notes: records an owned pending row, transitions to processing with a 5-minute processing lease before `meta`; on success atomically persists validated full report (clearing lease) and only then emits `complete`; failure persists `failed` + sanitized `error_code` (clearing lease) and never stores a partial report. Cancel/complete/fail races are handled: lost completion or lost failure transitions emit `ANALYSIS_CANCELLED` without duplicate notifications; pre-cancelled records skip pipeline work. AI provider fallback discards earlier primary sections and re-runs all sections on the fallback provider/model so report `metadata.ai` matches every section; SSE emits no duplicate `section` events or `ai_section_*` start boundaries and never decreases progress. If SSE setup throws, the controller is unregistered and the owned processing row is persisted failed/cancelled (no orphaned processing row). Client disconnect does not stop an owned run (discovery via status/history), explicit cancel aborts in-flight work; completion/failure sends async email via outbox when account has email, is not deactivated, and `notifications.analysisEmails` is not false. Optional `aiProvider`/`aiModel` selection is resolved when processing starts; omitted uses saved preference if valid, else server Gemini; an explicit selection without saved credential/allowed model fails the run with SSE `error` (`ANALYSIS_FAILED`) and marks it failed rather than returning a pre-stream 4xx.

#### GET /api/v1/analyses

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.list`; route requires configured history service.
- Query: strict object (`listAnalysesQuerySchema`; unknown query keys fail): optional `limit` coerced integer 1–50 (default 20), optional `cursor` string 1–256 chars (opaque base64url filter-bound `{createdAt,id,f}` from `nextCursor`; status/handle filter mismatch returns `422 VALIDATION_ERROR`), optional `status` enum `pending|processing|completed|failed|cancelled`, optional `handle` exact trimmed case-insensitive Codeforces handle.
- Success: `200 OK` with `{"data":{"analyses":[{"id","codeforcesUsername","status","selection","startedAt","completedAt","createdAt"}],"nextCursor":string|null}}`; only the authenticated user's analyses, newest first by millisecond-truncated `created_at` desc then `id` desc; no `fullContent`. `selection` is the persisted normalized selection object or `null` for full history.
- Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: read-only paginated history with optional exact status/handle filters.

#### GET /api/v1/analyses/compare

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.compare`; route requires configured history service.
- Query (strict): required `baseId` UUID, required `targetId` UUID. Same IDs fail `422 VALIDATION_ERROR`.
- Preconditions: both analyses owned by session user and completed (`404 NOT_FOUND` missing/not owned, `409 ANALYSIS_NOT_COMPLETED`), same user + same Codeforces handle case-insensitive (`422 COMPARE_HANDLE_MISMATCH`), same `schemaVersion`/`metricVersion` (`422 COMPARE_INCOMPATIBLE`). Different selections/date ranges allowed; no chronological order requirement. Deterministic only; no AI/cache/PDF.
- Success: `200 OK` with `{"data":{"base":{"analysisId","codeforcesUsername","createdAt","selection","schemaVersion","metricVersion"},"target":{...},"scalar":{"activityMetrics":{"<metric>":{"base","target","delta","direction"}},"performanceMetrics":{...},"consistencyMetrics":{...}},"collections":{"topicStatistics":[{"key","base","target","status"}],"difficultyStatistics":[...],"languageStatistics":[...],"ratingProgression":[...]}}}`. Scalar `delta` is `target - base` or `null` when either value is null; `direction` only `up|down|same|unknown`. Collections use sorted union keys with `base`/`target` item or `null` and `status` `added|removed|changed|unchanged`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `422 COMPARE_HANDLE_MISMATCH`, `422 COMPARE_INCOMPATIBLE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### POST /api/v1/analyses/bulk-delete

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisHistoryController.bulkDelete`; route requires configured history service.
- Body (strict): `{analysisIds: UUID[]}` with 1–100 unique UUIDs; extra keys/duplicates fail `422 VALIDATION_ERROR`.
- Preconditions/semantics: owner-only atomic deletion; if any ID is missing/not owned -> `404 NOT_FOUND`; if any selected analysis is `processing` -> `409 ANALYSIS_IN_PROGRESS` (none deleted). `pending` and terminal (`completed`/`failed`/`cancelled`) analyses are deletable. Deletes rows/persisted reports in one transaction/statement.
- Success: `200 OK` with `{"data":{"deletedIds":[UUID,...]}}` in input order.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_IN_PROGRESS`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/analyses/:analysisId/visualizations

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.visualizations`; route requires configured history service.
- Path: `analysisId` must be a UUID (`422 VALIDATION_ERROR` otherwise). Query/body: none.
- Success: `200 OK` with `{"data":{"analysisId":"<uuid>","ratingProgression":[...],"topicSolveRates":[{"tag","attemptedProblems","solvedProblems","solveRate"}],"difficultySolveRates":[{"label","attemptedProblems","solvedProblems","solveRate"}]}}`; chart-ready series derived from the validated stored completed report. Empty source data yields empty arrays.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (also another user's ID), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR` or stored-report-invalid code for corrupted stored content.
- Notes: requires owned analysis with status `completed`; parsing stored `full_content` must match report schema.

#### GET /api/v1/analyses/:analysisId

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.get`; route requires configured history service.
- Path: `analysisId` UUID. Query/body: none.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","selection","errorCode","startedAt","completedAt","createdAt","fullContent"}}}`; `selection` is normalized object or `null`; `errorCode` is null unless failed/cancelled/etc; `fullContent` is null unless status `completed`, in which case it is the complete validated report defined in [ANALYSIS_DATA_CONTRACT.md](ANALYSIS_DATA_CONTRACT.md) (never partial).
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
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","selection","errorCode","startedAt","completedAt","createdAt"}}}`; lightweight polling view without `fullContent`; `selection` normalized object or `null`.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: clients may disconnect from SSE and poll this route; values include `pending|processing|completed|failed|cancelled` and persisted sanitized `errorCode`.

#### GET /api/v1/analyses/:analysisId/export

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `AnalysisHistoryController.exportReport`; route requires configured history service.
- Path: `analysisId` UUID. Query: strict object (`exportQuerySchema`; unknown query keys fail): optional `format` enum `markdown` (default), `csv`, or `pdf`.
- Success: `200 OK` raw report attachment with `Content-Type: text/markdown; charset=utf-8`, `text/csv; charset=utf-8`, or `application/pdf` and `Content-Disposition: attachment; filename="analysis-<analysisId>.md|csv|pdf"`; CORS exposes `Content-Disposition`. Markdown includes profile/activity, topics/difficulty tables, languages, topic strength, recommended problems, strengths/growth/interpretations, plus `Selection: ...` when scoped, and escapes Markdown/HTML metacharacters, pipes, and newlines in untrusted/free text; CSV has `section,label,metric,value` rows including `metadata.selection` (when scoped), `language`, `topicStrength`, and `recommendedProblem` rows; PDF is a paginated WinAnsi text-rendered attachment of the same Markdown report (Helvetica/Courier text). Accented Latin renders via WinAnsi/CP1252; characters outside WinAnsi (for example Arabic) are replaced with `?` and the response includes `X-Export-Warning: PDF_UNICODE_UNSUPPORTED: <n> character kind(s) outside WinAnsi replaced with ?.`. Scoped reports include `metadata.selection` in the report content.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / stored-report-invalid.
- Notes: read-only; requires owned completed analysis with valid stored report.

#### POST /api/v1/analyses/:analysisId/cancel

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisController.cancel` (always mounted from `AnalysisService`).
- Path: `analysisId` UUID. Body: none.
- Success: `202 Accepted` with `{"data":{"analysisId":"<uuid>","status":"cancelled"}}`.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_ACTIVE` (only pending or processing can be cancelled), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: atomically marks owned pending/processing row `cancelled` (sets `started_at` if null) and aborts any registered in-flight pipeline controller; in-flight handler persists/emits `ANALYSIS_CANCELLED` and sends failure notification with code `ANALYSIS_CANCELLED` (subject to email prefs/deactivation). Terminal analyses return 409; no partial report persisted.

#### POST /api/v1/analyses/:analysisId/retry

- Auth/CSRF/rate: `A`; verified and active user enforced inside `PostgresAnalysisJobRepository.createRetry` (`403 EMAIL_VERIFICATION_REQUIRED` otherwise); CSRF required; rate category `analysis-write` (10/hour/user + 10/hour/IP). Handler: `AnalysisController.retry` (always mounted).
- Path: `analysisId` UUID. Headers: optional `Idempotency-Key` same validation as create (`422 VALIDATION_ERROR` before stream). Body: same strict `createAnalysisSchema` as create: optional `codeforcesUsername` (validated but handle used for retry is always the original analysis's `codeforcesUsername`), optional `selection` (parsed/validated but ignored; retry preserves the original analysis's persisted selection), optional `aiProvider` + `aiModel` together (selection for a newly created retry; ignored on replay).
- Success: `200 OK` SSE stream identical in headers, framing, events, heartbeat, terminal semantics to `POST /api/v1/analyses` (a zero-submission scoped run follows the same SSE `ANALYSIS_SELECTION_EMPTY` error contract); returns a new analysis row linked by `retried_from_analysis_id`; original row unchanged.
- Errors before streaming: `400 BAD_REQUEST`, `401 AUTH_REQUIRED`, `403 EMAIL_VERIFICATION_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (original missing/not owned), `409 ANALYSIS_NOT_RETRYABLE` (original status not `failed` or `cancelled`), `409 IDEMPOTENCY_CONFLICT`, `409 ANALYSIS_STATE_CONFLICT` (state changed before processing start), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`. Errors after headers open use SSE `error`.
- Notes: `createRetry` checks verified+active user, inserts a new pending row, then transitions to processing with a lease; `unverified` and `state_conflict` outcomes map to `403 EMAIL_VERIFICATION_REQUIRED` and `409 ANALYSIS_STATE_CONFLICT`. Idempotent replay follows the same wait/replay behavior as create. Retry preserves the original selection in both `analyses.selection` and report `metadata.selection` when completed.

#### POST /api/v1/analyses/:analysisId/share

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisShareController.create`; route requires configured share service.
- Path: `analysisId` UUID. Body: none.
- Success: `200 OK` with `{"data":{"share":{"analysisId":"<uuid>","token":"<base64url>","path":"/api/v1/shared/<token>","createdAt":"...","expiresAt":"..."}}}`; token is 32 random bytes base64url-encoded (SHA-256 `token_hash` stored for lookup), expires after 90 days, and POST renews an expired share; repeated calls return the existing token.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing/not owned), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: only completed owned analyses can be shared; `createOrGet` is idempotent per analysis; public access via `/shared/:token`.

#### DELETE /api/v1/analyses/:analysisId/share

- Auth/CSRF/rate: `A`; CSRF required; rate category `analysis-write`. Handler: `AnalysisShareController.revoke`; route requires configured share service.
- Path: `analysisId` UUID. Body: none.
- Success: `204 No Content`; deletes any share row for the owned analysis (idempotent; succeeds if none existed); no JSON body.
- Errors: `401 AUTH_REQUIRED`, `403 CSRF_INVALID`, `404 NOT_FOUND` (missing/not owned analysis), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: does not require analysis status `completed`; ownership checked before revoke.

### Contests details

Public ICPC reader (`GET /api/v1/contests/icpc`): no authentication, no CSRF, rate category `profile-read`; controller aborts its `AbortController` on response `close` before completion with caller cancellation isolated from the shared cache load. Reads Codeforces `contest.list?gym=true`, filters `type === "ICPC"`, normalizes `contestId`, `name`, `phase` (nullable), `startTimeSeconds` (nullable), `durationSeconds`, and `url` (`https://codeforces.com/gym/{contestId}`), sorts by `startTimeSeconds` descending (null last, tie `contestId` descending), and caps at 50 items. Cached in process memory for 1 hour with single-flight, max 50 stored items, and 30-second failure backoff; errors return `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`, `503 CODEFORCES_BUSY`, or `504 CODEFORCES_TIMEOUT`.

Authenticated contest endpoints (`GET /api/v1/contests`, `GET /api/v1/contests/:contestId`): `A` authenticate, no CSRF, rate category `analysis-read`; controller creates an `AbortController` and aborts it on response `close` before completion (cancellation isolated from shared cache loads). `handle` query override is optional and is public Codeforces data: any authenticated user may query any valid handle; cache key is trimmed lowercase handle; omitted override falls back to saved profile `codeforcesHandle` (user missing -> `404 NOT_FOUND`; no saved handle -> `422 CODEFORCES_HANDLE_REQUIRED`). A malformed query `handle` fails route Zod as `422 VALIDATION_ERROR`; a saved/validated handle failing Codeforces client validation returns `422 CODEFORCES_INVALID_HANDLE`. Responses return the canonical Codeforces profile `handle` in `data.handle`.

Analysis/cache rules: only rated contests from `user.rating`; newest first by `ratingUpdateTimeSeconds` desc then `contestId` desc. `ContestService` receives the raw `CodeforcesHttpClient` (not `CachedCodeforcesClient`) and uses its own `ContestCache`. Per-handle data (`user.info`, `user.rating`, `user.status`) and `contest.list` metadata are cached independently in process memory for 15 minutes; caches allow max 100 handle entries, max 200,000 cached submissions total (insertion-oldest eviction), max 4 pending loads per cache, single-flight per key, caller abort does not cancel the shared loader; cold handle load has a 180,000 ms deadline (`504 CODEFORCES_TIMEOUT`), pending cap returns `503 CODEFORCES_BUSY`. `AnalysisPipeline` uses `CachedCodeforcesClient` with the same 15-minute, 100 profile/rating entry, 4-pending bounds and a 180-second shared load deadline; submission caching uses an estimated-byte budget of 64 MiB (~250k average submissions; 250,000 historical bound), expired entries are purged on lookup, and an oversized single entry is retained after evicting all others until the next insert. Codeforces clients use separate bounded request gates (analysis and training each 2s interval / queue 8 / wait 20s; problemset 2s / queue 4 / wait 15s; contests 2s / queue 16 / wait 30s; default gate queue 16 / wait 30s), per-request timeout 10s, retries up to 2 (backoff/Retry-After bounded), rejects responses over 10 MiB (`CODEFORCES_RESPONSE_TOO_LARGE`), and paginates submissions in 5,000-row pages until a short page with a 250,000 safety cap (probes one extra row at the cap and returns `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED` only if present); aborted signals without `reason` reject with an `AbortError` fallback. Contests use the independent bounded cache with insertion-oldest eviction, lookup-time purge of expired handle entries, and its own pending-load/deadline bounds. Duplicate submission IDs are checked over the full handle history before contest filtering: exact duplicates dedupe, conflicting rows return `502 CONFLICTING_SUBMISSION_ID`. Malformed metadata (`CODEFORCES_INVALID_RESPONSE`) fails `502`; other metadata failures use last-known-good stale metadata if present, else log and use empty metadata fallback (so `windowSource` may fall back). Submission `author.participantType` is preserved: `CONTESTANT` is official; `PRACTICE`/`VIRTUAL`/`OUT_OF_COMPETITION` are non-official; null/absent falls back to timestamp classification and is approximate. `windowSource` is `contest_metadata` when metadata has `startTimeSeconds` (window `[startTimeSeconds, startTimeSeconds+durationSeconds]` inclusive; official in-contest check uses that window; after-window is `> end`) else `rating_update_cutoff` (window ends at `ratingUpdateTimeSeconds`, `startAt`/`durationSeconds` null; approximate). Problem status: `solved_in_contest` when there is an official accepted submission inside window; otherwise `upsolved` if any accepted submission is non-official or after window; otherwise `unsolved`. `missedOpportunity` is true when status is not `solved_in_contest`; `priority` is `high` when missed and problem rating is known and `<= ratingBefore`, else `medium` (null when solved). `firstAcceptedAt` is lifetime first accepted; `solveDurationSeconds` is only set for in-contest solves; ratios (`acceptanceRate`, `solveRate`) are unrounded quotients in `[0,1]` or `null` when denominator is zero. No database rows are written. Full deterministic contract: [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md).

#### GET /api/v1/contests/icpc

- Auth/CSRF/rate: Public; no CSRF; rate category `profile-read`. Handler: `ContestsController.listIcpc`.
- Success: `200 OK` with `{"data":{"contests":[{"contestId","name","phase","startTimeSeconds","durationSeconds","url"}]}}`; only Codeforces Gym contests with `type === "ICPC"`, newest/future start first (null `startTimeSeconds` last, tie `contestId` desc), capped at 50, cached 1 hour with single-flight and 30-second failure backoff.
- Errors: `502 CODEFORCES_UNAVAILABLE`/`CODEFORCES_HTTP_ERROR`/`CODEFORCES_INVALID_RESPONSE`/`CODEFORCES_RESPONSE_TOO_LARGE`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

#### GET /api/v1/contests

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `ContestsController.list`; query validated by `listContestsQuerySchema`.
- Query: strict object (unknown keys fail): optional `handle` (trimmed 3–24 chars `[A-Za-z0-9_-]+`), optional `limit` coerced integer 1–50 (default 20), optional `cursor` string 1–256 chars (opaque base64url filter-bound JSON `{ratingUpdateTimeSeconds: nonnegative safe int, contestId: positive safe int, f}`; invalid/malformed cursor or handle filter mismatch returns `422 VALIDATION_ERROR`).
- Success: `200 OK` with `{"data":{"handle":"<canonical>","contests":[{"contestId","contestName","date","ratingBefore","ratingAfter","ratingChange","rank","windowSource","attemptedProblems","solvedProblems","upsolvedProblems","stillUnsolvedProblems","missedOpportunityCount","highPriorityMissedCount","mediumPriorityMissedCount","submissionCount","failedSubmissionCount"}],"nextCursor":string|null}}`; paginated newest first with summary metrics and `windowSource`; `nextCursor` is encoded from last page item when more contests exist.
- Errors: `401 AUTH_REQUIRED`, `404 NOT_FOUND` (session user row missing), `422 VALIDATION_ERROR` (query/cursor/handle), `422 CODEFORCES_HANDLE_REQUIRED`, `422 CODEFORCES_INVALID_HANDLE`, `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `404 CODEFORCES_PROFILE_NOT_FOUND`, `502 CODEFORCES_UNAVAILABLE`, `502 CODEFORCES_HTTP_ERROR`, `502 CODEFORCES_INVALID_RESPONSE`, `502 CODEFORCES_RESPONSE_TOO_LARGE`, `502 CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.
- Notes: handle/public data cached; metadata stale/empty fallback affects `windowSource` but not failure except `CODEFORCES_INVALID_RESPONSE`.

#### GET /api/v1/contests/:contestId

- Auth/CSRF/rate: `A`; no CSRF; rate category `analysis-read`. Handler: `ContestsController.get`; params validated by `contestParamsSchema`, then query by `contestDetailQuerySchema`.
- Path: `contestId` coerced positive safe integer (`422 VALIDATION_ERROR` otherwise). Query: strict object optional `handle` same rules as list; unknown keys fail.
- Success: `200 OK` with `{"data":{"handle":"<canonical>","contest":{"contestId","contestName","date","ratingBefore","ratingAfter","ratingChange","rank","startAt","durationSeconds","windowSource","summary":{"attemptedProblems","solvedProblems","missedOpportunityCount","highPriorityMissedCount","mediumPriorityMissedCount","upsolvedProblems","stillUnsolvedProblems","submissionCount","failedSubmissionCount","acceptanceRate","solveRate","averageSolveDurationSeconds","medianSolveDurationSeconds"},"problems":[{"problemIdentity","problemIndex","rating","tags","status","attemptedInContest","solvedInContest","missedOpportunity","priority","wrongAttempts","verdictCounts":{"accepted","failed","unjudged"},"firstAttemptAt","lastAttemptAt","firstAcceptedAt","solveDurationSeconds"}],"missedOpportunities":[{"problemIdentity","problemIndex","rating","tags","priority","wrongAttempts","firstAttemptAt","lastAttemptAt","upsolved","firstAcceptedAt"}]}}}`. `problems` sorted by `problemIndex`, includes only problems attempted in-contest; `missedOpportunities` contains only missed problems sorted priority `high` before `medium`, then `problemIndex`. `rank`, `startAt`, `durationSeconds`, `firstAcceptedAt`, `solveDurationSeconds`, ratios, `average/medianSolveDurationSeconds` may be null; `rating`/priority rules as above.
- Errors: same as list, plus `404 CONTEST_NOT_FOUND` when `contestId` is not in the handle's rated contest history.
- Notes: no DB writes; detail loads handle data + metadata with same cache/timeout rules.

### Admin details

All admin routes: `A` + `admin` (via `authenticate` then `requireAdmin` from `createRequireRole`), no ownership scoping (admin `/api/v1/admin/analyses*` is a read-only admin view; admins retain self-service `/api/v1/analyses*`), responses use the standard `{data}` envelope except raw report exports/204. `AdminController` validates with the strict Zod schemas in `src/modules/rbac/rbac.validation.ts`; unknown query/body keys fail `422 VALIDATION_ERROR`. `AdminUserSummary` fields: `id`, `username`, `email`, `role`, `isVerified`, `codeforcesHandle|null`, `displayName|null`, `bio|null`, `links`, `avatarUrl|null`, `deactivatedAt|null`, `createdAt`. `links` is the normalized `website/github/linkedin/twitter/codeforces` object. All RBAC cursors are canonical filter-bound base64url JSON (`{createdAt,id,f}` for ID cursors; `{createdAt,studentId,f}` for student links): malformed, whitespace-padded, reordered-key encodings, or filter-set mismatches return `422 VALIDATION_ERROR`.

State-changing admin mutations write one `admin_audit_events` row in the same transaction with request `ip` and `user-agent` (nullable, truncated to 512 chars) and metadata containing actor and target identity snapshots `{id,username,email}` plus action fields; idempotent no-op mutations do not create an audit event. Bootstrap events have actor snapshot `null`, target = promoted user snapshot, and `{email}` metadata; both coach-link events target the student; upgrading a self-deactivated account via admin deactivate audits `user_deactivated` with `{previousDeactivatedByAdmin:false}` plus snapshots. All admin mutations require recent step-up re-auth (current password/`currentPassword` in the JSON body for local accounts, or a Google login within 15 minutes for Google-only accounts; otherwise `403 REAUTH_REQUIRED`/`INVALID_CURRENT_PASSWORD`); admin reads are not audited (see [SECURITY.md](SECURITY.md)). Last-admin locking uses transaction advisory lock `pg_advisory_xact_lock(740001)` on admin `changeRole`/`deactivate`, bootstrap, and self `POST /users/me/deactivate`/`DELETE /users/me`; unrelated admin mutations (`reactivate`, `revokeSessions`, link assign/unassign) use transactions/row locks without the advisory lock; assign and unassign lock both user rows in `ORDER BY id ... FOR UPDATE` order.

#### GET /api/v1/admin/users

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.listUsers`.
- Query (strict): optional `query` trimmed 1–100 chars (case-insensitive prefix over `username`, `email`, `codeforcesHandle`, `displayName`); optional `role` enum `user|admin|coach`; optional `status` enum `active|deactivated`; optional `limit` coerced integer 1–50 (default 20); optional `cursor` string 1–300 (opaque base64url `{createdAt,id}`).
- Success: `200 OK` with `{"data":{"users":AdminUserSummary[],"nextCursor":string|null}}`; ordered by millisecond-truncated `created_at` desc, `id` desc. `status=active` means `deactivated_at IS NULL`; `deactivated` means non-null.
- Errors: `401 AUTH_REQUIRED` (including missing user row), `403 FORBIDDEN`, `422 VALIDATION_ERROR` (including invalid user cursor), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/admin/users/:userId

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.getUser`.
- Path: `userId` UUID.
- Success: `200 OK` with `{"data":{"user":AdminUserDetail}}`; `AdminUserDetail` is `AdminUserSummary` plus `coachLinks: {students: AdminUserSummary[], coaches: AdminUserSummary[]}` where `students` are linked student rows (`coach_id=userId`) and `coaches` are linked coach rows (`student_id=userId`), each sorted by `username ASC, id ASC`; links are returned regardless of current eligibility.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (user missing), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### PATCH /api/v1/admin/users/:userId/role

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.changeRole`.
- Path: `userId` UUID. Body (strict): `{role: "user"|"admin"|"coach"}`; extra keys fail.
- Success: `200 OK` with `{"data":{"user":AdminUserSummary}}` (updated role). Exact precedence: missing target `404 NOT_FOUND`; same role is a no-op returning existing user `200` with no audit **before** eligibility/last-admin (even if target unverified/deactivated); for an active admin (`deactivated_at IS NULL`) demoted to `user`/`coach`, the last-active-admin guard runs **before** eligibility, so the sole unverified active admin demoted to `coach` returns `409 LAST_ADMIN_REQUIRED` (not `422`); setting `admin`/`coach` on a real change requires target `is_verified=true` and `deactivated_at IS NULL`, else `422 ROLE_NOT_ELIGIBLE`; demotion to `user` is allowed. Demoting an active `admin` when it is the only active admin returns `409 LAST_ADMIN_REQUIRED`.
- On a real change, audits `role_changed` with metadata `{fromRole, toRole}` plus actor/target `{id,username,email}` snapshots in a transaction protected by advisory lock `pg_advisory_xact_lock(740001)`.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND` (target missing), `409 LAST_ADMIN_REQUIRED`, `422 VALIDATION_ERROR`, `422 ROLE_NOT_ELIGIBLE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR` (including lock/DB failures).

#### POST /api/v1/admin/users/:userId/deactivate

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.deactivateUser`.
- Path: `userId` UUID. Body: none validated.
- Success: `200 OK` with `{"data":{"user":AdminUserSummary}}`. Missing target `404`; already admin-deactivated (`deactivated_by_admin=true`) target is an idempotent `200` no-op **before** last-admin/session deletion/audit (no session deletion and no audit). An active target sets `deactivated_at = now()` and `deactivated_by_admin = true`; a self-deactivated target (`deactivated_by_admin=false`) sets `deactivated_by_admin = true` and audits `user_deactivated` with `{previousDeactivatedByAdmin:false}`. Both changes delete all serialized session rows for the user (`sess->>'userId'`), preserve fields (role, profile, links), audit `user_deactivated` with actor/target `{id,username,email}` snapshots, and use transaction advisory lock `pg_advisory_xact_lock(740001)`; deactivating the only active admin returns `409 LAST_ADMIN_REQUIRED`.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `409 LAST_ADMIN_REQUIRED`, `422 VALIDATION_ERROR` (non-UUID param), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### POST /api/v1/admin/users/:userId/reactivate

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.reactivateUser`.
- Path: `userId` UUID. Body: none validated.
- Success: `200 OK` with `{"data":{"user":AdminUserSummary}}`. Missing target `404`; already-active target is an idempotent `200` no-op with no audit. Otherwise clears `deactivated_at` and `deactivated_by_admin` (+ `updated_at`; preserves role/profile/fields; sessions are not restored); audits `user_reactivated` with actor/target `{id,username,email}` snapshots. Does not take the advisory lock.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND`, `422 VALIDATION_ERROR` (non-UUID param), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### DELETE /api/v1/admin/users/:userId/sessions

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.revokeSessions`.
- Path: `userId` UUID. Body: none validated.
- Success: `200 OK` with `{"data":{"userId":"<uuid>","revokedSessions":<number>}}`; missing user `404`; deletes all serialized session rows for the user and audits `user_sessions_revoked` metadata `{revokedSessions}` plus actor/target `{id,username,email}` snapshots. Returns `revokedSessions: 0` and still audits when user has no sessions. Does not take the advisory lock.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND` (user missing), `422 VALIDATION_ERROR` (non-UUID param), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/admin/coaches/:coachId/students

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.listCoachStudents`.
- Path: `coachId` UUID (must exist as a user, any role/status, otherwise `404 NOT_FOUND`). Query (strict): optional `limit` 1–50 (default 20), optional `cursor` 1–300 (canonical base64url `{username,studentId}`; student cursors require canonical lowercase username pattern and UUID; whitespace/reordered keys rejected).
- Success: `200 OK` with `{"data":{"coachId":"<uuid>","students":[{"student":AdminUserSummary,"eligible":boolean,"createdAt":"<ISO>","createdBy":"<uuid>|null"}],"nextCursor":string|null}}`; ordered by `student.username ASC, student.id ASC`. Links persist through role/status changes and are returned even when not currently eligible; `eligible` is true only when coach and student are currently an eligible pair (coach `role='coach'`, verified, active; student `role='user'`, verified, active). Cursor is `{username: last.student.username, studentId: last.student.id}` when more rows exist.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (coach user missing), `422 VALIDATION_ERROR` (invalid params/query/cursor), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### PUT /api/v1/admin/coaches/:coachId/students/:studentId

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.assignCoachStudent`.
- Path: `coachId` UUID, `studentId` UUID. Body: none validated.
- Success: `200 OK` with `{"data":{"link":{"coachId","studentId","createdBy","createdAt"}}}`; `createdBy` is the acting admin. Exact precedence: either user missing -> `404 NOT_FOUND`; distinct-user check and eligibility (coach `role='coach'`, verified, `deactivated_at IS NULL`; student `role='user'`, verified, `deactivated_at IS NULL`; `coachId != studentId`) -> `422 COACH_LINK_NOT_ELIGIBLE`; an existing link for an eligible pair returns the existing link with idempotent `200` and no audit (an existing link whose pair is now ineligible returns `422`, because eligibility runs before the existing-link check); a new link inserts `created_by` and audits `coach_link_assigned` with metadata `{coachId, studentId}` plus actor/target snapshots (target is the student). Links persist across later role/status changes, but coach access is gated by current eligibility.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND` (coach or student user missing), `422 VALIDATION_ERROR` (invalid UUIDs), `422 COACH_LINK_NOT_ELIGIBLE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### DELETE /api/v1/admin/coaches/:coachId/students/:studentId

- Auth/CSRF/rate: `A + admin`; CSRF required; rate category `profile-write`. Handler: `AdminController.unassignCoachStudent`.
- Path: `coachId` UUID, `studentId` UUID. Body: none validated.
- Success: `204 No Content`; no JSON body. Exact precedence: if either user ID is missing, returns `404 NOT_FOUND`; if both users exist and the link is absent, returns idempotent `204` with no audit event; removing an existing link audits `coach_link_unassigned` with metadata `{coachId, studentId}` plus actor/target snapshots (target student). Delete performs no eligibility check and does not take the advisory lock.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `403 CSRF_INVALID`, `404 NOT_FOUND` (coach or student user missing), `422 VALIDATION_ERROR` (invalid UUIDs), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/admin/analyses

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read` (admin analyses reads use `profile-read`, not `analysis-read`). Handler: `AdminController.listAnalyses`.
- Query (strict): optional `userId` UUID; optional `status` enum `pending|processing|completed|failed|cancelled`; optional `limit` 1–50 (default 20); optional `cursor` 1–300 (base64url `{createdAt,id}`).
- Success: `200 OK` with `{"data":{"analyses":[AdminAnalysisSummary],"nextCursor":string|null}}` across all users, ordered newest `created_at` (ms) desc, `id` desc. Each summary: `{id,userId,owner:{id,username,email},codeforcesUsername,status,startedAt|null,completedAt|null,createdAt}` (no `fullContent`/`errorCode`).
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` (invalid query/cursor), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/admin/analyses/:analysisId/status

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.getAnalysisStatus`.
- Path: `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysis":{"id","userId","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt"}}}`; lightweight polling view including `userId` and `errorCode`.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/admin/analyses/:analysisId/visualizations

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.getAnalysisVisualizations`.
- Path: `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysisId":"<uuid>","ratingProgression":[...],"topicSolveRates":[{"tag","attemptedProblems","solvedProblems","solveRate"}],"difficultySolveRates":[{"label","attemptedProblems","solvedProblems","solveRate"}]}}`; same derived chart data as own visualizations, requires a `completed` analysis with a valid stored report.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

#### GET /api/v1/admin/analyses/:analysisId/export

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.exportAnalysis`.
- Path: `analysisId` UUID. Query (strict): optional `format` enum `markdown` (default), `csv`, or `pdf`; extra keys fail.
- Success: `200 OK` raw report attachment with `Content-Type: text/markdown; charset=utf-8`, `text/csv; charset=utf-8`, or `application/pdf` and `Content-Disposition: attachment; filename="analysis-<analysisId>.md|csv|pdf"`; CORS exposes `Content-Disposition`. Markdown includes profile/activity, topics/difficulty tables, languages, topic strength, recommended problems, strengths/growth/interpretations, plus `Selection: ...` when scoped; CSV rows include `metadata.selection` (when scoped), `language`, `topicStrength`, and `recommendedProblem` rows; PDF is a paginated WinAnsi text-rendered attachment of the same Markdown report with `X-Export-Warning` when non-WinAnsi characters are replaced. Requires a `completed` analysis with valid stored report.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

#### GET /api/v1/admin/analyses/:analysisId

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.getAnalysis`.
- Path: `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysis":{"id","userId","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt","fullContent"}}}`; `fullContent` is `null` unless status is `completed`, then it is the complete validated report. Admin reads are not ownership-scoped.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

#### GET /api/v1/admin/audit-events

- Auth/CSRF/rate: `A + admin`; no CSRF; rate category `profile-read`. Handler: `AdminController.listAuditEvents`.
- Query (strict): optional `actorUserId` UUID; optional `targetUserId` UUID; optional `action` enum `admin_bootstrapped|role_changed|user_deactivated|user_reactivated|user_sessions_revoked|coach_link_assigned|coach_link_unassigned`; optional `limit` 1–50 (default 20); optional `cursor` 1–300 (canonical base64url `{createdAt,id}`; whitespace/reordered keys rejected `422`).
- Success: `200 OK` with `{"data":{"events":[{"id","actorUserId":"<uuid>|null","targetUserId":"<uuid>|null","action","metadata":{},"ip":"<string>|null","userAgent":"<string>|null","createdAt":"<ISO>"}],"nextCursor":string|null}}`; newest first by raw `(created_at, id)` ordering matching index `(created_at DESC, id DESC)`. Metadata includes actor/target identity snapshots `{id,username,email}` plus action fields: `admin_bootstrapped` has actor snapshot `null`, target = promoted user snapshot, and `{email}`; `role_changed` `{fromRole,toRole}`; `user_deactivated`/`user_reactivated` carry actor/target snapshots and `user_deactivated` adds `{previousDeactivatedByAdmin:false}` when upgrading a self-deactivated account; `user_sessions_revoked` `{revokedSessions}`; `coach_link_assigned`/`coach_link_unassigned` `{coachId,studentId}` (both events target the student). Request `userAgent` is truncated to 512 chars. Actor/target FK columns become `null` if the referenced user is later deleted (`ON DELETE SET NULL`); metadata snapshots preserve identity and events survive deletion. Rows are append-only and retained indefinitely (revisit threshold 1M rows/volume; cleanup unchanged). Admin reads, including this endpoint, are not audited.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `422 VALIDATION_ERROR` (invalid query/cursor), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

### Coach details

All coach routes: `A` + `coach` (`authenticate` then `requireCoach` from `createRequireRole`), read-only GET, no CSRF, standard `{data}` envelope (except raw export). Coach identity is the session user. Coach-side ineligibility (demoted, deactivated, or unverified) is rejected by the guard with `403 FORBIDDEN`; a missing coach user row is `401 AUTH_REQUIRED`. Once an eligible coach passes the guard, a student is accessible only if linked in `coach_students` and currently eligible: the student must be active/verified/`role='user'`. Unassigned students, student-side-ineligible students, and analyses not owned by that student are hidden behind `404 NOT_FOUND`. Admin link listing shows all stored links with an `eligible` flag; coach student lists exclude ineligible students. Student profiles are `CoachStudentProfile` fields from `coach.repository`: `id`, `username`, `role`, `codeforcesHandle|null`, `isVerified`, `createdAt`, `displayName|null`, `bio|null`, `links`, `avatarUrl|null`; **no `email` and no `deactivatedAt`**. Student list cursor is canonical base64url `{createdAt,studentId}` over immutable `student.created_at DESC, student.id DESC` (filter-bound to coach) (whitespace/reordered keys rejected). Student analysis routes delegate to `AnalysisHistoryService` scoped to `studentId`; analysis cursors are the ordinary analysis history cursors. Contest access reuses `/api/v1/contests?handle=` (optional handle override is available to any authenticated user, including coaches).

#### GET /api/v1/coach/students

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `profile-read`. Handler: `CoachController.listStudents`.
- Query (strict): optional `limit` 1–50 (default 20), optional `cursor` 1–300 (base64url `{username,studentId}`).
- Success: `200 OK` with `{"data":{"students":[CoachStudentProfile],"nextCursor":string|null}}`; only active, verified, assigned eligible students, ordered by `username ASC, id ASC`; excludes inactive/unverified/role-changed students while preserving stored links.
- Errors: `401 AUTH_REQUIRED` (including missing user row), `403 FORBIDDEN`, `422 VALIDATION_ERROR` (invalid cursor/query), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/coach/students/:studentId

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `profile-read`. Handler: `CoachController.getStudent`.
- Path: `studentId` UUID.
- Success: `200 OK` with `{"data":{"student":CoachStudentProfile}}` (basic profile, no email).
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (unassigned, student-side ineligible, or missing student — hidden to eligible coach), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/coach/students/:studentId/analyses

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `analysis-read`. Handler: `CoachController.listAnalyses`.
- Path: `studentId` UUID. Query (strict): optional `limit` coerced integer 1–50 (default 20), optional `cursor` string 1–256 (analysis history cursor). Unknown keys fail.
- Success: `200 OK` with `{"data":{"analyses":[{"id","codeforcesUsername","status","startedAt","completedAt","createdAt"}],"nextCursor":string|null}}` for the eligible assigned student, newest first; no `fullContent`. Eligibility check occurs before listing.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (unassigned/student-side-ineligible student; hidden to eligible coach), `422 VALIDATION_ERROR` (params/query/cursor), `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/coach/students/:studentId/analyses/:analysisId

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `analysis-read`. Handler: `CoachController.getAnalysis`.
- Path: `studentId` UUID, `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt","fullContent"}}}`; `fullContent` is null unless completed, then the complete validated report. No `userId` field in this view.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (student unassigned/student-side-ineligible or analysis missing/not owned by student; hidden to eligible coach), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

#### GET /api/v1/coach/students/:studentId/analyses/:analysisId/status

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `analysis-read`. Handler: `CoachController.getAnalysisStatus`.
- Path: `studentId` UUID, `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt"}}}`; no `fullContent`.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (hidden unassigned/student-side-ineligible student or absent/student-unowned analysis), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`.

#### GET /api/v1/coach/students/:studentId/analyses/:analysisId/visualizations

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `analysis-read`. Handler: `CoachController.getAnalysisVisualizations`.
- Path: `studentId` UUID, `analysisId` UUID.
- Success: `200 OK` with `{"data":{"analysisId":"<uuid>","ratingProgression":[...],"topicSolveRates":[{"tag","attemptedProblems","solvedProblems","solveRate"}],"difficultySolveRates":[{"label","attemptedProblems","solvedProblems","solveRate"}]}}`; requires completed analysis with valid stored report.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (hidden student/analysis), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

#### GET /api/v1/coach/students/:studentId/analyses/:analysisId/export

- Auth/CSRF/rate: `A + coach`; no CSRF; rate category `analysis-read`. Handler: `CoachController.exportAnalysis`.
- Path: `studentId` UUID, `analysisId` UUID. Query (strict): optional `format` enum `markdown` (default), `csv`, or `pdf`; extra keys fail.
- Success: `200 OK` raw report attachment with `Content-Type: text/markdown; charset=utf-8`, `text/csv; charset=utf-8`, or `application/pdf` and `Content-Disposition: attachment; filename="analysis-<analysisId>.md|csv|pdf"`; CORS exposes `Content-Disposition`. Markdown includes profile/activity, topics/difficulty tables, languages, topic strength, recommended problems, strengths/growth/interpretations, plus `Selection: ...` when scoped; CSV rows include `metadata.selection` (when scoped), `language`, `topicStrength`, and `recommendedProblem` rows; PDF is a paginated WinAnsi text-rendered attachment of the same Markdown report with `X-Export-Warning` when non-WinAnsi characters are replaced; requires completed analysis with valid stored report.
- Errors: `401 AUTH_REQUIRED`, `403 FORBIDDEN`, `404 NOT_FOUND` (hidden student/analysis), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`/`DATABASE_ERROR`/stored-report-invalid code.

### Shared details

#### GET /api/v1/shared/:token

- Auth/CSRF/rate: public (no cookie/CSRF required); rate category `analysis-read` with anonymous IP fallback for identity limiter. Handler: `AnalysisShareController.getPublic`; params validated by `shareTokenParamsSchema`. Share tokens expire after 90 days and require an active (non-deactivated) owner.
- Path: `token` 1–128 chars matching `[A-Za-z0-9_-]+` (`422 VALIDATION_ERROR` otherwise). Query/body: none.
- Success: `200 OK` with `{"data":{"analysis":{"id","codeforcesUsername","status","errorCode","startedAt","completedAt","createdAt","fullContent"}}}` using the same owned-analysis view shape; `fullContent` is the validated complete report.
- Errors: `404 NOT_FOUND` (unknown/revoked token or analysis no longer completed), `422 VALIDATION_ERROR`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR` / stored-report-invalid.
- Notes: read-only public report; lookup joins only shares whose analysis status is `completed`, `expires_at > now()`, and owner `users.deactivated_at IS NULL`; expired/deactivated-owner shares return `404 NOT_FOUND`; revoke via `DELETE /analyses/:analysisId/share` makes token return 404.

### Operations details

All three are registered on the app before `express.json`, session, CSRF, and module routers; they still pass through `requestId`, metrics, helmet, CORS, and global rate limit (120/min/IP), and return plain JSON/text rather than the `{data}`/`{error}` envelope.

#### GET /healthz

- Auth/CSRF/rate: public in development/test; in production requires `Authorization: Bearer <METRICS_TOKEN>` when configured (`401 AUTH_REQUIRED` on missing/wrong token) or returns hidden `404 NOT_FOUND` when unset; no CSRF; global limiter only. Handler: inline in `src/app.ts`.
- Query/body: none.
- Success: `200 OK` with `{"status":"ok"}` (JSON, not `{data}`).
- Errors: `429 RATE_LIMITED` (global limiter); otherwise no service checks.
- Notes: liveness probe; no DB access.

#### GET /readyz

- Auth/CSRF/rate: public; no CSRF; global limiter only. Handler: inline in `src/app.ts`. In production, response detail (`checks`) is included only when `Authorization: Bearer <METRICS_TOKEN>` matches the configured metrics token; otherwise (including when no token is configured or wrong token) the response is minimal `{status}` (still `200`/`503`).
- Query/body: none.
- Success: `200 OK` with `{"status":"ready"}` (plus `checks` when detail is allowed) after `readinessCheck` resolves (runtime wiring runs `SELECT 1` against PostgreSQL).
- Errors: `503 Service Unavailable` with `{"status":"not_ready"}` (plus `checks` when detail is allowed) when the readiness check throws; `429 RATE_LIMITED` from global limiter.
- Notes: readiness probe; if `readinessCheck` dependency is omitted, optional-call succeeds and returns ready.

#### GET /metrics

- Auth/CSRF/rate: public in development/test; in production requires `Authorization: Bearer <METRICS_TOKEN>` when configured (`401 AUTH_REQUIRED` on missing/wrong token) or returns hidden `404 NOT_FOUND` when unset; no CSRF; global limiter only. Handler: inline in `src/app.ts`.
- Query/body: none.
- Success: `200 OK` with `Content-Type: text/plain; version=0.0.4; charset=utf-8` and Prometheus exposition body containing `cfai_http_requests_total{method,status}` counters (in-memory; method whitelisted to `GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD` else `OTHER`, label values escape backslash/quote/newline) and `cfai_process_uptime_seconds` gauge.
- Errors: `401 AUTH_REQUIRED`/`404 NOT_FOUND` (production metrics protection), `429 RATE_LIMITED` from global limiter.
- Notes: metrics middleware runs before the global limiter and records finished requests; the current `/metrics` request is included on finish, not in its own response.

#### Background jobs and cleanup

- Mail outbox: atomic claim updates `claimed_at = now()` for up to 20 rows (`status='pending'`, `next_attempt_at <= now`, `claimed_at IS NULL` or older than 10 minutes) with `ORDER BY next_attempt_at, created_at FOR UPDATE SKIP LOCKED`; delivery passes optional `headers` jsonb to nodemailer; success clears `claimed_at` and redacts `body=''`/`headers=NULL`; retry clears `claimed_at`; terminal failure (after 5 attempts) also redacts `body=''`/`headers=NULL`. In-process overlap guard remains.
- Cleanup (`runCleanup` / `cleanupIfDue`): deletes expired `email_verifications` and `session` rows, terminal analyses older than 30 days using `COALESCE(completed_at, created_at)`, `gemini_daily_usage` older than 30 days, terminal `mail_outbox` (`sent`/`failed`, `COALESCE(sent_at, created_at)` older than 30 days) in batches of 1,000 (max 10 batches), and `auth_events` older than 90 days and `admin_audit_events` older than 365 days in batches of 1,000 (max 10 batches). `coach_students` is not deleted. `cleanupIfDue` runs at most once per 24h per process/module and resets schedule on failure; server runs `runCleanup` at startup and checks hourly, Vercel schedules it through `waitUntil`.
- Analysis lease recovery: `recoverStaleAnalyses` claims stale rows with `FOR UPDATE SKIP LOCKED`, takes a runtime `lease_owner`/`lease_expires_at`, and resumes with concurrency 4; Vercel triggers it through `waitUntil` (once per runtime attempt, retrying on failure).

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
- Notes: validates key before saving by calling provider's free `GET /models` endpoint (Gemini REST models list with `key=`; OpenAI-compatible `/models` with `Authorization: Bearer`), propagates W3C trace headers, cancels unread response bodies, 10s timeout, redirects manual: 2xx valid; 400/401/403/404 or 3xx -> `422 AI_KEY_INVALID`; network/timeout/5xx -> `502 AI_PROVIDER_UNAVAILABLE`. Invalid keys preserve previously saved key; success encrypts key (`BYOK_ENCRYPTION_KEY`) and upserts per user+provider; does not change saved preference. Production SSRF validation requires HTTPS and checks all resolved addresses against private ranges including expanded IPv6 checks (IPv4-mapped/compatible, NAT64, 6to4-embedded IPv4, site-local, link-local, ULA, multicast, documentation; invalid addresses treated as private); residual DNS-rebinding window remains because lookup and fetch resolve separately. Runtime Gemini `404` maps to non-retryable `AI_CONFIGURATION_ERROR`; OpenAI-compatible error/redirect branches cancel unread bodies.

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
