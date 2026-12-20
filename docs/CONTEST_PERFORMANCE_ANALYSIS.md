# Contest Performance Analysis (Phase 1)

Backend-only feature specification and implementation record for contest performance analysis on UpSolve. No frontend route, database migration, or AI call is included in this phase. Canonical related contracts: [API_ENDPOINTS.md](API_ENDPOINTS.md), [ROUTES.md](ROUTES.md), [ARCHITECTURE.md](ARCHITECTURE.md), and [ANALYSIS_DATA_CONTRACT.md](ANALYSIS_DATA_CONTRACT.md). Build steps are in [Implementation phases](#implementation-phases) and evidence is in [Tests and verification](#tests-and-verification).

**Status:** Implemented on branch `feat/contest-performance-analysis`.

## Problem Statement

Codeforces rating history shows rating changes per contest, and the existing full-history analysis aggregates submissions across all time, but neither view exposes what happened inside a specific contest. Users cannot see which problems they attempted in contest, which solved problems they missed, which missed problems they later upsolved, how long in-contest solves took, or whether a problem status came from exact contest metadata or an approximate fallback. This feature adds a deterministic, participant-aware per-contest view derived from public Codeforces data.

## Goals & Non-Goals

**Goals**

- Display the previous rated contests for the selected Codeforces handle (saved profile handle or public query override).
- Analyze each contest deterministically from Codeforces rating, contest metadata, and submission data with no AI calls.
- Identify problems attempted during a contest but not solved officially in it, and separate later upsolves from in-contest solves.
- Show rating changes, rank, solve durations, verdict counts, and missed-opportunity priority for every rated contest.
- Preserve `author.participantType`: only `CONTESTANT` is official; non-official types are distinct, with timestamp fallback only for compatibility.
- Make fallback classification visible by exposing `windowSource` on list items and detail responses.
- Bound process memory, pending upstream work, and cold-load latency, and isolate caller cancellation from shared cache loads.
- Return stable, documented errors for validation, upstream, duplicate-conflict, busy, timeout, and unexpected failures.

**Success criteria**

- Every response satisfies deterministic invariants: `attemptedProblems = solvedProblems + missedOpportunityCount`, `missedOpportunityCount = upsolvedProblems + stillUnsolvedProblems`, `missedOpportunityCount = highPriorityMissedCount + mediumPriorityMissedCount`, and `solvedProblems`/`upsolvedProblems`/`stillUnsolvedProblems` sum to `attemptedProblems`.
- Exact metadata windows use `windowSource: "contest_metadata"`; fallback windows use `windowSource: "rating_update_cutoff"` and are documented as approximate.
- Cold handle loads are capped at 4 concurrent pending loads (`503 CODEFORCES_BUSY` beyond the cap), submission pagination is capped at 10 pages (50,000 submissions), the dedicated contest request gate bounds queue depth (16) and total wait (30 seconds) separately from the analysis/training (queue 8 / wait 20s) and problemset (queue 4 / wait 15s) gates, and a 180-second deadline (`504 CODEFORCES_TIMEOUT`) applies.
- The handle cache retains at most 100 handles and 200,000 cached submissions total, with 15-minute TTL.
- Duplicate submission IDs are validated over the full handle history before contest filtering; exact duplicates dedupe and conflicts return `502 CONFLICTING_SUBMISSION_ID`.

**Non-Goals**

- Frontend `/contests` page and navigation.
- Persisting contest analysis or contest cache in PostgreSQL; no database schema changes are made.
- AI-generated contest summaries or recommendations.
- Unrated contests, gym contests, contest problem names, full standings, or rank inference.
- Full submission timelines per problem or public shareable contest reports.
- Multi-instance/distributed cache in Phase 1.

## Decisions

| Decision | Choice |
|---|---|
| Delivery scope | Backend only; authenticated `/api/v1/contests` route family |
| Handle selection | Optional `handle` query parameter; falls back to the authenticated user's saved `codeforcesHandle` |
| Handle authorization | Override handles are public Codeforces data; any authenticated user may query any valid handle |
| Cache sharing | Public normalized history is shared by trimmed lowercase handle across authenticated users |
| Data source | Live Codeforces API, cached in process memory for 15 minutes |
| Persistence | No database tables, migrations, or schema changes; cache is process-local |
| Contest scope | Rated contests from `user.rating`, newest first, cursor paginated |
| Participation | Preserve `author.participantType`; only `CONTESTANT` is official; `PRACTICE`, `VIRTUAL`, and `OUT_OF_COMPETITION` are non-official; null/absent uses timestamp classification as a compatibility fallback |
| In-contest window | Exact contest start/duration from cached `contest.list`; fallback to `ratingUpdateTimeSeconds` cutoff when metadata is absent or unavailable; official participation required (null/absent uses compatibility fallback); fallback is approximate |
| Problem status | `solved_in_contest` for official accepted in-contest; otherwise `upsolved` if any accepted submission is non-official or after the window; otherwise `unsolved`; `firstAcceptedAt` stays lifetime first accepted |
| Missed opportunity | `missedOpportunity` is true when status is not `solved_in_contest`; two-level priority |
| Duplicate submission IDs | Exact duplicates dedupe; conflicting rows return `502 CONFLICTING_SUBMISSION_ID`, validated over the full handle history before contest filtering |
| Analysis | Deterministic rules only; no AI provider calls |
| Detail depth | Per-problem summary, not full submission timeline |
| Cache TTL and bounds | 15 minutes; max 100 handles; max 200,000 cached submissions total; insertion-oldest eviction; max 4 pending handle loads; single-flight per key; caller cancellation isolated from shared loader |
| Cold-load deadline | 180-second handle-history deadline returns `504 CODEFORCES_TIMEOUT`; metadata timeout falls back as a metadata error; pending-load cap returns `503 CODEFORCES_BUSY`; queue depth 16 / wait 30s bounds the dedicated contest gate (separate from analysis/training 8/20s and problemset 4/15s gates); `user.status` is capped at 10 pages (50,000 submissions) |
| Metadata failures | Malformed `CODEFORCES_INVALID_RESPONSE` fails `502`; other Codeforces metadata errors reuse last-known-good metadata, else log and fall back to empty metadata; non-Codeforces programming errors fail `500` |
| Frontend | Deferred; a future `/contests` page can consume these endpoints |

## Alternatives Considered

| Alternative | Concrete comparison | Choice and rationale |
|---|---|---|
| Process-local TTL cache vs persistent/shared cache (PostgreSQL or Redis) | A shared cache survives restarts and gives consistent values across replicas, but adds schema/migrations or Redis infrastructure, serialization, invalidation, and network latency per read. Process-local memory has zero storage/ops cost and microsecond reads, but is lost on restart and diverges across instances. | **Process-local bounded cache.** Phase 1 is a single Node.js process with no Redis or queue baseline; caps (100 handles, 200,000 submissions, 4 pending loads, 15-minute TTL) keep memory and upstream work bounded without new infrastructure. Trade-off: restart refills cache and multiple replicas recompute independently. |
| Full `user.status` history load vs lazy/per-contest loading | Full history uses one paginated fetch (up to 250k submissions across 50 pages plus one overflow probe) and then serves list summaries and later upsolve detection for every contest locally. Lazy loading needs fewer bytes for one contest, but cannot compute list summaries or detect upsolves without fetching multiple contest pages and filtering, multiplying upstream calls and latency. | **Full history load, cached.** It supports the rated contest list, pagination, and post-contest upsolve detection from one validated history. Trade-off: cold reads can take tens of seconds and hold up to 250k normalized rows (200,000-submission cache budget), mitigated by the 180-second deadline, 4 pending-load cap, and single-flight loading. |
| Metadata fallback vs metadata-required | Metadata-required gives exact start/end windows and no approximate counts, but fails every contest request whenever `contest.list` is unavailable or omits a contest. Fallback keeps list/detail available during outages using `creationTimeSeconds <= ratingUpdateTimeSeconds`, at the cost of approximate windows (no lower bound; post-contest pre-rating-update submissions can fall inside it). | **Hybrid fallback.** Missing/unavailable metadata uses the rating-update cutoff, marks `windowSource: "rating_update_cutoff"`, and reuses last-known-good metadata on transient Codeforces errors; malformed `CODEFORCES_INVALID_RESPONSE` still fails `502` so corrupt provider output is not silently accepted. Trade-off: fallback counts are approximate and visible only through `windowSource`. |
| Arbitrary public handle override vs saved-handle-only access | Saved-only access limits reads to the authenticated user's profile handle and simplifies cache ownership/isolation. Override lets any authenticated user inspect any public Codeforces handle without saving it, but populates a shared cache entry readable by other users and broadens upstream load. | **Optional public handle override.** Codeforces history is public data, so any authenticated user may query it; the cache shares normalized history by lowercase handle. Trade-off: another user can warm or evict a handle's cache entry; no private data is exposed. |
| Persisted contest reports vs live recomputation | Persisted reports make repeat reads fast and stable snapshots, but require schema/migration, invalidation after new submissions, and storage of derived JSON. Live recomputation from bounded cached source data keeps one source of truth and no schema change, at the cost of recomputing summaries per request and possible snapshot drift after cache refresh. | **Live recomputation from cached source data.** No schema changes and deterministic output from current Codeforces data; cursor pagination is weakly snapshot-consistent across cache refreshes. Trade-off: repeated CPU work per request and no immutable historical snapshot. |
| Contest discovery from `user.rating` vs submission-derived discovery | `user.rating` directly provides rated contest IDs, names, timestamps, and rating before/after. Submission-derived discovery would find unrated/gym contests but lacks rating change data and can include practice-only contest IDs. | **`user.rating`.** Matches rated-contest scope and rating fields; unrated/gym contests remain out of scope. Trade-off: contests without a rating entry cannot be listed. |

## Risks & Mitigations

| Risk | Impact | Mitigation | Revisit trigger |
|---|---|---|---|
| Stale or failed contest metadata | Wrong or approximate solve/upsolve classification; outage-dependent counts | 15-minute TTL; transient Codeforces metadata errors reuse last-known-good metadata; absent metadata logs and falls back to `rating_update_cutoff`; malformed `CODEFORCES_INVALID_RESPONSE` fails `502`; `windowSource` exposed on list and detail | Repeated metadata outages or support needs authoritative-only mode |
| Memory growth from large histories | 100 handles × up to 250k submissions could retain millions of rows and tag arrays in the app process | Max 100 handle entries, max 200,000 cached submissions total, insertion-oldest eviction, lookup-time purge of expired handle entries, 15-minute expiry, max 4 pending loads; normalized rows contain only required fields | Heap measurement near limits or production pressure |
| Upstream quota and cold-load timeout | 10+ sequential submission pages through the dedicated 2-second contest request gate can stall requests or starve the analysis/training/problemset pipelines if not isolated | Existing per-call timeout/retries/request gate; single-flight per key; max 4 pending handle loads (`503 CODEFORCES_BUSY`); 180-second cold-load deadline (`504 CODEFORCES_TIMEOUT`); abortable gate; cache replay | Histories consistently approach deadline or provider throttling increases |
| Fallback classification accuracy | Fallback window has no lower bound and can count pre-start official/legacy submissions as in-contest; null/absent participation types are timestamp-classified | Preserve `author.participantType`; only `CONTESTANT` is official; non-official/after-window acceptances become `upsolved`; mark fallback with `windowSource: "rating_update_cutoff"`; document approximate semantics | Metadata coverage gaps or complaints about fallback counts |
| Cache sharing and handle disclosure | Any authenticated user can query any public handle and share cache entries; cache-key mistakes could mix histories | Keys are trimmed lowercase handles; only public Codeforces data is cached; responses include the resolved profile handle; override documented as public-data access | Private handles or ownership rules required |
| Multi-instance divergence | Process-local caches and gate are per instance; replicas can show different `windowSource`/freshness and exceed shared Codeforces throttle | Single-process baseline; deterministic recomputation from Codeforces; bounded TTL; shared cache/rate-limit store is a documented follow-up | Horizontal scaling or replica deployment |
| Caller cancellation coupling | One disconnected request could abort a shared single-flight load and fail every waiter | Shared load uses its own internal abort controller and 180-second deadline; each caller's abort signal cancels only its own wait; fetch groups use linked sibling aborts | Observed waiter failures or long-running shared loads |

## Requirements mapping

| Requirement | Backend output |
|---|---|
| Display previous contests | `GET /api/v1/contests` returns paginated rated contests newest first for the selected handle |
| Analyze contest performance | `GET /api/v1/contests/:contestId` returns solve rates, submission counts, solve durations, and problem summaries |
| Identify attempted but unsolved problems | Detail `problems[]` with `status` and `missedOpportunity`; summary counts |
| Track rating changes | Every list/detail contest includes `ratingBefore`, `ratingAfter`, `ratingChange`, `rank`, and `date` |
| Highlight missed opportunities | `missedOpportunities[]`, priority `high`/`medium`, and summary counts |
| Explain window confidence | Every list item and detail contest includes `windowSource` (`contest_metadata` or `rating_update_cutoff`) |
| Separate upsolves | `status: "upsolved"` and `upsolvedProblems` count use any accepted non-official or post-window submission |

## API routes

Base path: `/api/v1`. Success responses use the standard `{"data": ...}` envelope, and errors use the standard error envelope defined in [API_ENDPOINTS.md](API_ENDPOINTS.md) (`Conventions` and `Error behavior`). Requires `Accept: application/json`. Authentication is required (`A`); CSRF is not required for `GET`. Both routes use the shared `analysis-read` rate category defined in [API_ENDPOINTS.md](API_ENDPOINTS.md) (`60/min/user + IP`).

| Method | Path | Auth | CSRF | Rate category | Handler |
|---|---|---|---|---|---|
| GET | `/contests` | A | – | `analysis-read` | `ContestsController.list` |
| GET | `/contests/:contestId` | A | – | `analysis-read` | `ContestsController.get` |

Both endpoints accept an optional `handle` query parameter. It is trimmed and validated with the existing Codeforces handle rules (3–24 characters, letters/digits/underscore/hyphen). Malformed query `handle` values fail route Zod validation with `422 VALIDATION_ERROR` using the standard validation details envelope. If `handle` is omitted, the service uses the authenticated user's saved `codeforcesHandle`; if neither is available, it returns `422 CODEFORCES_HANDLE_REQUIRED`. `CODEFORCES_INVALID_HANDLE` applies when a validated or saved handle reaches Codeforces client validation and fails the handle rule (legacy stored data). Handle override reads public Codeforces data, so any authenticated user may query any valid handle; normalized history is cached by trimmed lowercase handle and shared across users.

### `GET /api/v1/contests`

Query parameters (strict Zod validation):

- `handle?: string` — optional public Codeforces handle override.
- `limit?: integer` — 1–50, default 20.
- `cursor?: string` — opaque cursor from a previous response, max 256 characters.

Behavior:

1. Decode and validate the cursor when present.
2. Resolve the handle: query `handle` when present, otherwise the saved profile handle.
3. Load normalized rating changes and validated submissions for the normalized handle, and contest metadata independently, from the TTL cache or Codeforces.
4. Sort `user.rating` entries by `ratingUpdateTimeSeconds DESC, contestId DESC`, apply keyset cursor/limit pagination, and analyze the page from cached data.
5. Return up to `limit` contests plus `nextCursor` (`null` when no more results).

Cursor contract:

- Encode `{ "ratingUpdateTimeSeconds": number, "contestId": number }` as canonical base64url JSON.
- The next page starts strictly after the cursor pair in newest-first ordering (`ratingUpdateTimeSeconds < cursor` or equal time and `contestId < cursor.contestId`).
- The cursor is unsigned, max 256 characters, not handle-bound, and only weakly snapshot-consistent across cache refreshes; use the same handle and avoid mixing pages across long refreshes.
- Malformed, non-canonical, oversized, or schema-invalid cursors return `422 VALIDATION_ERROR` with the standard error envelope.

Example response for `GET /api/v1/contests?limit=1` (more contests exist beyond this page):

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

List item fields:

- `contestId`, `contestName`: from `user.rating`.
- `date`: ISO UTC timestamp from `ratingUpdateTimeSeconds`.
- `ratingBefore`, `ratingAfter`, `ratingChange` (`ratingAfter - ratingBefore`), `rank` (`number | null`): from `user.rating`.
- `windowSource`: `contest_metadata` when exact metadata window was used; `rating_update_cutoff` when approximate fallback was used.
- `attemptedProblems`: unique problems with at least one official in-contest submission (null/absent `participantType` uses compatibility classification).
- `solvedProblems`: unique problems with status `solved_in_contest` (official accepted in-contest submission).
- `upsolvedProblems`: count of missed-opportunity problems with status `upsolved`.
- `stillUnsolvedProblems`: count of missed-opportunity problems with status `unsolved`.
- `missedOpportunityCount`: unique problems attempted in contest without an official in-contest acceptance. Equals `upsolvedProblems + stillUnsolvedProblems`.
- `highPriorityMissedCount`, `mediumPriorityMissedCount`: missed-opportunity counts by priority.
- `submissionCount`: all official in-contest submissions in the contest window for this contest.
- `failedSubmissionCount`: official in-contest submissions with normalized verdict `failed` in the contest window.

### `GET /api/v1/contests/:contestId`

Params:

- `contestId`: positive safe integer.

Query parameters:

- `handle?: string` — optional public override; same handle resolution and validation as the list endpoint.

Behavior:

1. Resolve handle and load validated handle data plus metadata as above.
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
        },
        {
          "problemIdentity": "1900:C",
          "problemIndex": "C",
          "rating": 3300,
          "tags": ["greedy"],
          "status": "solved_in_contest",
          "attemptedInContest": true,
          "solvedInContest": true,
          "missedOpportunity": false,
          "priority": null,
          "wrongAttempts": 1,
          "verdictCounts": { "accepted": 1, "failed": 1, "unjudged": 0 },
          "firstAttemptAt": "2023-09-28T14:20:00.000Z",
          "lastAttemptAt": "2023-09-28T14:40:00.000Z",
          "firstAcceptedAt": "2023-09-28T14:40:00.000Z",
          "solveDurationSeconds": 1200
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

- Contest identity and rating fields mirror the list item, including `windowSource`.
- `startAt`: ISO timestamp from Codeforces contest metadata; `null` when metadata is unavailable or `startTimeSeconds` is null.
- `durationSeconds`: integer from Codeforces contest metadata; `null` when metadata is unavailable.
- `windowSource`: `contest_metadata` when exact contest window was used, otherwise `rating_update_cutoff`.
- `summary`:
  - `attemptedProblems`, `solvedProblems`, `missedOpportunityCount`, `upsolvedProblems`, `stillUnsolvedProblems`, and priority counts follow the list definitions.
  - `submissionCount`, `failedSubmissionCount`: official in-contest contest-window counts.
  - `acceptanceRate`: unrounded quotient of accepted in-contest submissions divided by all in-contest submissions in `[0, 1]`; `null` when there are no in-contest submissions.
  - `solveRate`: unrounded quotient `solvedProblems / attemptedProblems` in `[0, 1]`; `null` when no in-contest attempts.
  - `averageSolveDurationSeconds`, `medianSolveDurationSeconds`: per solved-in-contest problem, elapsed seconds from the first in-contest submission for that problem to its first official in-contest accepted submission; `null` when no problem was solved in contest.
- `problems[]`: one entry per problem attempted in contest, sorted by normalized problem index ascending.
  - `problemIdentity`: `${contestId}:${problemIndex}`.
  - `problemIndex`: normalized problem index.
  - `rating`: problem rating or `null` (first non-null rating observed for the problem).
  - `tags`: lowercased, sorted unique tags from normalized submissions.
  - `status`: `solved_in_contest`, `upsolved`, or `unsolved` as defined below.
  - `attemptedInContest`: always `true` for included problems.
  - `solvedInContest`: true only when `status` is `solved_in_contest`.
  - `missedOpportunity`: true when status is not `solved_in_contest`.
  - `priority`: `high`, `medium`, or `null` (only for missed opportunities).
  - `wrongAttempts`: count of failed submissions for the problem during the contest window.
  - `verdictCounts`: `{accepted, failed, unjudged}` across all submissions tied to this contest/problem, including later attempts.
  - `firstAttemptAt`: ISO timestamp of first in-contest submission.
  - `lastAttemptAt`: ISO timestamp of last submission tied to the contest/problem, including post-contest attempts.
  - `firstAcceptedAt`: ISO timestamp of lifetime first accepted submission at any time, or `null`; remains populated even when status is `unsolved` or `upsolved`.
  - `solveDurationSeconds`: elapsed seconds between first in-contest attempt and first official in-contest acceptance, or `null` when not solved in contest.
- `missedOpportunities[]`: subset of `problems[]` with `missedOpportunity: true`, sorted by priority (`high` before `medium`), then problem index ascending.

## Deterministic analysis rules

### Shared Codeforces terminology and normalized model

- **Normalized verdict mapping:** Codeforces verdict `OK` maps to `accepted`; any other recognized non-null verdict maps to `failed`; a null/absent verdict maps to `unjudged`. Unknown verdict strings fail response schema validation as `502 CODEFORCES_INVALID_RESPONSE`.
- **Participation type:** normalized submissions preserve `author.participantType` when present. Only `CONTESTANT` is official. `PRACTICE`, `VIRTUAL`, and `OUT_OF_COMPETITION` are non-official (any present type other than `CONTESTANT` is non-official). A null/absent `participantType` is classified by timestamp as a compatibility fallback; fallback-derived results are approximate.
- **Request gate:** the Codeforces adapter serializes upstream API calls through `IntervalRequestGate` (`src/modules/codeforces/request-gate.ts`) with a minimum interval between requests, abortable waiting, and bounded queue depth (default 16) and total wait (default 30s). `src/server.ts` gives each traffic class its own `CodeforcesHttpClient`/gate: analysis and training (2s interval, queue 8, 20s max wait each), problemset (2s interval, queue 4, 15s max wait), and contests (2s interval, queue 16, 30s max wait), so arbitrary contest handle overrides cannot starve analysis, training, or problemset gate slots. Contest history pagination is capped at 10 pages (50,000 submissions). Each call keeps the existing per-request timeout, bounded transient retries, and 10 MiB response-size cap.
- **Analysis pipeline:** the existing full-history analysis orchestration in `src/modules/analysis/` (not the contest analyzer). Its internal abort-controller pattern is reused for contest fetch groups so a sibling failure aborts remaining fetches.

### Source data

For a cold handle-cache miss, fetch in parallel:

- `user.info` — validates handle existence and returns profile; unknown handle maps to `404 CODEFORCES_PROFILE_NOT_FOUND`. Existing HTTP 400 missing-profile responses from any `user.*` method also map to `404 CODEFORCES_PROFILE_NOT_FOUND`.
- `user.rating` — rated contest history, including `contestId`, `contestName`, `rank` (nullable), `oldRating`, `newRating`, `ratingUpdateTimeSeconds`.
- `user.status` — all normalized submissions (5,000-row pagination and 250,000 safety cap behavior; one overflow probe row at the cap returns `422 CODEFORCES_HISTORY_LIMIT_EXCEEDED` if present).
- `contest.list` — cached globally and independently; used only for contest start/duration metadata. The default non-gym list is sufficient; rated contests absent from it use the fallback window.

Metadata loading policy:

- Malformed metadata (`CODEFORCES_INVALID_RESPONSE`) fails the request with `502 CODEFORCES_INVALID_RESPONSE`.
- Other Codeforces metadata errors (unavailable, HTTP error, 180-second timeout/abort caused by provider failure) reuse last-known-good metadata when available; when none exists, log metadata unavailability and use an empty metadata map, so contests fall back to `rating_update_cutoff`.
- Non-Codeforces programming errors fail with `500 INTERNAL_ERROR`.
- Caller cancellation aborts only that caller's wait; it does not abort a shared loader or other waiters.

Extend the normalized Codeforces model:

- `NormalizedRatingChange` gains `rank: number | null` and retains `ratingUpdateTimeSeconds: number` alongside its ISO `date`.
- Add normalized contest metadata `{ contestId, startTimeSeconds: number | null, durationSeconds: number }`.
- `NormalizedSubmission` gains preserved `participantType` from `author.participantType` (null/absent preserved as fallback input).
- Existing analysis report output remains unchanged: `ratingProgression` omits `rank` and `ratingUpdateTimeSeconds` (the engine types it as `Omit<NormalizedRatingChange, 'rank' | 'ratingUpdateTimeSeconds'>` and strips both in progression sorting), so `AnalysisReportV1` keeps its existing shape.

Duplicate submission ID validation:

- Validate submission IDs over the full handle history before contest filtering or pagination.
- Identical normalized rows with the same ID are exact duplicates and deduplicate to one row.
- Any differing normalized rows sharing an ID are conflicting duplicates and return `502 CONFLICTING_SUBMISSION_ID`; this catches same-contest and cross-contest conflicts. Reuse the existing `uniqueSubmissions()` conflict rule from `src/modules/analysis/engine/problem-index.ts`.

### Contest window

For each rated contest:

- Exact window when metadata exists with non-null `startTimeSeconds`:
  - `start = startTimeSeconds`
  - `end = startTimeSeconds + durationSeconds`
  - Official in-contest submission: official participation (or null/absent compatibility fallback) and `creationTimeSeconds >= start && creationTimeSeconds <= end`.
  - `windowSource: "contest_metadata"`.
- Fallback window when metadata is missing, `startTimeSeconds` is null, or metadata load fell back empty:
  - Official in-contest submission: official participation (or null/absent compatibility fallback) and `creationTimeSeconds <= ratingUpdateTimeSeconds`.
  - `windowSource: "rating_update_cutoff"`; classification is approximate because the window has no lower bound and extends until rating publication.
  - `startAt` and `durationSeconds` are `null`.
- Submissions after the contest window with the same `contestId` are used to detect upsolves and populate problem timelines.
- Ignore submissions without both `contestId` and `problemIndex` for contest analysis.

### Submission and problem grouping

- Submissions are validated for duplicate-ID conflicts over full handle history, then deduplicated for exact duplicates and sorted by `(creationTimeSeconds, id)`.
- Only submissions with `contestId === targetContestId` belong to that contest.
- Group by `problemIdentity` (`${contestId}:${problemIndex}`).
- Include a problem in `problems[]` only when it has at least one in-contest submission.
- `firstAttemptAt` is the first in-contest submission for the problem; `lastAttemptAt` is the last submission tied to the contest/problem, including later attempts.
- `verdictCounts` include all submissions tied to the contest/problem; `wrongAttempts` counts only failed official in-contest submissions.
- `firstAcceptedAt` is the lifetime first accepted submission at any time, including pre-window or non-official acceptances; it is independent of status.
- `solveDurationSeconds` uses the first official accepted submission inside the contest window and is `null` unless `status` is `solved_in_contest`.

### Status and invariants

Define status from accepted submissions inside and after the window; do not derive it from `firstAcceptedAt`:

- `solved_in_contest`: at least one accepted official in-contest submission inside the contest window. With null/absent `participantType`, timestamp classification is used for compatibility.
- `upsolved`: no official accepted submission inside the window, and at least one accepted submission that is non-official or occurred after the contest window. A pre-window acceptance alone does not hide a later upsolve; any qualifying non-official or post-window acceptance counts even when `firstAcceptedAt` is earlier.
- `unsolved`: no official in-contest acceptance and no accepting submission that is non-official or after the window (including a pre-window-only acceptance with no later or non-official acceptance).

Additional invariants:

- `missedOpportunity = status !== "solved_in_contest"`.
- `solvedInContest = status === "solved_in_contest"`.
- `attemptedProblems = solvedProblems + missedOpportunityCount`.
- `missedOpportunityCount = upsolvedProblems + stillUnsolvedProblems`.
- `missedOpportunityCount = highPriorityMissedCount + mediumPriorityMissedCount`.
- `solvedProblems + upsolvedProblems + stillUnsolvedProblems = attemptedProblems`.

### Priority

- `high`: missed opportunity with a known problem rating `<= ratingBefore` (the user's pre-contest rating).
- `medium`: missed opportunity otherwise, including unrated problems (`rating === null`).
- `priority` is `null` for problems solved in contest.

### Ordering

- Rated contests list: `ratingUpdateTimeSeconds DESC, contestId DESC`.
- `problems[]`: problem index ascending (lexicographic, matching Codeforces indices such as `A`, `B`, `C1`, `C2`).
- `missedOpportunities[]`: priority `high` before `medium`, then problem index ascending.

## Caching

- Process-local in-memory cache, 15-minute TTL for handle data and metadata (stored independently; either can expire separately).
- Handle cache key: trimmed lowercase handle; value stores normalized rating changes and submissions. Any authenticated user querying the same public handle shares this key.
- Metadata cache key: single global key holding the contest metadata map from `contest.list`; last-known-good metadata is retained for reuse on non-malformed Codeforces errors.
- Expired entries are not served as fresh; the next access refreshes from Codeforces and purges expired handle entries on lookup (metadata retains its last-known-good value independently). Handle data has no stale-on-error reuse; a failed refresh returns the upstream error. Metadata retains its last-known-good value for reuse on non-malformed Codeforces errors.
- Single-flight per key: concurrent cache misses for the same key share one in-flight promise.
- Max 100 handle entries and max 200,000 cached submissions total across handles. Insertion-oldest handle entries are evicted until both bounds hold; inserting an existing key refreshes its insertion order.
- Max 4 pending handle loads. A distinct cold handle load that would exceed the cap fails fast with `503 CODEFORCES_BUSY`; waiters on an existing single-flight load do not start a new load.
- Cold handle-history loads have a 180-second end-to-end deadline; exceeding it returns `504 CODEFORCES_TIMEOUT`. Metadata loads use the same 180-second timeout and treat timeout as an other metadata Codeforces error (last-known-good reuse, else log and empty fallback). Fetch groups cancel sibling requests when one sibling fails. `user.status` pagination is capped at 10 pages (50,000 submissions) for contest loads; the dedicated contest gate caps queue depth and total wait.
- Caller cancellation is isolated from the shared loader: caller aborts cancel only that caller's wait; the shared loader continues with an internal abort controller/deadline so other waiters are unaffected.
- Use an injectable clock/fetcher in tests so TTL, bounds, timeout, and fallback behavior are deterministic.
- Cache is not shared across instances and does not survive process restart; no database changes in Phase 1.

## Error contract

All errors use the standard error envelope and validation details shape defined in [API_ENDPOINTS.md](API_ENDPOINTS.md) (`Error behavior`). `details` is omitted when it could expose secrets or account existence.

| Status | Code | When |
|---|---|---|
| 401 | `AUTH_REQUIRED` | No valid session |
| 422 | `VALIDATION_ERROR` | Invalid query/params/cursor; malformed query `handle` format or cursor validation failure |
| 422 | `CODEFORCES_HANDLE_REQUIRED` | No query `handle` and no saved profile handle |
| 422 | `CODEFORCES_INVALID_HANDLE` | A validated query or saved handle reaching Codeforces client validation fails the handle rule |
| 404 | `CODEFORCES_PROFILE_NOT_FOUND` | Codeforces does not know the handle (including HTTP 400 missing-profile responses from `user.*` methods) |
| 422 | `CODEFORCES_HISTORY_LIMIT_EXCEEDED` | User has more than 250,000 submissions (overflow probe at cap) |
| 404 | `CONTEST_NOT_FOUND` | `contestId` is not in the handle's rated contest history |
| 502 | `CONFLICTING_SUBMISSION_ID` | Full handle history contains differing normalized rows with the same submission ID |
| 502 | `CODEFORCES_UNAVAILABLE`, `CODEFORCES_HTTP_ERROR`, `CODEFORCES_INVALID_RESPONSE`, `CODEFORCES_RESPONSE_TOO_LARGE` | Upstream Codeforces failures; malformed `contest.list` metadata raises `CODEFORCES_INVALID_RESPONSE`; other metadata Codeforces errors reuse last-known-good metadata, else log and fall back empty |
| 503 | `CODEFORCES_BUSY` | Pending handle-load cap (4 distinct in-flight cold handle loads) is reached |
| 504 | `CODEFORCES_TIMEOUT` | 180-second cold handle-history load deadline exceeded (metadata timeouts use the metadata fallback) |
| 500 | `INTERNAL_ERROR` | Unexpected server failure, including non-Codeforces programming errors in metadata loading and uncategorized errors |
| 429 | `RATE_LIMITED` | Existing `analysis-read` rate limiter |

## Implementation phases

Ordered buildable phases with the complete file boundary. Each phase ends at a passing `npm run typecheck` and relevant tests.

1. **Codeforces adapter and normalization**
   - Modify `src/modules/codeforces/schemas.ts` for nullable rating `rank`, `contest.list` metadata schema, and preserved `author.participantType`.
   - Modify `src/modules/codeforces/normalizer.ts` for `rank`, retained `ratingUpdateTimeSeconds`, normalized contest metadata, normalized submission `participantType`, and verdict mapping.
   - Modify `src/modules/codeforces/codeforces.client.ts` for `getContestList` and handle validation.
   - Modify `src/modules/codeforces/codeforces.request.ts` to map HTTP 400 missing-profile responses from all `user.*` methods to `404 CODEFORCES_PROFILE_NOT_FOUND`.
   - Modify `src/modules/analysis/engine/analysis.types.ts` and `src/modules/analysis/engine/profile-statistics.ts` so `ratingProgression` omits `rank` and `ratingUpdateTimeSeconds` and the existing report shape is preserved.
   - Update `src/tests/unit/analysis-engine.test.ts`, `src/tests/unit/analysis-engine.property.test.ts`, `src/tests/unit/codeforces-client.test.ts`, `src/tests/unit/codeforces-normalizer.test.ts`, `src/tests/unit/codeforces-profile-normalizer.test.ts`, and `src/tests/unit/codeforces-schema.test.ts`.
2. **Deterministic analyzer, cache, and service**
   - Create `src/modules/contests/contest.analysis.types.ts` for response/domain types and schemas.
   - Create `src/modules/contests/contest.analysis.ts` for the pure participant-aware analyzer, status/invariant rules, and cursor-compatible summaries.
   - Create `src/modules/contests/contest-cache.ts` for TTL cache, 100-handle/200,000-submission bounds, insertion-oldest eviction, max 4 pending handle loads, per-key single-flight, 180-second deadline, and cancel-isolated shared loaders.
   - Create `src/modules/contests/contest.service.ts` for handle resolution, Codeforces orchestration, metadata last-known-good/fallback policy, pagination, conflict mapping, and detail lookup.
   - Create `src/tests/unit/contest-analysis.test.ts`, `src/tests/unit/contest-cache.test.ts`, and `src/tests/unit/contest-service.test.ts`.
3. **HTTP boundary and wiring**
   - Create `src/modules/contests/contests.validation.ts` for strict query/param Zod schemas and the cursor codec.
   - Create `src/modules/contests/contests.controller.ts` for HTTP-only request/response handling and request abort propagation.
   - Create `src/modules/contests/contests.routes.ts` for `createContestsRouter`, `authenticate`, and `analysis-read` middleware.
   - Modify `src/app.ts` to mount optional `contestsRouter` at `/api/v1/contests`.
   - Modify `src/server.ts` to instantiate the contest `CodeforcesHttpClient` with its own bounded gate, `ContestCache`, `ContestService`, and router; analysis, training, problemset, and contest traffic each use separate clients/gates.
   - Create `src/tests/integration/contests-routes.test.ts`.
4. **Documentation and verification**
   - Create `docs/CONTEST_PERFORMANCE_ANALYSIS.md`.
   - Update `docs/API_ENDPOINTS.md`, `docs/ROUTES.md`, `docs/ARCHITECTURE.md`, `docs/ANALYSIS_DATA_CONTRACT.md`, `docs/openapi.json`, `README.md`, and `TODO.md`.
   - Run quality gates and the manual live smoke described below.

No schema changes: `docs/DATABASE_SCHEMA.md` and existing SQL migrations are unchanged; no migration is added. `src/modules/analysis/engine/problem-index.ts` is reused for duplicate-conflict rules without API change.

## Tests and verification

Unit tests:

- Exact metadata window and `rating_update_cutoff` fallback; inclusive boundaries and `windowSource`.
- Participant types: `CONTESTANT` official solve; `PRACTICE`, `VIRTUAL`, `OUT_OF_COMPETITION` non-official acceptance classifies as `upsolved`; null/absent `participantType` uses timestamp classification approximation; practice acceptance after contest end but before rating update is not `solved_in_contest`.
- Pre-window acceptance with a later post-window acceptance -> `upsolved`; pre-window acceptance with no later/non-official acceptance -> `unsolved`; `firstAcceptedAt` remains lifetime first accepted.
- Invariants: `attempted = solved + missed`, `missed = upsolved + unsolved`, priority counts sum to missed, and array cardinalities match summary counts.
- Wrong-attempt counts, verdict counts, attempt timestamps, solve duration average/median, and unjudged verdict handling.
- Duplicate submission IDs: exact duplicates dedupe; same-contest conflict and cross-contest conflict return `502 CONFLICTING_SUBMISSION_ID`; validation runs over full handle history before contest filtering/pagination.
- Deterministic ordering for problems and missed opportunities.
- Cursor encode/decode exact value for `2023-09-28T15:35:00.000Z` / `contestId: 1900` (`eyJyYXRpbmdVcGRhdGVUaW1lU2Vjb25kcyI6MTY5NTkxNTMwMCwiY29udGVzdElkIjoxOTAwfQ`), malformed/non-canonical/oversized/schema-invalid rejection, and newest-first pagination.
- Cache hit/miss, TTL expiry and refresh, metadata independent expiry, per-key single-flight, insertion-oldest eviction at 100 handles, 200,000 cached-submission total cap, max 4 pending handle loads -> `503 CODEFORCES_BUSY`, 180-second deadline -> `504 CODEFORCES_TIMEOUT`, and caller cancellation isolated from shared loader.
- Metadata policy: malformed `CODEFORCES_INVALID_RESPONSE` fails `502`; transient Codeforces error reuses last-known-good metadata; no last-known-good logs and uses empty fallback (`rating_update_cutoff`); non-Codeforces programming error fails `500 INTERNAL_ERROR`.
- Handle resolution: public query override, saved profile fallback, missing handle -> `CODEFORCES_HANDLE_REQUIRED`, malformed query handle -> `VALIDATION_ERROR` at route validation, and validated/saved invalid handle -> `CODEFORCES_INVALID_HANDLE`.
- Normalization: nullable rating `rank` and `ratingUpdateTimeSeconds`, `contest.list` metadata, `participantType` preservation, verdict mapping (`OK`/other recognized/null), and analysis engine output `ratingProgression` omits `rank` and `ratingUpdateTimeSeconds`.
- HTTP 400 missing-profile mapping to `404 CODEFORCES_PROFILE_NOT_FOUND` for all `user.*` methods.
- Empty contest history, zero submissions in a contest, unjudged submissions, and detail `404 CONTEST_NOT_FOUND` for unrated/unknown contest.

Integration tests:

- `src/tests/integration/contests-routes.test.ts` mocks `ContestService`. It owns route-layer checks: auth `401`, query/param validation including malformed query handle `422 VALIDATION_ERROR`, success envelope forwarding for list/detail, optional handle forwarding, and mocked domain errors rendered through the standard error envelope (`404 CONTEST_NOT_FOUND`, `422 CODEFORCES_HANDLE_REQUIRED`).
- Service/unit tests own real Codeforces error mapping (`CODEFORCES_PROFILE_NOT_FOUND`, upstream `502` errors, `CONFLICTING_SUBMISSION_ID`, `CODEFORCES_BUSY`, `CODEFORCES_TIMEOUT`, `CODEFORCES_INVALID_HANDLE`, `CODEFORCES_HISTORY_LIMIT_EXCEEDED`), saved-handle fallback, metadata policy, and cache behavior.
- Rate-limit middleware tests/configuration own `429 RATE_LIMITED` and `Retry-After`; route integration asserts the envelope if limiter is exercised.
- Envelope compatibility checks assert `{"data": ...}` and `{"error": {"code": ..., "message": ...}}` shapes.

Quality gates:

```sh
npm run typecheck
npm test
npm run test:unit
npm run build
node -e "JSON.parse(require('fs').readFileSync('docs/openapi.json','utf8'))"
```

### Live smoke check (manual)

Recorded as an informal manual check on 2026-12-17 on the current working tree with review fixes, on Linux with Node.js `v24.23.0` and npm `11.21.3`; it is not part of `npm test`.

- Used the real `CodeforcesHttpClient` and `ContestService` with public handle `tourist` to fetch list and detail.
- Asserted rating arithmetic, missed-opportunity totals, detail problem identities, and cache replay equality.
- Observed: `{"listedContests":3,"detailContestId":2279,"windowSource":"contest_metadata","problems":5,"cacheReplayMatched":true}`.
- Requested unknown handle `pr2_missing_987654321` through `getUserInfo`, `getUserRating`, and `getUserStatus`; all returned `404 CODEFORCES_PROFILE_NOT_FOUND`.
- To reproduce manually, run a similar script against the configured server/client, assert the same fields, and compare repeated list/detail calls for cache replay; the original script was outside the repository and is not a checked-in fixture.

## Phase 1 completion checklist

- [x] Extend Codeforces schemas/normalizer/client/request for contest metadata, rating `rank`, participant type, and HTTP 400 profile mapping.
- [x] Implement deterministic participant-aware contest analysis module with pure functions and invariants.
- [x] Implement 15-minute in-memory cache with TTL, bounds, pending cap, single-flight, deadline, and cancellation isolation.
- [x] Implement list and detail service/controller/validation/routes with handle authorization and duplicate-conflict mapping.
- [x] Wire `/api/v1/contests` in `app.ts` and `server.ts` with shared Codeforces client/request gate.
- [x] Add unit and route integration tests plus analysis-report compatibility coverage.
- [x] Run typecheck, tests, build, OpenAPI parse, and manual live smoke.
- [x] Update API, routes, architecture, analysis contract, OpenAPI, README, and TODO docs.

## Implementation notes and verification

Current changed file inventory:

- Contest module: `src/modules/contests/contest.analysis.ts`, `src/modules/contests/contest.analysis.types.ts`, `src/modules/contests/contest-cache.ts`, `src/modules/contests/contest.service.ts`, `src/modules/contests/contests.controller.ts`, `src/modules/contests/contests.routes.ts`, `src/modules/contests/contests.validation.ts`.
- Codeforces adapter: `src/modules/codeforces/schemas.ts`, `src/modules/codeforces/normalizer.ts`, `src/modules/codeforces/codeforces.client.ts`, `src/modules/codeforces/codeforces.request.ts`.
- Analysis compatibility: `src/modules/analysis/engine/analysis.types.ts`, `src/modules/analysis/engine/profile-statistics.ts`.
- Wiring: `src/app.ts`, `src/server.ts`.
- Tests: new `src/tests/unit/contest-analysis.test.ts`, `src/tests/unit/contest-cache.test.ts`, `src/tests/unit/contest-service.test.ts`, `src/tests/integration/contests-routes.test.ts`; updated `src/tests/unit/analysis-engine.test.ts`, `src/tests/unit/analysis-engine.property.test.ts`, `src/tests/unit/codeforces-client.test.ts`, `src/tests/unit/codeforces-normalizer.test.ts`, `src/tests/unit/codeforces-profile-normalizer.test.ts`, `src/tests/unit/codeforces-schema.test.ts`.
- Docs: `docs/CONTEST_PERFORMANCE_ANALYSIS.md`, `docs/API_ENDPOINTS.md`, `docs/ROUTES.md`, `docs/ARCHITECTURE.md`, `docs/ANALYSIS_DATA_CONTRACT.md`, `docs/openapi.json`, `README.md`, `TODO.md`.
- No schema change: `docs/DATABASE_SCHEMA.md` and database migrations are unchanged.

Verification evidence recorded for the implementation:

- `npm run typecheck` — pass.
- `npm test -- --runInBand` — pass: **44 suites, 183 tests** (working tree with review fixes; includes unit tests for analysis rules/cache/service, HTTP integration tests for contest routes, participant types, pre-window acceptance, duplicate conflicts, metadata policy, bounds/pending cap, timeout/cancellation, and HTTP 400 mapping).
- `npm run build` — pass.
- `docs/openapi.json` — parses successfully and includes both contest endpoints, `windowSource` enum schemas, and documented error responses (`404` list, `429` both, `500`/`502`/`503`/`504`).
- Focused contest tests with coverage (initial implementation before added review-fix cases) — pass: **4 suites, 17 tests; 96.17% statements, 83.33% branches, 100% functions** across `src/modules/contests`; review-fix cases are included in the full 183-test run above.
- Manual live smoke — passed as recorded above (list, detail with exact metadata, cache replay equality, and unknown-handle `404 CODEFORCES_PROFILE_NOT_FOUND`).
- Review-fix verification ran on the current working tree with typecheck, full tests, build, and OpenAPI parse above.

## Out of scope for Phase 1

- Frontend `/contests` page and navigation.
- Persisting contest analysis or contest cache in PostgreSQL.
- AI-generated contest summaries or recommendations.
- Unrated contests, gym contests, contest problem names, full standings/rank inference.
- Full submission timelines per problem.
- Public/shareable contest analysis and export.
- Multi-instance/distributed cache.
