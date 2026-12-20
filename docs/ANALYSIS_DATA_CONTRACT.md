# Analysis data contract

This is the canonical versioned contract for `analyses.full_content` and the response returned by `GET /api/v1/analyses/:analysisId`. Strict Zod schemas for the deterministic report and assembled `AnalysisReportV1` are implemented under `src/modules/analysis/engine/schemas/`. All listed properties are required unless explicitly nullable; arrays may be empty. Numbers are finite, non-negative unless a signed rating change or explicitly signed difference is stated.

## Top-level JSON

```text
AnalysisReportV1 {
  schemaVersion: "1.0.0",
  metadata: ReportMetadata,
  profile: CodeforcesProfile,
  activityMetrics: ActivityMetrics,
  performanceMetrics: PerformanceMetrics,
  topicStatistics: TopicStatistic[],
  difficultyStatistics: DifficultyStatistic[],
  consistencyMetrics: ConsistencyMetrics,
  languageStatistics: LanguageStatistic[],
  ratingProgression: RatingPoint[],
  strengths: EvidenceSignal[],
  weaknesses: EvidenceSignal[],
  topicStrengthMap?: TopicStrengthEntry[],
  recommendedProblems?: RecommendedProblem[],
  interpretations: AIInterpretations
}
```

Unknown keys are rejected (`z.strictObject` / strict objects). Dates are RFC 3339 UTC strings. Counts are safe integers >= 0. Ratios are finite numbers in `[0, 1]`, or `null` when their denominator is zero. `topicStrengthMap` and `recommendedProblems` are optional for backward compatibility with legacy stored reports; new analyses always emit `topicStrengthMap` and emit `recommendedProblems` (empty array when catalog/recommendation generation is unavailable).

## Fields

- `metadata`: `analysisId` UUID; `generatedAt` UTC timestamp; `analysisWindow: {startAt: timestamp|null, endAt: timestamp|null}`; `source: {provider:"codeforces", handle:string, submissionsFetched:integer, ratingChangesFetched:integer}`; `metricVersion:"1.0.0"`; optional `selection` present **only** when the analysis is scoped; `ai:{provider:"google-genai", model:string, promptVersion:"1.1.0"}`. Legacy/full-history reports omit `metadata.selection` entirely. `schemaVersion` and `metricVersion` remain `"1.0.0"` for scoped reports.
- `selection` (optional `metadata.selection`): either `{contestIds: number[]}` (sorted ascending unique positive safe ints, 1–100) or `{dateRange:{from:"YYYY-MM-DD",to:"YYYY-MM-DD"}}` (real UTC calendar dates, `from <= to`, inclusive whole UTC days; no future-date or span restriction); same normalized shape persisted in `analyses.selection` and exposed on owned analysis history/get/status responses. Full history stores `null` and omits `metadata.selection`.
- `profile`: `handle`; `rank`, `maxRank` (string|null); `rating`, `maxRating`, `contribution` (finite number|null); `friendOfCount`, `registrationTimeSeconds` (integer|null). Profile values come from the validated Codeforces user-info response.
- `activityMetrics`: `submissionCount`, `acceptedSubmissionCount`, `failedSubmissionCount`, `unjudgedSubmissionCount`, `nonAcceptedSubmissionCount`, `uniqueProblemsAttempted`, `uniqueProblemsSolved`, `activeDays`, `observedDays` (non-negative integer); `submissionAcceptanceRate`, `uniqueProblemSolveRate` (ratio|null).
- `performanceMetrics`: `averageAcceptedAttemptsPerSolvedProblem`, `medianAcceptedAttemptsPerSolvedProblem` (finite number|null); `averageSolveDurationSeconds` (finite number|null); `contestCount` (integer).
- `topicStatistics[]`: `tag`; `submissionCount`, `acceptedSubmissionCount`, `uniqueProblemsAttempted`, `uniqueProblemsSolved` (integer); `solveRate` (ratio|null).
- `difficultyStatistics[]`: `label`; `minRating` (integer|null); `maxRatingExclusive` (integer|null); `isUnrated` (boolean); `attemptedProblems`, `solvedProblems` (integer); `solveRate` (ratio|null).
- `consistencyMetrics`: `activeDays`, `observedDays`, `longestActiveStreakDays` (integer); `activeDayRatio`, `averageSubmissionsPerActiveDay`, `medianDaysBetweenActiveDays` (finite number|null).
- `languageStatistics[]`: `language`; `submissionCount`, `acceptedSubmissionCount`, `uniqueProblemsSolved` (integer); `submissionAcceptanceRate` (ratio|null).
- `ratingProgression[]`: `contestId` (integer); `contestName`; `date` UTC timestamp; `ratingBefore`, `ratingAfter` (integer); `change` (signed integer).
- `strengths[]`, `weaknesses[]`: `tag`; `classification` respectively `"relative_strength"` or `"growth_area"`; `evidence:{attemptedProblems:integer, topicSolveRate:ratio, overallSolveRate:ratio|null, differenceFromOverall:number|null}`. No AI-generated numeric score is included.
- `topicStrengthMap[]` (optional, legacy compatibility): `tag`; `state` (`"strong"|"improving"|"weak"`); `solveRate` (ratio|null); `attemptedProblems`, `solvedProblems` (integer); `recentAcceptanceRate`, `earlierAcceptanceRate` (ratio|null); `recentSubmissionCount` (integer); `trendDelta` (number|null, fraction difference in `[-1,1]`). Sorted by state order `strong|improving|weak` then tag code-point ascending. State priority: `weakness` signal wins over strong; `strong` only when tag is not a weakness AND (has a strength signal OR has >=5 attempted problems with solve rate >=0.6); otherwise `improving` when recent/earlier acceptance-rate delta >=0.1 (with float epsilon) and `recentSubmissionCount >=3`; otherwise `weak`. Every topicStatistics tag has exactly one entry; schema validates states/order/completeness.
- `recommendedProblems[]` (optional, legacy compatibility): `{contestId: positive integer, problemIndex, problemIdentity, title, rating: positive integer|null, tags: string[] (max 20), reason: string (<=300 chars), url: URL}`, max 6 entries. Deterministic Codeforces problem recommendations from cached `problemset.problems` (24h in-memory single-flight cache with short failure backoff) and user submissions: solved problems excluded using the full fetched user history (even for scoped analyses), weak tags preferred (fallback lowest topic solve rates with >=2 attempts), rating band around current/max rating widened deterministically, then weak-tag filter relaxed if still fewer than 5 candidates; ranked by weak-tag overlap (precomputed), rating proximity, solved count, contest id, index. Each reason cites matched weak tag(s) with solve rate/attempted count and rating context while preserving the rating clause; reason basis distinguishes current rating/max rating/starting rating. No extra AI call; recommendation fetch runs concurrently with AI sections and failures log a warning + store empty array without failing analysis; failures back off briefly before retrying.

`interpretations` contains five separately generated, validated sections:

```json
{
  "performance":{"summary":"...","observations":[{"metricPath":"activityMetrics.submissionAcceptanceRate","observation":"..."}]},
  "topics":{"summary":"...","insights":[{"tag":"dp","classification":"strength","explanation":"..."}]},
  "difficulty":{"summary":"...","insights":[{"bucket":"1400-1599","classification":"growth_area","explanation":"..."}]},
  "consistency":{"summary":"...","observations":[{"metricPath":"consistencyMetrics.activeDayRatio","observation":"..."}]},
  "recommendations":{"items":[{"title":"...","action":"...","rationale":"...","priority":"medium","evidenceMetricPaths":["topicStatistics[dp].solveRate"]}]}
}
```

The exact per-section constraints and output schemas are in [AI_PROMPTS_AND_OUTPUTS.md](AI_PROMPTS_AND_OUTPUTS.md). AI free text follows a plain-text contract: single-line strings with no `<`, C0/C1 control characters, bidi control characters, or Markdown/HTML; legacy stored reports are stripped on read and Markdown/PDF exports escape Markdown/HTML/pipes/newlines. Topic and difficulty insights must be unique per tag/bucket; recommendation `evidenceMetricPaths` are 1–5 unique allowlisted paths. AI text is bounded, non-empty, and has no authority to alter deterministic values. `metadata.ai` records one provider/model for the whole report: when a primary provider fails mid-run, fallback discards earlier primary sections (and checkpoint) and re-runs all sections so provenance matches the fallback provider/model. If server AI quota is exhausted (`AI_USER_BUDGET_EXCEEDED` or `AI_BUDGET_EXCEEDED`, including on the server-Gemini fallback), the report still completes with deterministic interpretations and `metadata.ai` `{provider: "deterministic", model: "deterministic-fallback", promptVersion: "1.1.0"}`.

## Metric definitions

### Submission-level versus unique-problem-level

Each valid Codeforces submission is one submission-level observation. Resubmissions, verdicts, and language changes remain separate for submission counts and acceptance rates. A problem identity is the tuple `(contestId, index)`; submissions without both values are excluded from problem-level metrics and counted only where the source row otherwise validates.

- `submissionCount`: all returned submissions with usable IDs/timestamps; includes repeated attempts and all verdicts.
- `acceptedSubmissionCount`: rows whose verdict is exactly `OK`.
- `failedSubmissionCount`: rows with a recognized, non-null verdict other than `OK`.
- `unjudgedSubmissionCount`: rows whose verdict is null (for example, still being judged).
- `nonAcceptedSubmissionCount = failedSubmissionCount + unjudgedSubmissionCount = submissionCount - acceptedSubmissionCount`.
- `submissionCount = acceptedSubmissionCount + failedSubmissionCount + unjudgedSubmissionCount`.
- `submissionAcceptanceRate = acceptedSubmissionCount / submissionCount`; `null` at zero submissions.
- `uniqueProblemsAttempted`: distinct problem identities among included submissions.
- `uniqueProblemsSolved`: distinct attempted problem identities with at least one `OK` submission.
- `uniqueProblemSolveRate = uniqueProblemsSolved / uniqueProblemsAttempted`; `null` at zero attempted problems.

`topicStatistics.submissionCount` counts every submission for a problem tagged with that tag. A multi-tagged problem contributes to every listed tag. `acceptedSubmissionCount` likewise counts accepted submission rows by tag. Problem counts are distinct within each tag; a problem with multiple tags contributes once to each tag. Language counts are submission-level; `uniqueProblemsSolved` is distinct by problem identity within that language.

### Performance

For each solved problem, sort its user's submissions by `(creationTimeSeconds, submissionId)` and count through the first `OK` row inclusive. The average and median of those counts are the accepted-attempt metrics; both are `null` if no problem was solved. `averageSolveDurationSeconds` is the mean of `first OK time - first observed attempt time` per solved problem, in seconds; it can be `0`; it is `null` with no solved problems. `contestCount` is the number of rating-change entries.

### Difficulty

Buckets are fixed 200-point bands: `<800`, `800-999`, `1000-1199`, continuing in 200-point increments through `3400-3599`, plus `3600+`; include only buckets with at least one attempted problem. `unrated` is a separate bucket for attempted problems with no integer problem rating. Labels are stable strings; `minRating` is the inclusive lower bound (null for `<800` and `unrated`), `maxRatingExclusive` is the exclusive upper bound (null for `<800`, `3600+`, and `unrated`), and `isUnrated` is true only for `unrated`. A problem with inconsistent source ratings uses the first valid normalized rating for its identity. Solved/attempted are distinct problem counts; `solveRate = solvedProblems / attemptedProblems`.

### Activity and consistency

All dates use UTC. `metadata.analysisWindow` is the timestamp range of included submissions only; both bounds are null when there are no submissions, even if the account has rating changes. `activeDays` is the number of distinct UTC calendar days with at least one included submission. `observedDays` is the inclusive UTC day span from the earliest to latest included submission; both are zero when there are no submissions. `activeDayRatio = activeDays / observedDays` or `null` when `observedDays` is zero. `longestActiveStreakDays` is the longest run of consecutive active UTC dates. `averageSubmissionsPerActiveDay = submissionCount / activeDays`, or `null` with no active days. `medianDaysBetweenActiveDays` is the median of day gaps between sorted active dates; it is `null` with fewer than two active days.

### Strength, weakness, and topic strength signals

Compute the overall unique-problem solve rate and each tag's unique-problem solve rate. Require at least **5** attempted distinct problems for a tag. A tag is a strength when its rate is at least **0.15** above the non-null overall rate; it is a weakness when at least **0.15** below it. Emit no signal for insufficient samples or when the overall rate is null. Signals are sorted by tag ascending for stable output. These are relative descriptive flags, not population rankings or skill scores. `topicStrengthMap` separately classifies every topic with three states (strong/improving/weak) using the rules above; per-tag submissions are bucketed in one chronological pass, `trendDelta` compares acceptance rate across chronological halves of that tag's submissions and is `null` when either half is empty, and `recentSubmissionCount` is the recent half size.

### Recommended problems

During analysis, after deterministic metrics are computed, the backend may fetch the Codeforces problemset through `problemset.problems` (cached in process memory for 24 hours, single-flight, 30-second load timeout; failures/timeouts are cached for a short 60-second backoff before retrying). The selector excludes problem identities solved anywhere in the full fetched user history (including outside a scoped selection), prefers weak tags (falling back to lowest-rate tags with at least two attempted problems), targets a rating band around the profile's current (or max) rating, widens deterministically and relaxes the tag filter when fewer than five candidates exist, and returns up to six deterministic items with stable reasons and Codeforces URLs. Recommendation loading starts alongside deterministic metrics and runs concurrently with AI section generation; failures log a warning and produce an empty array without failing the analysis. Old stored reports without the field remain valid.

## Contest performance analysis

Contest performance is a separate deterministic, participant-aware response contract exposed by `GET /api/v1/contests` and `GET /api/v1/contests/:contestId`; it does not alter `AnalysisReportV1` or `analyses.full_content` (the existing `ratingProgression` still omits `rank` and `ratingUpdateTimeSeconds`). It uses rated contests from `user.rating` plus normalized submissions, with no AI sections, no database persistence, and no schema changes. Full field definitions, ordering, window rules, priority rules, conflict errors, cache bounds/timeout/cancel behavior, and examples are in [CONTEST_PERFORMANCE_ANALYSIS.md](CONTEST_PERFORMANCE_ANALYSIS.md); HTTP contracts are in [API_ENDPOINTS.md](API_ENDPOINTS.md) and [ROUTES.md](ROUTES.md). In summary: each contest reports rating before/after/change/rank, `windowSource` (`contest_metadata` exact or `rating_update_cutoff` approximate), attempted/solved/upsolved/still-unsolved counts, submission/acceptance metrics with unrounded ratios in `[0, 1]`, solve durations, per-problem summaries, and priority-ordered missed opportunities (`high` when problem rating `<=` pre-contest rating, otherwise `medium`). Submissions preserve `author.participantType`: only `CONTESTANT` is official; `PRACTICE`, `VIRTUAL`, and `OUT_OF_COMPETITION` are non-official; null/absent falls back to timestamp classification and is approximate. Status is `solved_in_contest` for an official accepted in-contest submission, otherwise `upsolved` if any accepted submission is non-official or after the window, otherwise `unsolved`; `firstAcceptedAt` remains lifetime first accepted and `missedOpportunity = status !== "solved_in_contest"`. Duplicate submission IDs are validated over the full handle history before contest filtering: exact duplicates dedupe and conflicting rows return `502 CONFLICTING_SUBMISSION_ID`. Handle overrides use public Codeforces data and share cached normalized history by trimmed lowercase handle.

## Selection semantics

A scoped analysis (`POST /api/v1/analyses` with optional strict `selection`) fetches the full Codeforces history internally, then filters submissions by `creationTimeSeconds` and rating changes by `ratingUpdateTimeSeconds`; `contestIds` filters both submission and rating-change records by contest id. Date ranges are inclusive whole UTC calendar days. If zero submissions remain after filtering, the HTTP response is still `200` SSE: it emits `meta`, then a terminal `error` event with code `ANALYSIS_SELECTION_EMPTY` (`retryable:false`, `stage:"analysis_failed"`), persists the analysis row as `failed` with that `error_code`, and runs no AI section. Deterministic metrics, `metadata.analysisWindow`, `metadata.source` counts, and AI sections are computed from the filtered history; scoped runs reuse the existing AI sections and budget. Retry preserves the original selection (any retry-body selection is ignored), and idempotency replay returns the original analysis regardless of changed payload. Legacy reports without `metadata.selection` remain valid under the same `schemaVersion`/`metricVersion` `"1.0.0"`.

## Comparison semantics

`GET /api/v1/analyses/compare?baseId=<uuid>&targetId=<uuid>` compares two completed owned analyses deterministically (no AI, cache, or PDF). Both must be owned by the caller, completed, same user, same Codeforces handle case-insensitively, and same `schemaVersion`/`metricVersion`; selections and dates may differ and no chronological order is required. Errors: `404 NOT_FOUND` (missing/not owned), `409 ANALYSIS_NOT_COMPLETED`, `422 VALIDATION_ERROR` (invalid query or identical IDs), `422 COMPARE_HANDLE_MISMATCH`, `422 COMPARE_INCOMPATIBLE`.

- Response `data` contains `base` and `target` summaries `{analysisId, codeforcesUsername, createdAt, selection, schemaVersion, metricVersion}`.
- `scalar.activityMetrics`, `scalar.performanceMetrics`, and `scalar.consistencyMetrics` contain one entry per deterministic metric key: `{base, target, delta, direction}`. `delta = target - base`, or `null` when either side is null; `direction` is only `up | down | same | unknown` (`unknown` when either value is null).
- `collections.topicStatistics`, `collections.difficultyStatistics`, `collections.languageStatistics`, and `collections.ratingProgression` use the union of collection keys sorted deterministically; each item is `{key, base, target, status}` where `base`/`target` is the matching report item or `null`, and `status` is `added | removed | changed | unchanged` (`added` when absent in base, `removed` when absent in target, `changed` when present in both with differing values, `unchanged` when equal).
- Comparison output is not persisted and does not modify `AnalysisReportV1`; legacy reports work (their summary `selection` is `null`).

## Nullability, ordering, and edge cases

- Empty Codeforces history is valid: counts are zero, rates/averages/medians that have no denominator/sample are null, arrays are empty, and analysis-window bounds are null.
- Duplicate submissions are deduplicated by Codeforces submission ID before counting. Conflicting duplicate IDs invalidate the upstream response rather than selecting arbitrary data. Unknown verdict strings invalidate the upstream response; null verdicts are unjudged, not failed.
- Sort topic/language/difficulty arrays by stable key ascending; sort rating changes by contest start time then contest ID. Preserve signed rating changes.
- Reject NaN, infinity, negative counts, ratios outside `[0,1]`, invalid dates, impossible null combinations, and report/profile handle mismatch.
- `acceptedSubmissionCount + failedSubmissionCount + unjudgedSubmissionCount = submissionCount`; `nonAcceptedSubmissionCount = failedSubmissionCount + unjudgedSubmissionCount`; `solvedProblems <= attemptedProblems`; `activeDays <= observedDays`; progression change must equal `ratingAfter - ratingBefore`.
- `analysisWindow.startAt <= analysisWindow.endAt` when both are non-null. No partial data is represented as a successful report.

## Zod rules

Use strict objects and explicit schemas for each nested object and enum. Apply `.int().nonnegative()` to counts, `.finite()` to numeric measurements, and `.min(0).max(1)` to rates. Apply `.datetime({offset:true})` to timestamps and UUID validation to `analysisId`. Cross-field invariants listed above must use `superRefine`; TypeScript types should be inferred from the schemas. Schemas validate both assembled reports and data read from persisted JSONB.
