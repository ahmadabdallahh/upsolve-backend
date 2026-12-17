# Routes

Base path: `/api/v1`. All routes require `Accept` and use the `{"data": ...}` / `{"error": {...}}` envelopes described in [API_ENDPOINTS.md](API_ENDPOINTS.md). `A` = session cookie required, `V` = verified email required, `CSRF` = `X-CSRF-Token` required on write routes.

The CSRF token endpoint is mounted directly on the app before the CSRF-protected `/api/v1` router (see `src/app.ts`).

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

Sources: `src/app.ts`, `src/modules/auth/auth.routes.ts`, `src/modules/users/users.routes.ts`, `src/modules/analysis/analysis.routes.ts`, `src/modules/contests/contests.routes.ts`.

## AI settings — `/api/v1/ai`

| Method | Path | Auth | CSRF | Rate category | Handler |
|--------|------|------|------|---------------|---------|
| GET | `/ai/settings` | A | – | `profile-read` | `AiSettingsController.getSettings` |
| PUT | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.saveKey` |
| DELETE | `/ai/keys/:provider` | A | yes | `profile-write` | `AiSettingsController.deleteKey` |
| PUT | `/ai/preference` | A | yes | `profile-write` | `AiSettingsController.setPreference` |

`POST /analyses` and `POST /analyses/:analysisId/retry` accept optional `aiProvider` + `aiModel` for one-run AI selection; omitted values resolve from saved preference then server Gemini.
