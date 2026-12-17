# Contest Performance Analysis (Phase 1)

Backend-only feature specification and implementation record for contest performance analysis on UpSolve. No frontend route, database migration, or AI call is included in this phase.

**Status:** Implemented on branch `feat/contest-performance-analysis`.

## Feature goals

- Display the authenticated user's previous rated contests.
- Analyze each contest deterministically from Codeforces rating and submission data.
- Identify problems attempted during a contest but not solved during it.
- Show rating changes for every rated contest.
- Highlight missed opportunities with deterministic priority and supporting attempt details.
- Show later upsolves separately from in-contest solves.

## Decisions

| Decision | Choice |
|---|---|
| Delivery scope | Backend only; new authenticated `/api/v1/contests` route family |
| Handle selection | Optional `handle` query parameter; falls back to the user's saved `codeforcesHandle` |
| Data source | Live Codeforces API, cached in memory for 15 minutes |
| Persistence | No database tables or migrations; cache is process-local and single-instance |
| Contest scope | Rated contests from `user.rating`, newest first, cursor paginated |
| In-contest window | Exact contest start/duration from cached `contest.list`; fall back to `ratingUpdateTimeSeconds` cutoff when metadata is missing/unavailable |
| Analysis | Deterministic rules only; no AI provider calls |
| Missed opportunity | Problems attempted in contest but not solved in contest; two-level priority |
| Detail depth | Per-problem summary, not full submission timeline |
| Cache TTL | 15 minutes for per-handle data and contest metadata |
| Frontend | Deferred; a future `/contests` page can consume these endpoints |

## Requirements mapping

| Requirement | Backend output |
|---|---|
| Display previous contests | `GET /api/v1/contests` returns paginated rated contests newest first |
| Analyze contest performance | `GET /api/v1/contests/:contestId` returns solve rates, submission counts, solve durations, and problem summaries |
| Identify attempted but unsolved problems | Detail `problems[]` with `status` and `missedOpportunity`; summary counts |
| Track rating changes | Every list/detail contest includes `ratingBefore`, `ratingAfter`, `ratingChange`, `rank`, and `date` |
| Highlight missed opportunities | `missedOpportunities[]`, priority `high`/`medium`, and summary counts |

## Planned API routes

Base path: `/api/v1`. All responses use the existing `{"data": ...}` envelope and standard error envelope. Requires `Accept: application/json`. Authentication is required (`A`); CSRF is not required for `GET`.

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/contests` | A | – | `analysis-read` | `ContestsController.list` |
| GET | `/contests/:contestId` | A | – | `analysis-read` | `ContestsController.get` |

Both endpoints accept optional `handle` query parameter. It is trimmed and validated with the existing Codeforces handle rules (3–24 characters, letters/digits/underscore/hyphen). If omitted, the service uses the authenticated user's saved `codeforcesHandle`. If neither is available, return `422 CODEFORCES_HANDLE_REQUIRED`.

### `GET /api/v1/contests`

Query parameters (strict Zod validation):

- `handle?: string` — optional Codeforces handle override.
- `limit?: integer` — 1–50, default 20.
- `cursor?: string` — opaque cursor from a previous response.

Behavior:

1. Resolve handle: query `handle` if present, otherwise saved profile handle.
2. Load normalized rating changes and submissions for the normalized handle from the TTL cache or Codeforces.
3. Use `user.rating` entries as the rated contest list. Sort by `ratingUpdateTimeSeconds DESC, contestId DESC`.
4. Apply cursor/limit pagination and compute summaries from cached data.
5. Return up to `limit` contests plus `nextCursor` (`null` when no more results).

Cursor contract:

- Encode `{ "ratingUpdateTimeSeconds": number, "contestId": number }` as base64url JSON.
- Next page starts strictly after the cursor pair in the newest-first ordering.
- Invalid/tampered cursor returns `422 VALIDATION_ERROR` with an existing-style validation message.

Example response:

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
        "attemptedProblems": 3,
        "solvedProblems": 2,
        "upsolvedProblems": 1,
        "stillUnsolvedProblems": 0,
        "missedOpportunityCount": 1,
        "highPriorityMissedCount": 0,
        "mediumPriorityMissedCount": 1,
        "submissionCount": 9,
        "failedSubmissionCount": 4
      }
    ],
    "nextCursor": "eyJyYXRpbmdVcGRhdGVUaW1lU2Vjb25kcyI6MTY5NTkxMjEwMCwiY29udGVzdElkIjoxOTAwfQ"
  }
}
```

List item fields:

- `contestId`, `contestName`: from `user.rating`.
- `date`: ISO UTC timestamp from `ratingUpdateTimeSeconds`.
- `ratingBefore`, `ratingAfter`, `ratingChange` (`ratingAfter - ratingBefore`), `rank` (`number | null`): from `user.rating`.
- `attemptedProblems`: unique problems with at least one in-contest submission.
- `solvedProblems`: unique problems with at least one accepted in-contest submission.
- `upsolvedProblems`: missed-opportunity problems (`attemptedProblems` minus `solvedProblems`) with a later accepted submission after the contest window.
- `stillUnsolvedProblems`: missed-opportunity problems with no accepted submission at any time.
- `missedOpportunityCount`: unique problems attempted in contest without an in-contest accepted submission. Equals `upsolvedProblems + stillUnsolvedProblems`.
- `highPriorityMissedCount`, `mediumPriorityMissedCount`: missed-opportunity counts by priority.
- `submissionCount`: all submissions in the contest window for this contest.
- `failedSubmissionCount`: submissions with normalized verdict `failed` in the contest window.

### `GET /api/v1/contests/:contestId`

Params:

- `contestId`: positive safe integer.

Query parameters:

- `handle?: string` — optional override; same handle fallback as the list endpoint.

Behavior:

1. Resolve handle and cached contest data as above.
2. Find the matching rated contest entry in `user.rating`; if not present, return `404 CONTEST_NOT_FOUND`.
3. Build the full deterministic contest analysis and return it.

Example response:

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
        "submissionCount": 9,
        "failedSubmissionCount": 4,
        "acceptanceRate": 0.5556,
        "solveRate": 0.6667,
        "averageSolveDurationSeconds": 1320,
        "medianSolveDurationSeconds": 1320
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
          "wrongAttempts": 0,
          "verdictCounts": { "accepted": 1, "failed": 0, "unjudged": 0 },
          "firstAttemptAt": "2023-09-28T13:40:00.000Z",
          "lastAttemptAt": "2023-09-28T14:02:00.000Z",
          "firstAcceptedAt": "2023-09-28T14:02:00.000Z",
          "solveDurationSeconds": 1320
        },
        {
          "problemIdentity": "1900:B",
          "problemIndex": "B",
          "rating": 3600,
          "tags": ["constructive"],
          "status": "upsolved",
          "attemptedInContest": true,
          "solvedInContest": false,
          "missedOpportunity": true,
          "priority": "medium",
          "wrongAttempts": 2,
          "verdictCounts": { "accepted": 1, "failed": 2, "unjudged": 0 },
          "firstAttemptAt": "2023-09-28T13:55:00.000Z",
          "lastAttemptAt": "2023-09-29T08:00:00.000Z",
          "firstAcceptedAt": "2023-09-29T08:00:00.000Z",
          "solveDurationSeconds": null
        }
      ],
      "missedOpportunities": [
        {
          "problemIdentity": "1900:B",
          "problemIndex": "B",
          "rating": 3600,
          "tags": ["constructive"],
          "priority": "medium",
          "wrongAttempts": 2,
          "firstAttemptAt": "2023-09-28T13:55:00.000Z",
          "lastAttemptAt": "2023-09-29T08:00:00.000Z",
          "upsolved": true,
          "firstAcceptedAt": "2023-09-29T08:00:00.000Z"
        }
      ]
    }
  }
}
```

Detail response fields:

- Contest identity and rating fields mirror the list item.
- `startAt`: ISO timestamp from Codeforces contest metadata, or `null` when metadata is unavailable.
- `durationSeconds`: integer from Codeforces contest metadata, or `null` when unavailable.
- `windowSource`: `contest_metadata` when exact contest window was used, otherwise `rating_update_cutoff`.
- `summary`:
  - `attemptedProblems`, `solvedProblems`, `missedOpportunityCount`, priority counts: same definitions as list.
  - `upsolvedProblems`, `stillUnsolvedProblems`: same definitions as list.
  - `submissionCount`, `failedSubmissionCount`: contest-window counts.
  - `acceptanceRate`: accepted in-contest submissions divided by all in-contest submissions; `null` when there are no in-contest submissions. Rounded or returned as a ratio in `[0, 1]` at implementation time, matching existing ratio formatting.
  - `solveRate`: `solvedProblems / attemptedProblems`; `null` when no in-contest attempts.
  - `averageSolveDurationSeconds`, `medianSolveDurationSeconds`: per solved-in-contest problem, elapsed seconds from the first in-contest submission for that problem to its first in-contest accepted submission; `null` when no problem was solved in contest.
- `problems[]`: one entry per problem attempted in contest, sorted by problem index ascending.
  - `problemIdentity`: `${contestId}:${problemIndex}`.
  - `problemIndex`: normalized problem index.
  - `rating`: problem rating or `null`.
  - `tags`: lowercased, sorted unique tags from normalized submissions.
  - `status`: `solved_in_contest`, `upsolved`, or `unsolved`.
  - `attemptedInContest`: always `true` for included problems.
  - `solvedInContest`: boolean.
  - `missedOpportunity`: boolean; true when not solved in contest.
  - `priority`: `high`, `medium`, or `null` (only for missed opportunities).
  - `wrongAttempts`: count of failed submissions for the problem during the contest window.
  - `verdictCounts`: `{accepted, failed, unjudged}` across all submissions tied to this contest/problem, including later upsolve attempts.
  - `firstAttemptAt`: ISO timestamp of first in-contest submission.
  - `lastAttemptAt`: ISO timestamp of last submission tied to the contest/problem (includes post-contest attempts).
  - `firstAcceptedAt`: ISO timestamp of first accepted submission at any time, or `null`.
  - `solveDurationSeconds`: elapsed seconds between first in-contest attempt and first in-contest acceptance, or `null` when not solved in contest.
- `missedOpportunities[]`: subset of `problems[]` with `missedOpportunity: true`, sorted by priority (`high` before `medium`), then problem index ascending.

## Deterministic analysis rules

### Source data

For a cache miss, fetch in parallel:

- `user.info` — validates handle existence and returns profile; unknown handle maps to `404 CODEFORCES_PROFILE_NOT_FOUND`.
- `user.rating` — rated contest history, including `contestId`, `contestName`, `rank` (nullable), `oldRating`, `newRating`, `ratingUpdateTimeSeconds`.
- `user.status` — all normalized submissions (existing pagination and 50k limit behavior).
- `contest.list` — cached globally; used only for contest start/duration metadata. Default non-gym list is sufficient.

Extend the normalized Codeforces model:

- `NormalizedRatingChange` gains `rank: number | null`.
- Add normalized contest metadata `{ contestId, startTimeSeconds, durationSeconds }`.
- Existing callers and tests must be updated for any extended client interface or fixture type.

### Contest window

For each rated contest:

- Exact window when metadata exists:
  - `start = startTimeSeconds`
  - `end = startTimeSeconds + durationSeconds`
  - In-contest submission: `creationTimeSeconds >= start && creationTimeSeconds <= end`.
- Fallback window when metadata is missing/unavailable:
  - In-contest submission: `creationTimeSeconds <= ratingUpdateTimeSeconds`.
- `windowSource` records which rule was used.
- A failure to fetch `contest.list` should log and fall back to `rating_update_cutoff` instead of failing the entire request, unless the request itself was aborted.
- Submissions after the contest window with the same `contestId` are used to detect upsolves and populate problem timelines.
- Ignore submissions without both `contestId` and `problemIndex` for contest analysis.

### Submission and problem grouping

- Deduplicate submissions by submission `id`.
- Sort submissions by `(creationTimeSeconds, id)`.
- Only submissions with `contestId === targetContestId` belong to that contest.
- Group by `problemIdentity`.
- Include a problem in `problems[]` only when it has at least one in-contest submission.
- `firstAttemptAt` is the first in-contest submission for the problem.
- `lastAttemptAt` is the last submission tied to the contest/problem, including later upsolve attempts.
- Problem `verdictCounts` include all submissions tied to the contest/problem.
- `wrongAttempts` counts only failed in-contest submissions for that problem.
- `firstAcceptedAt` is the first accepted submission at any time; `solveDurationSeconds` uses only an accepted submission inside the contest window.
- `status`:
  - `solved_in_contest`: at least one accepted in-contest submission.
  - `upsolved`: no accepted in-contest submission and at least one accepted submission after the contest window.
  - `unsolved`: no accepted submission at any time.
- `missedOpportunity`: `status` is not `solved_in_contest`.

### Priority

- `high`: missed opportunity with a known problem rating `<= ratingBefore` (the user's pre-contest rating).
- `medium`: missed opportunity otherwise, including unrated problems (`rating === null`).
- `priority` is `null` for problems solved in contest.

### Ordering

- Rated contests list: `ratingUpdateTimeSeconds DESC, contestId DESC`.
- `problems[]`: problem index ascending (lexicographic, matching Codeforces indices such as `A`, `B`, `C1`, `C2`).
- `missedOpportunities[]`: priority `high` before `medium`, then problem index ascending.

## Caching

- Process-local in-memory cache, 15-minute TTL.
- Per-handle cache key: normalized lowercase handle; stores normalized rating changes and submissions.
- Global metadata cache key: contest metadata map from `contest.list`.
- Use an injectable clock/fetcher in tests so TTL and fallback behavior are deterministic.
- Deduplicate concurrent cache misses per key when practical (single in-flight promise).
- Bound cache size (for example, evict oldest handle entries beyond 100) to avoid unbounded memory growth.
- Expired entries are discarded on read and refreshed from Codeforces.
- Cache is not shared across instances and does not survive process restart; no database changes in Phase 1.

## Error contract

| Status | Code | When |
|---|---|---|
| 401 | `AUTH_REQUIRED` | No valid session |
| 422 | `VALIDATION_ERROR` | Invalid query/params/cursor |
| 422 | `CODEFORCES_HANDLE_REQUIRED` | No query `handle` and no saved profile handle |
| 422 | `CODEFORCES_INVALID_HANDLE` | Invalid handle format |
| 404 | `CODEFORCES_PROFILE_NOT_FOUND` | Codeforces does not know the handle |
| 422 | `CODEFORCES_HISTORY_LIMIT_EXCEEDED` | User has more than 50k submissions (existing behavior) |
| 404 | `CONTEST_NOT_FOUND` | `contestId` is not in the handle's rated contest history |
| 502 | `CODEFORCES_UNAVAILABLE`, `CODEFORCES_HTTP_ERROR`, `CODEFORCES_INVALID_RESPONSE`, `CODEFORCES_RESPONSE_TOO_LARGE` | Upstream Codeforces failures |
| 429 | `RATE_LIMITED` | Existing rate limiter |

## Implementation plan

New files:

- `src/modules/contests/contest.analysis.ts` — pure deterministic analyzer (no I/O).
- `src/modules/contests/contest.analysis.types.ts` — schemas/types for contest list/detail contracts.
- `src/modules/contests/contest-cache.ts` — TTL cache and in-flight deduplication.
- `src/modules/contests/contest.service.ts` — handle resolution, Codeforces orchestration, pagination, detail lookup.
- `src/modules/contests/contests.controller.ts` — HTTP-only request/response handling.
- `src/modules/contests/contests.validation.ts` — Zod query/param schemas and cursor codec.
- `src/modules/contests/contests.routes.ts` — `createContestsRouter`.

Existing files to update when implemented:

- `src/modules/codeforces/schemas.ts` — rating `rank` field and contest list item schema.
- `src/modules/codeforces/normalizer.ts` — `rank` and normalized contest metadata.
- `src/modules/codeforces/codeforces.client.ts` — contest metadata fetch method.
- `src/app.ts` — optional `contestsRouter` dependency mounted at `/api/v1/contests`.
- `src/server.ts` — instantiate cache/service/controller and wire router; share a Codeforces client or request gate where practical.
- Existing Codeforces client mocks/fixtures in tests if the interface changes.
- `docs/API_ENDPOINTS.md` — add both endpoints and contracts.
- `docs/ROUTES.md` — add `/api/v1/contests` table and source list.
- `docs/ARCHITECTURE.md` — add `contests` module ownership and middleware/app wiring.
- `docs/ANALYSIS_DATA_CONTRACT.md` — link or document contest analysis deterministic contract.
- `TODO.md` — add and check off the contest feature items after verification.

No changes expected to `docs/DATABASE_SCHEMA.md` beyond noting that Phase 1 adds no schema changes.

## Tests and verification

Unit tests:

- Contest window classification with exact metadata and fallback cutoff.
- In-contest solved problem, attempted-unsolved problem, later upsolve, and still-unsolved problem.
- Missed-opportunity priority high (`rating <= ratingBefore`) versus medium (higher or null rating).
- Wrong-attempt counts, verdict counts, attempt timestamps, solve duration average/median.
- Deterministic ordering for problems and missed opportunities.
- Cursor encoding/decoding, invalid cursor rejection, and newest-first pagination.
- Cache hit/miss, TTL expiry, concurrent request deduplication, and metadata fetch fallback.
- Handle resolution: query override, saved profile fallback, missing handle, invalid handle.
- Empty contest history, zero submissions in a contest, and unjudged submissions.
- Contest detail `404 CONTEST_NOT_FOUND` for unrated/unknown contest.

Integration tests:

- `GET /api/v1/contests` requires auth, validates query, paginates, and uses saved handle by default.
- `GET /api/v1/contests/:contestId` returns full detail, summaries, problems, and missed opportunities.
- Optional `handle` query overrides saved handle.
- Error mapping for missing handle, invalid handle, unknown Codeforces user, unrated contest, and upstream failure.
- Rate-limit and response-envelope compatibility.

Quality gates:

```sh
npm run typecheck
npm test
npm run build
```

Live smoke check (when implemented):

- Sign in, fetch list with saved handle, fetch detail for a rated contest, verify rating changes and missed-opportunity fields, verify cache hit behavior.

## Phase 1 completion checklist

- [x] Extend Codeforces schemas/normalizer/client for contest metadata and rating `rank`.
- [x] Implement deterministic contest analysis module with pure functions.
- [x] Implement 15-minute in-memory cache with TTL and single-flight behavior.
- [x] Implement list and detail service/controller/validation/routes.
- [x] Wire `/api/v1/contests` in `app.ts` and `server.ts`.
- [x] Add unit and integration tests.
- [x] Run typecheck, tests, build, and live smoke.
- [x] Update API, routes, architecture, analysis contract, and TODO docs.

## Implementation notes and verification

- Implemented files:
  - `src/modules/contests/contest.analysis.ts`, `contest.analysis.types.ts`, `contest-cache.ts`, `contest.service.ts`, `contests.controller.ts`, `contests.routes.ts`, `contests.validation.ts`.
  - Extended `src/modules/codeforces/schemas.ts`, `normalizer.ts`, `codeforces.client.ts` for rating `rank` and `contest.list` metadata.
  - Updated `src/app.ts` and `src/server.ts`; the Codeforces client and request gate are shared with the analysis pipeline.
- `npm run typecheck` — pass.
- `npm test -- --runInBand` — **44 suites, 165 tests pass** (includes new unit tests for analysis rules/cache/service and HTTP integration tests for contest routes).
- `npm run build` — pass.
- `docs/openapi.json` parses successfully and includes both contest endpoints.
- Live PostgreSQL + HTTP smoke passed: list with saved handle, detail with exact contest metadata, 15-minute cache hit, missing-handle `422 CODEFORCES_HANDLE_REQUIRED`, and unknown-handle `404 CODEFORCES_PROFILE_NOT_FOUND` behavior.
- Also fixed Codeforces HTTP 400 missing-profile responses from `user.*` methods to map to `404 CODEFORCES_PROFILE_NOT_FOUND` instead of `502 CODEFORCES_HTTP_ERROR`.
- No database migration was added; no frontend files were changed.

## Out of scope for Phase 1

- Frontend `/contests` page and navigation.
- Persisting contest analysis or contest cache in PostgreSQL.
- AI-generated contest summaries or recommendations.
- Unrated contests, gym contests, contest problem names, full standings/rank inference.
- Full submission timelines per problem.
- Public/shareable contest analysis and export.
- Multi-instance/distributed cache.
