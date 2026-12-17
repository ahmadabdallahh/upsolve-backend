# Contest Analysis Routes

Base path: `/api/v1`

Access: all routes require an authenticated user session. No `admin`, `coach`, or other RBAC roles are enforced. Any authenticated user may supply a public Codeforces `handle` override.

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
