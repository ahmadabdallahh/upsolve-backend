# Architecture

Architecture overview for the Codeforces analysis backend. Related docs: [API endpoints](API_ENDPOINTS.md), [routes](ROUTES.md), [SSE protocol](SSE_PROTOCOL.md), [analysis data contract](ANALYSIS_DATA_CONTRACT.md), [contest performance analysis](CONTEST_PERFORMANCE_ANALYSIS.md), [AI prompts and outputs](AI_PROMPTS_AND_OUTPUTS.md), [database schema](DATABASE_SCHEMA.md), [security](SECURITY.md), [development conventions](DEVELOPMENT.md), and [user stories](USER_STORIES.md).

## Problem Statement

Competitive programmers need a structured view of their public Codeforces history: submissions, rating changes, topic and difficulty performance, and consistency. The backend authenticates users, fetches public Codeforces activity, calculates deterministic metrics, and streams validated AI commentary on those metrics in one analysis report.

## Goals & Non-Goals

**Goals**

- Produce reproducible metrics in pure deterministic code; provider errors never coerce metrics.
- Stream progress and locally validated AI sections to the browser over Server-Sent Events (SSE), then persist one complete report.
- Keep untrusted inputs (credentials, Codeforces responses, AI output) validated at boundaries.
- Run as one deployable Node.js process with one PostgreSQL database.

**Non-Goals**

- Microservices, background job queues, Redis, or multi-region orchestration.
- Real-time rating prediction, social features, or arbitrary third-party accounts.
- Storing OAuth provider tokens or calling Codeforces on behalf of a user.
- Multi-replica deployment in the current baseline (see [Risks & Mitigations](#risks--mitigations)).

## Architecture Overview

The backend is a modular monolith: one Node.js process, one deployable application, one PostgreSQL database, and feature modules. Modules call each other through typed service contracts and injected interfaces. The diagram shows module ownership: `auth` and `analysis` command the main flows; `analysis/engine` is pure and owns deterministic calculation; `analysis/streaming` owns SSE framing; `ai` and `codeforces` are external adapters; `database` owns the pool, migration runner, and transaction/error helpers while repositories live inside feature modules.

```text
HTTP app
  ├─ auth ─ users ─ audit ─ mail
  ├─ rbac (global role guard/bootstrap, admin user/analysis/audit API, coach student API)
  ├─ analysis (orchestration: create, stream, persist)
  │    ├─ codeforces (external adapter)
  │    ├─ analysis/engine (pure metrics)
  │    ├─ analysis/streaming (SSE framing)
  │    └─ ai (Gemini adapter via AnalysisInterpreter)
  ├─ contests (deterministic contest performance, in-memory TTL cache)
  │    └─ codeforces (external adapter)
  └─ database (PostgreSQL pool, migrations, transaction/error helpers)
       + repositories inside feature modules
```

## Module responsibilities

| Module | Responsibility |
|---|---|
| `auth` | Registration, verification, login/logout/reactivation, email-OTP two-factor login/enable/disable, password recovery, Google OAuth login/linking, session identity, CSRF token; public user responses include global `role` and `twoFactorEnabled` |
| `users` | Authenticated account profile (including `role` and active `coachIds`), active assigned coach summaries (`/users/me/coaches`), preferences, local avatars, active sessions, deactivation (last-admin guard), data export (role included), Google/email/password account operations |
| `rbac` | Global `user|admin|coach` role model and `require-role` DB lookup guard (`src/middlewares/require-role.middleware.ts`, `src/modules/rbac/`), initial-admin bootstrap (`INITIAL_ADMIN_EMAIL`; cached outcomes/cooldown), admin user listing/detail/role/deactivate/reactivate/session revocation, admin coach-student link management (`GET /api/v1/admin/coaches/:coachId/students`, `PUT/DELETE /api/v1/admin/coaches/:coachId/students/:studentId`), admin read-only `/api/v1/admin/analyses*` (admins keep self-service `/api/v1/analyses*`), admin audit-event list, coach read-only assigned-student/analyses routes, admin audit events repository. Canonical contracts: [API_ENDPOINTS.md](API_ENDPOINTS.md), [ROUTES.md](ROUTES.md), [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [SECURITY.md](SECURITY.md) |
| `audit` | Security event recording and cursor-paginated activity log |
| `mail` | Email message composition and durable outbox delivery boundary |
| `codeforces` | HTTP client, response schemas, request gate, normalization of public Codeforces data (`user.info`, `user.rating`, `user.status`, `contest.list`, `problemset.problems`), preserving rating `rank` and submission `author.participantType`; `CachedCodeforcesClient` (used only by `AnalysisPipeline`) caches full-analysis profile/rating/submissions for 15 minutes (100 handles, 500,000 submissions, 4 pending loads per resource, single-flight, 180-second shared load deadline) and paginates submissions in 5,000-row pages up to a 500,000 safety cap; `ContestService` uses the raw `CodeforcesHttpClient` with its own `ContestCache`; problemset catalog is cached separately for 24h single-flight |
| `recommendations` | Deterministic Codeforces problem recommender: cached problemset loader, solved-problem exclusion, weak-tag/rating matching, deterministic ranking/reasons, best-effort pipeline integration |
| `ai` | `AnalysisInterpreter` interface plus Gemini adapter, prompt versioning, structured-output parsing and validation |
| `analysis` | Analysis lifecycle, stream orchestration, report persistence, optional selection filtering/full-history fetch, owner-only deterministic comparison, atomic bulk delete (migration 011 `analyses.selection`) |
| `analysis/engine` | Deterministic, framework-independent metric calculations and report schemas |
| `analysis/streaming` | SSE framing, section/progress events, explicit cancellation events |
| `contests` | Deterministic participant-aware contest performance analysis, cursor-paginated rated contest list/detail with `windowSource`, raw Codeforces client plus own bounded in-memory TTL cache (100 handles / 200,000 submissions / 4 pending loads / 180-second deadline / cancel-isolated single-flight) |
| `database` | PostgreSQL pool, SQL migration runner, transaction/error helpers (repositories live in feature modules) |
| `utils/logger` | Structured, allowlisted operational/security event logging with traceId/spanId from active W3C trace context |

## Request lifecycle

1. `server.ts` validates configuration, initializes dependencies (including RBAC repositories/services and `createRequireRole`), checks PostgreSQL connectivity, runs initial-admin bootstrap on non-Vercel runtimes (`promoted`/`admin_exists` cached per process; `no_candidate` retries with 30s cooldown and warning; if active admin exists or no matching eligible user exists, nothing changes), claims leftover `pending`/`processing` analyses for background resume, and starts Express.
2. `app.ts` installs trace-context middleware (`traceparent`/`X-Trace-Id` + AsyncLocalStorage), request IDs, security headers, exact-origin CORS, global rate limiting (Redis-backed when `REDIS_URL` is set), JSON parsing, PostgreSQL-backed sessions, and session metadata tracking; it mounts the initial-admin bootstrap middleware for all `/api/v1` requests (including `GET /api/v1/auth/csrf`, before the CSRF-token route and CSRF protection) so Vercel's first API request bootstraps, then mounts module routers.
3. Routers apply endpoint rate limits, authentication, [Zod](https://zod.dev) validation, and authorization in route-specific order. Unsafe browser methods also pass a session-bound CSRF (cross-site request forgery) token and origin guard. CSRF token is preserved across login session rotation. Self-service `/api/v1/users`, `/api/v1/analyses`, `/api/v1/users/me*`, and `/api/v1/contests` routes require any authenticated user; `/api/v1/admin` routes use `authenticate` + DB-backed `requireRole('admin')` (with `/api/v1/admin/analyses*` read-only alongside self-service `/api/v1/analyses*`); `/api/v1/coach` routes use `authenticate` + DB-backed `requireRole('coach')`. Roles are a single global `text + CHECK` value (`user|admin|coach`, default `user`) with fixed capabilities; coach-side ineligibility returns `403 FORBIDDEN` from the guard, missing user `401 AUTH_REQUIRED`, and eligible-coach hidden student-side misses `404 NOT_FOUND`.
4. Controllers handle HTTP input/output; services coordinate use cases and adapters; repositories live in feature modules and own SQL. See [DEVELOPMENT.md](DEVELOPMENT.md) for layer conventions.

## Analysis Intelligence flow

- **Create/retry with selection:** `POST /api/v1/analyses` validates strict optional `selection` (`{contestIds}` or `{dateRange}`); the pipeline still fetches full Codeforces history, then filters submissions by `creationTimeSeconds` and rating changes by `ratingUpdateTimeSeconds` (`contestIds` filters both by contest id) before deterministic metrics and existing AI sections/budget. Zero selected submissions fails with `422 ANALYSIS_SELECTION_EMPTY`. The normalized selection is persisted in `analyses.selection` (migration 011) and included as optional `metadata.selection` in scoped report V1 only; schema/metric versions stay `1.0.0`; legacy full-history reports omit it. Retry preserves the original selection (retry-body selection ignored); idempotency replay returns the original analysis regardless of changed payload.
- **History filters:** `GET /api/v1/analyses` supports strict optional `status` and exact trimmed case-insensitive `handle` filters alongside existing `limit`/`cursor`, and exposes `selection` on list/get/status views.
- **Compare:** `GET /api/v1/analyses/compare` is an owner-only deterministic read of two completed owned analyses for the same case-insensitive handle and schema/metric version (different selections/dates allowed, no chronological order). It computes scalar metric deltas/directions and unioned collection diffs without new AI sections, cache, or PDF output.
- **Bulk delete:** `POST /api/v1/analyses/bulk-delete` validates 1–100 unique UUIDs and deletes owner-only analyses atomically; any missing/not-owned returns `404`, any `processing` returns `409 ANALYSIS_IN_PROGRESS` with none deleted.

## Dependency injection

Composition happens at the application boundary. Factories receive interfaces such as `Pool`, `Mailer`, `GoogleOAuthProvider`, `CodeforcesClient`, and `AnalysisInterpreter`; repositories and services do not construct global adapters. `createApp(dependencies)` is the composition seam for tests and alternate adapters; `Mailer` isolates SMTP/Nodemailer from auth services.

## Errors

Use typed application errors with stable machine codes. One final error middleware logs unexpected errors with the request ID, returns a generic `INTERNAL_ERROR`, and never emits stack traces or provider secrets. Validation and not-found middleware have explicit responses. Once SSE headers are sent, errors use the SSE `error` event; no second HTTP response is attempted.

## External service boundaries

- **Codeforces:** [`CodeforcesClient`](https://codeforces.com/apiHelp) (`CodeforcesHttpClient`) is the only module that calls `user.info`, `user.rating`, `user.status`, `contest.list`, and `problemset.problems`. `getProblemset` is exposed on `CodeforcesHttpClient` (not the core `CodeforcesClient` interface) and injects into the recommendations module as a loader; the problemset catalog is cached 24h single-flight with short failure backoff. It applies request timeout, bounded transient retries, a shared minimum request interval, response-size caps, Zod parsing, and explicit unavailable-profile errors (including HTTP 400 missing-profile responses from `user.*`). Empty `user.status` is valid only after a successful API response. Responses are untrusted input and parsed before normalization; verdicts, tags, language, rating rank, `author.participantType`, contest metadata, and `(contestId,index)` problem identity are normalized once; conflicting duplicate submission IDs over full handle history return `502 CONFLICTING_SUBMISSION_ID`. Contest analysis preserves `author.participantType` (only `CONTESTANT` official; null/absent timestamp fallback is approximate), exposes `windowSource` on list and detail, uses the raw Codeforces client with its own cache of per-handle rating/submission data and `contest.list` metadata independently in memory for 15 minutes (single-process baseline; max 100 handles, max 200,000 cached submissions, max 4 pending loads, insertion-oldest eviction, single-flight, caller cancellation isolated, 180-second cold-load deadline), reuses last-known-good metadata for non-malformed Codeforces metadata errors, fails `502` on malformed `CODEFORCES_INVALID_RESPONSE`, and otherwise falls back to the rating-update cutoff. Contest analysis adds no database schema changes. Exact adapter limits live in code.
- **Google OAuth:** authorization code + PKCE (Proof Key for Code Exchange) and OIDC (OpenID Connect) ID tokens, with session-bound state/nonce, token signature/audience/issuer/expiry/`email_verified` checks, and a persisted `(provider, subject)` link. OAuth tokens are not stored. Linking an existing local account requires the user to be currently authenticated and hold a matching verified email.
- **Gemini:** `AnalysisInterpreter` exposes Gemini section interpretation to the `analysis` service. The adapter accepts deterministic, validated statistics and returns section outputs validated by their own Zod schemas. Per-section calls use a timeout and bounded retry for transient/provider-output failures; a required section failure fails the whole analysis. Raw submissions, source code, email, password, and session data are not sent.
- **Cancellation:** `CodeforcesClient` and Gemini adapter calls honor `AbortSignal`; explicit `POST /api/v1/analyses/:analysisId/cancel` aborts downstream work. Client disconnect stops SSE delivery while processing continues and can be polled via status endpoint.

## Database and migrations

Use `pg` with parameterized SQL in a bounded connection pool. The `database` module owns pool management, the ordered SQL migration runner (under an advisory lock, tracked in `schema_migrations`, no separate migration framework yet), and transaction/error helpers; repositories live inside their feature modules. Save a report only after the entire report passes schema validation; a completed analysis has non-null `full_content`, while failed/cancelled analyses have no partial report. Contest performance analysis is recomputed from cached Codeforces data and stores no database rows, so it adds no schema changes or migrations. Migration 009 adds RBAC: `users.role` (`user|admin|coach`), `coach_students` links, and `admin_audit_events`; migration 010 normalizes audit timestamps to milliseconds, sets the millisecond default, and recreates the created_at cursor index for raw `(created_at DESC, id DESC)` reads. Migration 011 adds nullable `analyses.selection` JSONB for scoped analysis selection. Admin `changeRole`/`deactivate`, bootstrap, and self `POST /api/v1/users/me/deactivate`/`DELETE /api/v1/users/me` share transaction advisory lock `pg_advisory_xact_lock(740001)` and one last-active-admin invariant; reactivate, session revocation, and coach-link assign/unassign do not take the advisory lock (they still use transactions/row locks where implemented). Audit metadata stores actor/target `{id,username,email}` snapshots plus action fields; rows are append-only and retained indefinitely (see [SECURITY.md](SECURITY.md) for risks/limits). Conventions and schema details are in [DEVELOPMENT.md](DEVELOPMENT.md) and [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md); canonical API/routes/security contracts are [API_ENDPOINTS.md](API_ENDPOINTS.md), [ROUTES.md](ROUTES.md), and [SECURITY.md](SECURITY.md).

## Risks & Mitigations

| Risk | Impact | Mitigation / current state | Trigger to revisit |
|---|---|---|---|
| Single-process rate limit and Codeforces request gate | Multiple replicas exceed Codeforces throttle or apply inconsistent quotas | Global/endpoint quota limiters use shared Redis store when `REDIS_URL` is configured (memory fallback); Codeforces request gate remains process-local | Add replicas: configure `REDIS_URL` and shared Codeforces throttle or trusted edge enforcement |
| Process-local contest cache | Restart clears cache; replica data can differ; data can be up to 15 minutes old; metadata failures can change `windowSource` | Bounded cache (15-minute TTL, max 100 handles, max 200,000 submissions, max 4 pending loads, insertion-oldest eviction, cancel-isolated single-flight, 180-second deadline); public handle override shares lowercase-handle history; malformed metadata fails `502`, transient Codeforces errors reuse last-known-good metadata else log and fall back to rating-update cutoff; `windowSource` exposes fallback | Add replicas, need persisted contest reports, or memory/latency limits are exceeded |
| Codeforces outage or throttling | Analysis fails or stalls before metrics | Bounded timeout, retry, request gate; explicit provider error maps to terminal analysis failure | Sustained provider error rate |
| Gemini timeout/quota/outage or invalid output | Analysis fails after Codeforces work | Per-section timeout and retry budget; invalid/missing section fails whole analysis; sanitized error only | Production usage or spend |
| SSE disconnect vs persistence race | Client misses terminal event after commit; cancelled run may still incur a completed Gemini call | `complete` sent only after commit; cancelled runs save no partial report; completed report remains retrievable by ID; no exactly-once replay | Client reconnect needs or cost growth |
| Duplicate analysis POSTs / no dedupe | Duplicate Gemini spend and overlapping runs | Optional `Idempotency-Key` replays existing analysis per user and handle; no dedupe window or per-user concurrency cap yet | Before paid provider scale |
| DB pool exhaustion / session and verification row growth | Long SSE requests and parallel fetches consume bounded pool; session/verification rows can grow | Bounded pool with idle/connect timeouts; requests avoid holding transactions across network calls; daily cleanup removes expired rows and old terminal analyses/usage | Long-running usage or connection errors |
| Secret leakage | Session forgery, provider account abuse | Secrets from env/secret manager; allowlisted logs; redact tokens and prompts; never log stack/provider payloads (see [SECURITY.md](SECURITY.md)) | Secret rotation process needed |
| Proxy, SSE buffering, and observability gaps | Proxy buffers/cuts streams; failures opaque | `/healthz`, `/readyz`, `/metrics` Prometheus endpoint; `TRUST_PROXY_HOPS` explicit; proxy controls + heartbeats documented in [SSE_PROTOCOL.md](SSE_PROTOCOL.md) | Before production deployment |

## Alternatives Considered

- **Microservices + queues for analysis:** rejected because one analysis request has a streaming lifecycle and small module count. A queue would add workers, broker operations, and progress fan-out before load requires it; trade-off is a long HTTP/SSE request occupies an app process.
- **ORM (e.g. Prisma/TypeORM):** rejected for explicit parameterized SQL and JSONB report storage without generated-client or migration abstraction. Trade-off is manual row mapping and SQL migrations.
- **JWT/bearer or in-memory sessions:** JWT/bearer rejected because logout, password-reset revocation, OAuth linking, and CSRF need server-side state anyway; PostgreSQL-backed session cookies give immediate revocation. In-memory stores rejected because sessions would be lost on restart and inconsistent across replicas; `connect-pg-simple` is used instead. Trade-offs are one database lookup per request, shared session store dependency, and DB expiry cleanup responsibility.
- **Provider-specific database logic or vendor AI SDK calls in services:** rejected to keep `analysis` independent of Gemini and Codeforces; adapters + Zod contracts allow swapping providers and unit testing. Trade-off is mapping/Normalization code and explicit schema maintenance.
- **Client-side `EventSource` for streaming:** rejected because analysis creation needs a JSON body, cookies, and a CSRF header; POST + `fetch()` body streaming is used. Trade-off is manual parsing and no automatic resume.

## Decisions and trade-offs

- **Session cookies + bound:** rolling 24-hour idle expiry and seven-day absolute lifetime recorded at login; session rotation preserves the CSRF token, and OAuth account linking preserves the absolute lifetime.
- **Google-only users:** `password_hash` is nullable only when a verified Google identity is stored; local password login fails generically when no hash exists.

## Not yet decided

Production hosting and topology; shared Codeforces throttle strategy for replicas; external key rotation execution (runbook in SECURITY.md); deployment-specific cookie `SameSite` value. Shared rate-limit Redis store, lightweight W3C distributed tracing, and deploy-time/runtime migrations are now implemented.
