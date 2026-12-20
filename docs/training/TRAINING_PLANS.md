# Training plans

Backend contract for the weekly training loop (issues #53, #54, #55, #58, #59, #64, #65, #76, #98).

## Plan response additions and rules

- `TrainingPlanItem.origin` is one of `missed_contest`, `attempted_unsolved`, `weak_tag`.
- Selector seeds in priority order:
  1. `missed_contest` high-priority missed-opportunity contest problems (reason prefixed `Missed contest problem (high priority):`), using the analysis rating progression `ratingBefore` + submissions (or explicit `missedOpportunities` input); unrated missed problems are included.
  2. `missed_contest` remaining contest problems (reason prefixed `Missed contest problem:`).
  3. `attempted_unsolved`: other unsolved attempted problems (reason prefixed `Attempted but unsolved:`).
  4. `weak_tag`: weak-tag/rating-band fillers only fill remaining slots (reason prefixed `Weak-tag practice:`).
- When the report has no rating, fallback target rating uses the lowest-solve-rate difficulty bucket with at least 3 attempted problems (tie-break by higher attempted weight), capped at the highest rating among accepted submissions, else 1200.
- `summary` is single-line plain text (control chars/markdown emphasis/backticks normalized, whitespace collapsed, max 1000 chars).

## Lifecycle and rollover

- `GET /training/plan` archives an active plan whose `weekStart` is before the current UTC Monday, then returns `plan: null` and refreshed history.
- `POST /training/plan/next-week` is the one-click next-week rollover (same auth/CSRF, `training-plan-write` rate limit, strict empty body/query, response shape, and errors as regenerate): archives the active plan and generates a fresh current-week plan from the latest matching completed analysis. Auto-generate after analysis completion remains active.
- `PATCH /training/items/:itemId` accepts `done | skipped | pending`; first `completedAt` is preserved across done -> skipped/pending -> done.
- Active plan carries over done/skipped/pending item state and timestamps for matching problem identities on regeneration.
- Validation: training read/write routes use strict empty query (`{}`); `regenerate` and `sync` use strict empty JSON body; extra keys return `422 VALIDATION_ERROR`.

## Generation durability and single-flight

- Analysis completion enqueues a `training_generation_jobs` marker before auto generation; jobs are drained on the next request/cron and server timer, retried with exponential backoff (max 3 attempts), and completed when the plan is generated, skipped due to handle mismatch, or insufficient candidates.
- Cross-instance generation single-flight uses `training_generation_leases` (150s token lease) with local in-flight guard. A busy lease returns `409 TRAINING_GENERATION_IN_PROGRESS` for manual regenerate and skips/reschedules auto jobs.
- Manual regenerate uses the repository source-recency guard (`allowSameAnalysis`) so an older analysis cannot overwrite a plan built from a newer one.
- If the locked user row disappears during `createActivePlan`, return `404 NOT_FOUND`; FK violation `23503` maps to `422 TRAINING_ANALYSIS_REQUIRED`.

## Sync

- `POST /training/plan/sync` has dedicated rate category `training-sync-write` (10/hour/user, 20/hour/IP).
- Concurrent sync requests per user are deduped; client disconnect aborts the Codeforces fetch; a successful sync within 30 seconds is a cooldown no-op.

## Retention, digest, and ops

- Cleanup deletes archived `training_plans` older than 180 days (items cascade), `training_weekly_digests` older than 30 days, and unverified users older than 48 hours; all cleanup deletes are batched/auto-committed chunks.
- `listCompletedWeeks` is bounded to the recent 104 weeks; supporting indexes live in migration `022_training_loop_security.sql`.
- Weekly digest: `enqueueWeeklyTrainingDigests` runs from `/api/cron/recover` and server background timer, selects verified active users with `notifications.weeklySummary` enabled (default true), inserts deduped `training_weekly_digests` markers and `mail_outbox` rows. Stale/no-active-plan digests prompt a new analysis. Delivery uses existing outbox retry.

## Migration runner

`CREATE INDEX CONCURRENTLY` (and other `CONCURRENTLY` index DDL) migrations run outside a transaction under a session-level advisory lock; keep such migration files idempotent (`IF NOT EXISTS`). Other migrations keep the single-transaction fast path. Pool configures `statement_timeout` (30s), `lock_timeout` (10s), and `idle_in_transaction_session_timeout` (60s).
