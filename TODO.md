# TODO

Feature backlog for the UpSolve AI Analyzer backend. Check an item only after code, tests, and docs are updated.

## Accounts

- [x] Two-factor authentication (email OTP) with challengeToken binding and Google redirect enforcement; migration 014
- [x] Display name, bio, structured links, avatar upload/remove
- [x] Live username availability + rename
- [x] Server-side preferences (theme, language, timezone, date format, defaults, notifications) + reset
- [x] Active sessions list + revoke one/others
- [x] Login/security audit log with IP/user-agent and cursor pagination
- [x] JSON + CSV account data export
- [x] Soft deactivate + local/Google reactivation
- [x] Change email with re-verification flow
- [x] Change password while logged in (current password required)
- [x] Delete account and revoke user sessions
- [x] List linked Google accounts
- [x] Unlink Google account (with local-password guard)
- [x] Set password for Google-only accounts
- [x] Resend verification cooldown

## Roles and access control (RBAC)

- [x] Global `user | admin | coach` role enum (default `user`) with fixed capabilities and immediate DB-backed `require-role` guard
- [x] Optional `INITIAL_ADMIN_EMAIL` bootstrap only while no active admin exists (`promoted`/`admin_exists` cached; `no_candidate` 30s cooldown + warning; startup and all `/api/v1` requests including `/api/v1/auth/csrf`), with `admin_bootstrapped` audit event (null actor, promoted target + snapshot); if an active admin exists or no matching eligible user exists, nothing changes
- [x] Unified last-active-admin protection on self delete/deactivate, role demotion, and admin deactivation (`409 LAST_ADMIN_REQUIRED`) locked by `pg_advisory_xact_lock(740001)`; unrelated admin mutations use row/transaction locks only
- [x] Admin user list/detail, role assignment/eligibility (same-role no-op before eligibility; admin demotion guard before eligibility; `422 ROLE_NOT_ELIGIBLE`), deactivate/reactivate (idempotent no-op, no audit) and session revocation (`admin` routes)
- [x] Admin coach-student link list/assign/unassign with eligibility checks (`422 COACH_LINK_NOT_ELIGIBLE`), persistent links, admin list `eligible` flag, and audit events (both target student)
- [x] Admin read-only analyses list/detail/status/visualizations/export (admins keep self-service analyses) and audit-events list with filters/canonical cursors; append-only audit rows include actor/target identity snapshots
- [x] Coach read-only active verified assigned-student list/profile and student analyses/status/visualizations/export; student-side misses hidden `404`, coach-side ineligibility `403` (missing user `401`); no email/deactivatedAt to coaches
- [x] `role` in login/publicUser/get-me/update/avatar-confirm/admin/coach responses and JSON/CSV exports; `GET /users/me` includes active `coachIds`; `GET /users/me/coaches` returns active assigned coach profiles without email/deactivatedAt
- [x] Migrations `009_rbac_roles.sql` and `010_rbac_audit_precision.sql`; documented admin/coach/API/database/security/architecture contracts and tests

## Analysis and history

- [x] Durable async analysis jobs (worker/queue)
- [x] Progress polling endpoint and explicit cancel endpoint
- [x] Retry failed analysis
- [x] Save default Codeforces handle on profile
- [x] Quick re-analyze saved handle
- [x] Cache Codeforces profile/submissions/rating data
- [x] Compare two analyses over time
- [x] Filter history by status and handle
- [x] Analysis time-window or contest-subset selection
- [x] Handle `>50k` submissions without failing full analysis
- [x] Topic strength map with strong/improving/weak states
- [x] Deterministic recommended problems with reasons (Codeforces problemset cache) (5,000-row pages, 500,000 safety cap, 180-second shared load deadline)
- [x] Bulk delete analyses
- [x] Migration `011_analysis_selection.sql` (`analyses.selection` JSONB), selection in report `metadata.selection`, owner-only deterministic compare and atomic bulk delete docs/contracts

## Contest performance

- [x] Public ICPC Gym contest reader (`GET /api/v1/contests/icpc`, Codeforces `contest.list?gym=true` filtered to `type === "ICPC"`, newest/future first capped at 50, 1-hour single-flight cache with failure backoff)
- [x] Rated contest list endpoint with rating-change tracking and cursor pagination
- [x] Deterministic participant-aware contest detail analysis (official `CONTESTANT` vs non-official types, attempted/solved/upsolved problems, solve durations, missed opportunities, `windowSource` fallback marker, conflicting duplicate ID `502`)
- [x] 15-minute in-memory cache for handle Codeforces data and contest metadata with bounds (100 handles / 200,000 submissions / 4 pending loads), single-flight, insertion-oldest eviction, 180-second deadline/timeout, cancel isolation, last-known-good metadata reuse, and rating-cutoff fallback; `ContestService` uses raw client + own cache while analysis cache is used only by `AnalysisPipeline`
- [x] No database schema changes (contest analysis recomputed from cached Codeforces data)

## Training plans

- [x] Milestone 1: deterministic weekly training plan selector (unsolved only, weak tags + current rating band, deterministic reasons/tie-break, 5–7 items; shared bounded problemset cache + 15-minute cached submissions; manual regenerate refetches submissions once via raw client; 120s timeout → `504 CODEFORCES_TIMEOUT`)
- [x] Migration `016_training_plans.sql`: `training_plans` (`summary text NOT NULL`, one active plan per user partial unique index) and `training_plan_items` (unique plan + problem identity)
- [x] Authenticated API: `GET /training/plan`, `POST /training/plan/regenerate`, `POST /training/plan/sync`, `PATCH /training/items/:itemId` (CSRF on writes, `analysis-read` for GET, `training-plan-write` 3/h user + 6/h IP for regenerate, `training-sync-write` 10/h user + 20/h IP for sync, `training-item-write` 60/h user + 120/h IP for item PATCH, per-user row lock on regenerate/item PATCH); `422 TRAINING_ANALYSIS_REQUIRED` when no completed analysis
- [x] Migration `017_training_sync.sql`: idempotent `training_plans.last_synced_at timestamptz`
- [x] Auto-create/replace active plan fire-and-forget after analysis completion (does not hold SSE open after `complete`; Vercel uses `waitUntil`; failure logged `analysis.training_plan_failed`, analysis unaffected); previous active plan archived, history retained
- [x] Plan summary reuses report AI recommendation interpretations with deterministic fallback (no new AI call); `completionRatio` and weekly streak stats (UTC Monday buckets from `training_plan_items.completed_at`, not `plan.week_start`)
- [x] Milestone 3: `POST /training/plan/sync` auto-detect sync from cached Codeforces submissions (120s timeout -> `504 CODEFORCES_TIMEOUT`; accepted after plan creation only; pending matched items done at earliest accepted time, skipped stays skipped, done stays; updates `last_synced_at`; idempotent; no-op 200 without active plan) + dedicated training rate categories

## Sharing and output

- [x] Public read-only share link for completed report
- [x] Export report as PDF (Markdown, CSV, and PDF done)
- [x] Email notification when analysis completes or fails

## Audit fixes

- [x] Recover stale `pending`/`processing` analyses on server startup
- [x] Enforce absolute session expiry on Google account-link callback
- [x] Preserve CSRF token across login and Google-login session rotation
- [x] Clear expired session cookie on failed authentication
- [x] Preserve domain errors through database error wrapper
- [x] Remove `.env` from Git tracking and ignore it locally
- [x] Add analysis idempotency key to prevent duplicate runs on retry
- [x] Fix disconnect vs report-persistence race
- [x] Make Codeforces request-gate queue abortable
- [x] Return `AUTH_REQUIRED` for repeated logout without a session before CSRF check
- [x] Allow password-reset tokens for unverified accounts
- [x] Fix analysis history cursor precision by comparing millisecond-truncated timestamps
- [x] Reject recommendations when deterministic evidence is unsupported
- [x] Remove Google SDK mapping from pure engine dependency graph
- [x] Use validated query/params locals in controllers
- [x] Match expired-session cookie clearing attributes to session cookie config
- [x] End expired-session logout and Google link callback session cleanup
- [x] Map AI timeout failures to `AI_PROVIDER_TIMEOUT`
- [x] Align timestamp schemas and request-gate spacing after abort
- [x] Remove repository HTTP error leakage and unsafe casts
- [x] Rotate local `SESSION_SECRET` and `TOKEN_HMAC_SECRET`
- [x] Remove secrets from Git history (`test.py` and `.env` absent from tracked history)
- [x] Test live SMTP delivery with configured Gmail relay

## Operations and production

- [x] Auto-run DB migrations on deploy (Vercel `buildCommand` + server startup + lazy runtime migration in `api/index.ts`; applied with advisory-locked runner and cwd-independent loader)
- [x] `GET /healthz` and `GET /readyz`
- [x] OpenAPI/Swagger specification
- [x] Shared rate-limit store (Redis) for multiple instances
- [x] Durable mail outbox with retry
- [x] Cleanup job for expired verifications, sessions, and old analyses
- [x] Gemini spend/quota budget controls
- [x] Prometheus metrics endpoint
- [x] Distributed tracing (W3C traceparent propagation + structured trace IDs)
- [x] Remove hardcoded API key from tracked code (`test.py` no longer present)
- [x] Rotate exposed external keys (runbook: `docs/SECRET_ROTATION.md`; operator must execute provider rotation)

## Production audit hardening (#30–#52)

- [x] Training: reject/skip below-target selections (keeps existing plan), saved-handle scoping, single-flight `409`, request-disconnect/sibling abort, recency/analysis-id guarded auto inserts, done/skipped state carryover, 3/hour/user + 6/hour/IP regenerate quota
- [x] Analysis: cross-instance cancel via DB lease/status checks, owner-fenced completion/failure/cancel/checkpoint writes, heartbeat lost-lease abort, 160-second overall deadline mapped to retryable `ANALYSIS_TIMEOUT`, persisted `section_checkpoint` resume on recovery/retry
- [x] Contests: dedicated Codeforces gate separate from analysis/training, queue depth 16 / wait 30s caps, 10-page (50k) submission cap for handle loads
- [x] Mail/ops: SMTP connect/greeting/socket timeouts, outbox `claim_token` fencing, 2FA challenge expiry/consumed cleanup + index, Gmail From resolution/logging, forgot-password decoy mail timing, protected `/metrics` (`METRICS_TOKEN`, hidden in production when unset)
- [x] Config/validation: production-mode detection on Vercel, production `REDIS_URL` requirement (`ALLOW_IN_MEMORY_RATE_LIMIT` override), explicit `ALLOW_LOCALHOST_ORIGINS`, test-mode `SameSite=None`, Express 5 bodyless request parsing, invalid social link `422`, password-reset subject typo fix, migration `018_ops_progress_fencing.sql`

## Bring-your-own AI providers

- [x] Encrypted per-user provider keys (Gemini presets, OpenAI-compatible presets, custom endpoint)
- [x] Curated model catalog with capability and tier tags
- [x] Key validation on save and server-key fallback at runtime
- [x] Saved default model and one-off per-analysis override
