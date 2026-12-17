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

Roles are one global enum: `user` (default), `admin`, `coach`. `admin` and `coach` route families use immediate DB-backed role checks (`require-role` after `authenticate`); role/profile/login responses and exports include `role`. Optional `INITIAL_ADMIN_EMAIL` bootstraps the first active verified admin only while no active admin exists. Last active admin is protected (`409 LAST_ADMIN_REQUIRED`).

New/changed routes (full details: [`docs/ROUTES.md`](docs/ROUTES.md), [`docs/API_ENDPOINTS.md`](docs/API_ENDPOINTS.md)):

- `GET /api/v1/users/me` — now returns `{data:{user,coachIds}}`; `GET /api/v1/users/me/coaches` — active assigned coach basic profiles (no email).
- Admin (`/api/v1/admin`, requires `admin`):
  - `GET /admin/users`, `GET /admin/users/:userId`
  - `PATCH /admin/users/:userId/role` (`{role}`; `422 ROLE_NOT_ELIGIBLE`, `409 LAST_ADMIN_REQUIRED`)
  - `POST /admin/users/:userId/deactivate`, `POST /admin/users/:userId/reactivate`, `DELETE /admin/users/:userId/sessions`
  - `GET /admin/coaches/:coachId/students`, `PUT /admin/coaches/:coachId/students/:studentId`, `DELETE /admin/coaches/:coachId/students/:studentId` (`422 COACH_LINK_NOT_ELIGIBLE`)
  - `GET /admin/analyses`, `GET /admin/analyses/:analysisId`, `GET /admin/analyses/:analysisId/status`, `GET /admin/analyses/:analysisId/visualizations`, `GET /admin/analyses/:analysisId/export`
  - `GET /admin/audit-events`
- Coach (`/api/v1/coach`, requires `coach`):
  - `GET /coach/students`, `GET /coach/students/:studentId`
  - `GET /coach/students/:studentId/analyses`, `GET /coach/students/:studentId/analyses/:analysisId`, `.../status`, `.../visualizations`, `.../export`
- Existing self `DELETE /users/me` and `POST /users/me/deactivate` now return `409 LAST_ADMIN_REQUIRED` for the sole active admin; export JSON profile includes `role` and CSV has a `role` column.
