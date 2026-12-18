# New Contest Analysis Features

Summary of contest-analysis capabilities added on PR #2 (`feat/contest-performance-analysis`), RBAC roles/access added on `feat/rbac-roles`, and Analysis Intelligence added on `feat/analysis-intelligence`.

## Analysis Intelligence (branch `feat/analysis-intelligence`)

- Scoped analyses: `POST /api/v1/analyses` accepts optional strict `selection` — either `{contestIds: number[]}` (1–100 unique positive safe integers normalized sorted) or `{dateRange:{from:"YYYY-MM-DD",to:"YYYY-MM-DD"}}` (real UTC calendar dates, `from <= to`, inclusive whole UTC days); mixed/extra keys rejected. Omit for full history. Full Codeforces history is fetched internally then filtered: submissions by `creationTimeSeconds`, rating changes by `ratingUpdateTimeSeconds`; `contestIds` filters both by contest id. Zero selected submissions returns `422 ANALYSIS_SELECTION_EMPTY`. Scoped runs reuse existing AI sections/budget.
- Persistence and report contract: normalized selection stored in nullable `analyses.selection` JSONB via `011_analysis_selection.sql`, exposed on owned history/get/status responses, and included as optional `metadata.selection` in report V1 only when scoped; `schemaVersion`/`metricVersion` stay `1.0.0` and legacy reports omit `selection`. Retry preserves original selection (retry-body selection ignored); idempotency replay returns original analysis regardless of changed payload.
- History filters: `GET /api/v1/analyses` adds strict optional `status` (`pending|processing|completed|failed|cancelled`) and `handle` (exact trimmed case-insensitive Codeforces handle); existing `limit`/`cursor` unchanged.
- Compare: `GET /api/v1/analyses/compare?baseId=<uuid>&targetId=<uuid>` — authenticated owner-only, no CSRF, rate `analysis-read`. Requires both completed owned same user + same handle (case-insensitive) + same schema/metric version; different selections/dates allowed; no chronological order. Errors: `404 NOT_FOUND`, `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR` (same IDs), `422 COMPARE_HANDLE_MISMATCH`, `422 COMPARE_INCOMPATIBLE`. Deterministic only. Returns base/target summaries, `scalar.{activityMetrics,performanceMetrics,consistencyMetrics}.<metric>.{base,target,delta,direction}` (`delta` target-base or null if either null; `direction` only `up|down|same|unknown`), and `collections.{topicStatistics,difficultyStatistics,languageStatistics,ratingProgression}` sorted union keys `{key,base,target,status}` with status `added|removed|changed|unchanged`.
- Bulk delete: `POST /api/v1/analyses/bulk-delete` — auth + CSRF, rate `analysis-write`, strict body `{analysisIds: UUID[]}` with 1–100 unique UUIDs. Atomic owner-only; any missing/not-owned -> `404 NOT_FOUND`; any `processing` -> `409 ANALYSIS_IN_PROGRESS` with none deleted; pending deletable. Success `200 {data:{deletedIds}}` in input order.
- Owner-only user endpoints (admin/coach variants out of scope); no new cache/PDF/AI compare, no new dependencies.

## RBAC roles and access (branch `feat/rbac-roles`)

- Single global role (`user | admin | coach`, default `user`; stored as `text` + CHECK, fixed capabilities, no custom roles/permissions/hierarchy); exclusive DB-backed `createRequireRole` / `requireRole` guards reload role/verification/deactivation on every guarded request (missing user `401 AUTH_REQUIRED`; wrong role/unverified/deactivated `403 FORBIDDEN`).
- Optional `INITIAL_ADMIN_EMAIL`: runs at non-Vercel startup and as middleware on all `/api/v1` requests (including `/api/v1/auth/csrf`) before the CSRF-token route/CSRF protection under transaction advisory lock `pg_advisory_xact_lock(740001)`. If an active admin exists or no matching active verified user exists, nothing changes; promotion records `admin_bootstrapped` (null actor, target promoted user snapshot + `{email}`, null IP/UA). Outcomes `promoted`/`admin_exists` cached per process; `no_candidate` retries with 30s cooldown and logs a warning.
- Last active admin protection (`409 LAST_ADMIN_REQUIRED`): unified invariant and lock `pg_advisory_xact_lock(740001)` across self delete/deactivate, admin role demotion, admin deactivation, and bootstrap; reactivate/session-revoke/link mutations do not take the advisory lock.
- Role assignment `PATCH /api/v1/admin/users/:userId/role` body `{role}`: precedence is missing target `404`; same-role idempotent `200` no-op before eligibility/last-admin; active admin demotion last-admin guard before eligibility (sole unverified admin -> coach returns `409`, not `422`); setting `admin`/`coach` requires active verified target else `422 ROLE_NOT_ELIGIBLE`; demotion to `user` allowed; state changes audited.
- Admin routes (`/api/v1/admin`): user list/detail; role; deactivate (revokes all sessions, preserves fields; already-deactivated no-op skips session deletion/audit)/reactivate (clears deactivation only, already-active no-op no audit, sessions not restored)/revoke sessions; coach-student link list (all stored links with `eligible` flag; `GET /api/v1/admin/coaches/:coachId/students`), assign/unassign (`PUT/DELETE /api/v1/admin/coaches/:coachId/students/:studentId`; missing `404`, eligibility `422 COACH_LINK_NOT_ELIGIBLE`, eligible existing link `200` no audit, absent delete `204` no audit, links persist but read-time gated); read-only `/api/v1/admin/analyses*` (admins keep self-service `/api/v1/analyses*`); audit-events list with filters and canonical cursors (`422` on whitespace/reordered keys). State-changing mutations audit with actor/target `{id,username,email}` snapshots plus action fields; both link events target the student.
- Coach routes (`/api/v1/coach`): active verified assigned student list/basic profile (`coach.repository` fields, with `role`; no `email`/`deactivatedAt`) and student analyses list/detail/status/visualizations/export. Eligible coach sees unassigned/student-side-ineligible students and analysis mismatches as hidden `404 NOT_FOUND`; coach-side ineligibility is `403 FORBIDDEN` from guard, missing coach row `401 AUTH_REQUIRED`; coach list excludes ineligible while admin list shows all with `eligible`; contests reuse existing `/api/v1/contests?handle=` (any authenticated user may override handle).
- User responses: `role` added to login/reactivate `publicUser`, get-me (with active `coachIds`), profile update, avatar upload/remove, confirm-email-change, admin/coach responses and exports (JSON profile `role`, CSV `role` column). Not returned by 204/202/no-user-body endpoints or `/users/me/oauth-accounts`. `GET /api/v1/users/me/coaches` returns active verified assigned coach profiles without email/deactivatedAt.
- Migrations `009_rbac_roles.sql` (`users.role` check/index, `coach_students`, `admin_audit_events`) and `010_rbac_audit_precision.sql` (normalize audit timestamps to milliseconds, millisecond default, created_at cursor index aligned; append-only rows retained indefinitely with 1M-row/volume revisit threshold).
- Migration `009_rbac_roles.sql` and 010 audit precision/index migration; full contracts in `docs/ROUTES.md`, `docs/API_ENDPOINTS.md`, `docs/SECURITY.md` (model/alternatives/risks/readiness), `docs/DATABASE_SCHEMA.md`, `docs/ARCHITECTURE.md`, `docs/openapi.json`.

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
