# New Contest Analysis Features

Summary of contest-analysis capabilities added on PR #2 (`feat/contest-performance-analysis`).

## API endpoints

- `GET /api/v1/contests` — authenticated, cursor-paginated list of rated contests newest first.
- `GET /api/v1/contests/:contestId` — authenticated deterministic analysis for one rated contest.

Both endpoints accept an optional `handle` query override and fall back to the user's saved `codeforcesHandle`.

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
