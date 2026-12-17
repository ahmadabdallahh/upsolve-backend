# Contest Analysis Routes

Base path: `/api/v1`

Access: all contest routes require an authenticated user session (any role: `user`, `admin`, or `coach`). The RBAC role model exists globally but does not restrict contests; coaches and admins reuse these routes with optional `?handle=`. Any authenticated user may supply a public Codeforces `handle` override.

## Routes

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/api/v1/contests` | Authenticated user | Not required | `analysis-read` | `ContestsController.list` |
| GET | `/api/v1/contests/:contestId` | Authenticated user | Not required | `analysis-read` | `ContestsController.get` |

## `GET /api/v1/contests`

Returns rated contests newest first with deterministic summaries and cursor pagination.

Query parameters:

- `handle?` — optional Codeforces handle override. Falls back to saved profile handle.
- `limit?` — integer 1–50, default 20.
- `cursor?` — opaque base64url cursor from previous response.

Success: `200` with `{ data: { handle, contests, nextCursor } }`.

## `GET /api/v1/contests/:contestId`

Returns full deterministic analysis for one rated contest.

Path parameter:

- `contestId` — positive safe integer.

Query parameter:

- `handle?` — optional Codeforces handle override. Falls back to saved profile handle.

Success: `200` with `{ data: { handle, contest } }`, including `windowSource`, summary metrics, `problems[]`, and `missedOpportunities[]`.

## Access and errors

- Authentication required: `401 AUTH_REQUIRED`
- Missing handle: `422 CODEFORCES_HANDLE_REQUIRED`
- Invalid query/cursor: `422 VALIDATION_ERROR`
- Unknown handle: `404 CODEFORCES_PROFILE_NOT_FOUND`
- Unknown rated contest: `404 CONTEST_NOT_FOUND`
- Conflict duplicate IDs: `502 CONFLICTING_SUBMISSION_ID`
- Cache pending cap: `503 CODEFORCES_BUSY`
- Cold-load timeout: `504 CODEFORCES_TIMEOUT`
- Rate limit: `429 RATE_LIMITED`
- Unexpected failure: `500 INTERNAL_ERROR`

Full project route list: [`docs/ROUTES.md`](docs/ROUTES.md). Full feature summary: [`NEW_FEATURES.md`](NEW_FEATURES.md).


## RBAC roles and route summary

- Roles are one global `text` + CHECK value: `user` (default), `admin`, `coach`. `admin` and `coach` route families use immediate DB-backed role checks (`createRequireRole` / `requireRole` after `authenticate`); missing user row is `401 AUTH_REQUIRED`, wrong role/unverified/deactivated `403 FORBIDDEN`. Roles/role-bearing responses and exports include `role`; `/users/me/coaches` and coach student profiles omit `email`/`deactivatedAt`. Optional `INITIAL_ADMIN_EMAIL` bootstraps the first active verified admin only when no active admin exists (startup non-Vercel plus all `/api/v1` requests including `/api/v1/auth/csrf`, before CSRF-token route; `promoted`/`admin_exists` cached; `no_candidate` 30s cooldown + warning; nothing changes if active admin exists or no matching eligible user exists). Last active admin is protected (`409 LAST_ADMIN_REQUIRED`) under advisory lock `pg_advisory_xact_lock(740001)` across self and admin paths.

New/changed routes (full details: [`docs/ROUTES.md`](docs/ROUTES.md), [`docs/API_ENDPOINTS.md`](docs/API_ENDPOINTS.md)), with base path `/api/v1`:

- `GET /api/v1/users/me` — now returns `{data:{user,coachIds}}`; `GET /api/v1/users/me/coaches` — active verified assigned coach basic profiles (no `email`/`deactivatedAt`).
- Admin (`/api/v1/admin`, requires `admin`; writes require CSRF):
  - `GET /api/v1/admin/users`, `GET /api/v1/admin/users/:userId`
  - `PATCH /api/v1/admin/users/:userId/role` (`{role}`; same-role `200` no-op before eligibility; active admin demotion last-admin `409 LAST_ADMIN_REQUIRED` before eligibility; promotion `422 ROLE_NOT_ELIGIBLE`; missing `404`)
  - `POST /api/v1/admin/users/:userId/deactivate` (idempotent no-op skips session deletion/audit), `POST /api/v1/admin/users/:userId/reactivate` (idempotent no-op no audit), `DELETE /api/v1/admin/users/:userId/sessions`
  - `GET /api/v1/admin/coaches/:coachId/students` (all stored links + `eligible` flag), `PUT /api/v1/admin/coaches/:coachId/students/:studentId`, `DELETE /api/v1/admin/coaches/:coachId/students/:studentId` (missing user `404`; eligibility `422 COACH_LINK_NOT_ELIGIBLE` before idempotence; absent delete `204`; link audits target student)
  - `GET /api/v1/admin/analyses`, `GET /api/v1/admin/analyses/:analysisId`, `GET /api/v1/admin/analyses/:analysisId/status`, `GET /api/v1/admin/analyses/:analysisId/visualizations`, `GET /api/v1/admin/analyses/:analysisId/export` (read-only admin view; admins keep self-service `/api/v1/analyses*`)
  - `GET /api/v1/admin/audit-events` (filters + canonical cursors; metadata includes actor/target `{id,username,email}` snapshots; append-only retained with 1M-row/volume revisit threshold)
- Coach (`/api/v1/coach`, requires `coach`):
  - `GET /api/v1/coach/students`, `GET /api/v1/coach/students/:studentId`
  - `GET /api/v1/coach/students/:studentId/analyses`, `GET /api/v1/coach/students/:studentId/analyses/:analysisId`, `.../status`, `.../visualizations`, `.../export`
  - Eligible coach receives hidden `404 NOT_FOUND` for unassigned/student-side-ineligible students and analysis mismatches; coach-side ineligibility is `403 FORBIDDEN` from the guard (missing coach row `401 AUTH_REQUIRED`); coach list excludes ineligible students.
- Existing self `DELETE /api/v1/users/me` and `POST /api/v1/users/me/deactivate` return `409 LAST_ADMIN_REQUIRED` for the sole active admin and share advisory lock `pg_advisory_xact_lock(740001)` with admin mutations and bootstrap; role included in login/reactivate publicUser, self/admin/coach role-bearing responses, JSON export profile, and CSV `role` column (not in 204/202/no-user-body endpoints or `/users/me/oauth-accounts`).
