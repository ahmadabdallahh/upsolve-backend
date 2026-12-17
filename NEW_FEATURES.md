# New Contest Analysis Features

Summary of contest-analysis capabilities added on PR #2 (`feat/contest-performance-analysis`), plus RBAC roles/access added on `feat/rbac-roles`.

## RBAC roles and access (branch `feat/rbac-roles`)

- Single global role enum `user | admin | coach` (default `user`); fixed capabilities; DB-backed `require-role` guard checks current role/verification/deactivation after `authenticate`.
- Optional `INITIAL_ADMIN_EMAIL`: at startup and on `/auth/*` / `/users/me*` requests, promotes the matching active verified user to `admin` only while no active admin exists, records `admin_bootstrapped` in `admin_audit_events`, serialized by PostgreSQL advisory lock.
- Last active admin protection: `409 LAST_ADMIN_REQUIRED` on self delete/deactivate, admin role demotion, and admin deactivation.
- Role assignment `PATCH /api/v1/admin/users/:userId/role` body `{role}`: setting `admin`/`coach` requires active verified target else `422 ROLE_NOT_ELIGIBLE`; same role is idempotent; demotion to `user` allowed; role changes audited.
- Admin routes (`/api/v1/admin`): user list/detail; role; deactivate (revokes all sessions, preserves fields)/reactivate (clears deactivation, preserves fields)/revoke sessions; coach-student link list/assign/unassign (`422 COACH_LINK_NOT_ELIGIBLE`, links persist across role/status changes but access gated); read-only analyses list/detail/status/visualizations/export; audit-events list. All mutations audited.
- Coach routes (`/api/v1/coach`): active assigned student list/basic profile (exact fields, no `email`) and student analyses list/detail/status/visualizations/export. Unassigned/ineligible students and non-student analyses return hidden `404 NOT_FOUND`; contests reuse existing `/contests?handle`.
- User responses: `role` added to login/publicUser/get-me/update/avatar/account responses and export (JSON profile `role`, CSV `role` column). `GET /api/v1/users/me` now returns `{data:{user,coachIds}}`; new `GET /api/v1/users/me/coaches` returns active assigned coach summaries.
- Migration `009_rbac_roles.sql`: `users.role` check/index, `coach_students`, `admin_audit_events`. Full contracts in `docs/ROUTES.md`, `docs/API_ENDPOINTS.md`, `docs/SECURITY.md`, `docs/DATABASE_SCHEMA.md`, `docs/openapi.json`.

## New routes

Base path: `/api/v1`. Both routes require session authentication, use `GET` (no CSRF token), return `{"data": ...}`, and use rate category `analysis-read`.

### `GET /api/v1/contests`

Returns rated contests newest first with cursor pagination.

Query parameters:

- `handle?: string` — optional Codeforces handle override, trimmed, 3–24 letters/digits/underscore/hyphen. Falls back to the user's saved `codeforcesHandle`. Missing both returns `422 CODEFORCES_HANDLE_REQUIRED`.
- `limit?: integer` — 1–50, default 20.
- `cursor?: string` — opaque base64url cursor from the previous response, max 256 characters. Malformed/non-canonical values return `422 VALIDATION_ERROR`.

Success `200`:

```json
{
  "data": {
    "handle": "tourist",
    "contests": [
      {
        "contestId": 1900,
        "contestName": "Codeforces Round 900 (Div. 1)",
        "date": "2023-09-28T15:35:00.000Z",
        "ratingBefore": 3500,
        "ratingAfter": 3490,
        "ratingChange": -10,
        "rank": 12,
        "windowSource": "contest_metadata",
        "attemptedProblems": 3,
        "solvedProblems": 2,
        "upsolvedProblems": 1,
        "stillUnsolvedProblems": 0,
        "missedOpportunityCount": 1,
        "highPriorityMissedCount": 0,
        "mediumPriorityMissedCount": 1,
        "submissionCount": 6,
        "failedSubmissionCount": 4
      }
    ],
    "nextCursor": "eyJyYXRpbmdVcGRhdGVUaW1lU2Vjb25kcyI6MTY5NTkxNTMwMCwiY29udGVzdElkIjoxOTAwfQ"
  }
}
```

Errors: `401 AUTH_REQUIRED`, `422 VALIDATION_ERROR`, `422 CODEFORCES_HANDLE_REQUIRED`, `422 CODEFORCES_INVALID_HANDLE`, `404 CODEFORCES_PROFILE_NOT_FOUND`, `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED`, `502 CODEFORCES_UNAVAILABLE` / `CODEFORCES_HTTP_ERROR` / `CODEFORCES_INVALID_RESPONSE` / `CODEFORCES_RESPONSE_TOO_LARGE` / `CONFLICTING_SUBMISSION_ID`, `503 CODEFORCES_BUSY`, `504 CODEFORCES_TIMEOUT`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.

### `GET /api/v1/contests/:contestId`

Returns full deterministic analysis for one rated contest.

Path parameter:

- `contestId` — positive safe integer.

Query parameter:

- `handle?: string` — same handle override and saved-profile fallback as list.

Success `200`:

```json
{
  "data": {
    "handle": "tourist",
    "contest": {
      "contestId": 1900,
      "contestName": "Codeforces Round 900 (Div. 1)",
      "date": "2023-09-28T15:35:00.000Z",
      "ratingBefore": 3500,
      "ratingAfter": 3490,
      "ratingChange": -10,
      "rank": 12,
      "startAt": "2023-09-28T13:35:00.000Z",
      "durationSeconds": 7200,
      "windowSource": "contest_metadata",
      "summary": {
        "attemptedProblems": 3,
        "solvedProblems": 2,
        "missedOpportunityCount": 1,
        "highPriorityMissedCount": 0,
        "mediumPriorityMissedCount": 1,
        "upsolvedProblems": 1,
        "stillUnsolvedProblems": 0,
        "submissionCount": 6,
        "failedSubmissionCount": 4,
        "acceptanceRate": 0.3333333333333333,
        "solveRate": 0.6666666666666666,
        "averageSolveDurationSeconds": 1260,
        "medianSolveDurationSeconds": 1260
      },
      "problems": [
        {
          "problemIdentity": "1900:A",
          "problemIndex": "A",
          "rating": 3200,
          "tags": ["dp", "graphs"],
          "status": "solved_in_contest",
          "attemptedInContest": true,
          "solvedInContest": true,
          "missedOpportunity": false,
          "priority": null,
          "wrongAttempts": 1,
          "verdictCounts": { "accepted": 1, "failed": 1, "unjudged": 0 },
          "firstAttemptAt": "2023-09-28T13:40:00.000Z",
          "lastAttemptAt": "2023-09-28T14:02:00.000Z",
          "firstAcceptedAt": "2023-09-28T14:02:00.000Z",
          "solveDurationSeconds": 1320
        }
      ],
      "missedOpportunities": []
    }
  }
}
```

Example is abbreviated for readability: complete `problems[]` contains one entry for every attempted problem, and complete `missedOpportunities[]` contains every missed problem ordered by priority then problem index.

Errors: same as list, plus `404 CONTEST_NOT_FOUND` when `contestId` is not in the handle's rated contest history.

## Analysis features

### Participant-aware classification

- Preserves Codeforces `author.participantType`.
- Counts only `CONTESTANT` submissions as official in-contest attempts.
- Treats `PRACTICE`, `VIRTUAL`, and `OUT_OF_COMPETITION` acceptances as later upsolves, not in-contest solves.
- Keeps null/absent participant types compatible through timestamp classification.

### Contest windows and confidence

- Uses exact contest start/duration metadata when available.
- Falls back to the rating-update cutoff when metadata is missing.
- Returns `windowSource` on both list items and detail responses:
  - `contest_metadata`
  - `rating_update_cutoff`

### Problem outcomes and missed opportunities

- Classifies problems as `solved_in_contest`, `upsolved`, or `unsolved`.
- Uses any post-window or non-official acceptance for `upsolved`, even when an earlier acceptance predates the contest.
- Keeps `firstAcceptedAt` as the lifetime first accepted submission.
- Prioritizes missed problems:
  - `high` when problem rating is at or below pre-contest rating.
  - `medium` otherwise, including unrated problems.
- Returns per-problem verdict counts, wrong attempts, solve duration, tags, rating, and attempt timestamps.

### Contest metrics

- Summary counts for attempted, solved, missed, upsolved, and still-unsolved problems.
- High/medium priority missed counts.
- Submission count, failed count, acceptance rate, solve rate.
- Average and median solve durations.

## Reliability and performance

### Duplicate submission safety

- Validates duplicate submission IDs across the full handle history before contest filtering.
- Deduplicates exact duplicates.
- Returns `502 CONFLICTING_SUBMISSION_ID` when normalized rows with the same ID conflict.

### Bounded in-memory cache

- 15-minute TTL for handle data and contest metadata.
- Maximum 100 cached handles.
- Maximum 200,000 cached submissions total.
- Maximum 4 pending cold handle loads; excess returns `503 CODEFORCES_BUSY`.
- Per-key single-flight loading with caller-cancellation isolation.
- Insertion-oldest eviction when entry or submission limits are reached.

### Metadata resilience

- Reuses last-known-good contest metadata after transient Codeforces failures.
- Falls back to the rating-update cutoff when no metadata is available.
- Fails malformed metadata with `502 CODEFORCES_INVALID_RESPONSE`.
- Rethrows unexpected programming errors as `500`.

### Deadlines and cancellation

- 75-second end-to-end deadline for cold handle-history loading; returns `504 CODEFORCES_TIMEOUT`.
- Propagates HTTP response disconnect cancellation from controllers.
- Aborts sibling Codeforces fetches when one fetch fails.
- Keeps shared loader work alive for other waiters when one caller disconnects.

## Error contract additions

| Status | Code | Meaning |
|---|---|---|
| 502 | `CONFLICTING_SUBMISSION_ID` | Same submission ID has conflicting normalized rows |
| 503 | `CODEFORCES_BUSY` | Pending handle-load cap reached |
| 504 | `CODEFORCES_TIMEOUT` | Cold history load exceeded deadline |
| 500 | `INTERNAL_ERROR` | Unexpected server or programming failure |

## Documentation updates

- Updated feature spec with alternatives, risks, ordered implementation phases, and exact file boundary.
- Synchronized API, routes, architecture, analysis contract, OpenAPI, README, and TODO.
- Added `windowSource` schemas and documented error responses in OpenAPI.
- Regenerated consistent API examples with unrounded ratios and correct cursor value.

## Verification

- `npm run typecheck` — pass.
- `npm test -- --runInBand` — 44 suites, 183 tests pass.
- `npm run build` — pass.
- OpenAPI JSON parse — pass.
- Live Codeforces list/detail/cache smoke — pass.
