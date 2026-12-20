# Server-Sent Events protocol

## Transport

Analysis creation is `POST /api/v1/analyses`; the browser uses `fetch()` and reads `Response.body` incrementally. Native `EventSource` is not used because the request needs a JSON body, cookie credentials, and a CSRF header.

Request: `Content-Type: application/json`, `Accept: text/event-stream`, session cookie, `X-CSRF-Token`; JSON body is `{ "codeforcesUsername": "tourist" }`.

Successful response headers:

```text
HTTP/1.1 200 OK
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
X-Request-Id: <request-id>
```

Disable response compression/buffering for this route. Frames use UTF-8 SSE syntax: `event: <name>\ndata: <single-line JSON>\n\n`. JSON is compact and each event has exactly one `data` line.

## Event names, data, and order

1. **`meta`** means analysis started; emit exactly once and first:
   `{"analysisId":"uuid","status":"processing","createdAt":"RFC3339 UTC"}`
2. **`progress`**, zero or more, in pipeline order. It is emitted at stage boundaries, not as a time estimate:
   `{"stage":"fetching_codeforces|normalizing|calculating_metrics|ai_section_started|ai_section_completed|validating_report|persisting","progress":5,"message":"safe short status","section":"performance"}`
   `section` is present only for the two AI-section stages and is one of `performance`, `topics`, `difficulty`, `consistency`, `recommendations`. `progress` is an integer from 0 to 99 and non-decreasing. Each section emits `ai_section_started` before its result, then `ai_section_completed`.
3. **`section`** emits each locally validated AI output, in this fixed order, after the corresponding `ai_section_completed` progress event:
   `{"section":"performance","output":{"summary":"...","observations":[]}}`
   `output` matches that section's schema in `AI_PROMPTS_AND_OUTPUTS.md`. These are interim client updates, not persisted partial reports. Checkpoint-resumed sections (`analyses.section_checkpoint`) are emitted upfront in fixed section order with both `ai_section_started`/`ai_section_completed` progress events so a resuming SSE client still receives them, and their `emitted` state is preserved so they are not emitted twice. Provider fallback discards earlier primary sections and re-runs all five sections on the fallback provider/model so persisted report `metadata.ai` applies to every section; already-emitted `section` events are not re-emitted, each `section` event still emits once, `ai_section_started` boundaries are not duplicated, and `progress` stays non-decreasing (checkpointed sections are re-emitted after the fallback reset).
4. **`complete`** means analysis completed; emit exactly once and last, only after the complete report is committed:
   `{"analysisId":"uuid","status":"completed","completedAt":"RFC3339 UTC","reportUrl":"/api/v1/analyses/<uuid>"}`

Canonical progress boundaries are `fetching_codeforces` 5, `normalizing` 15, `calculating_metrics` 25; AI started/completed pairs use 30/35 for performance, 40/45 for topics, 50/55 for difficulty, 60/65 for consistency, and 70/75 for recommendations; `validating_report` is 92 and `persisting` is 97. Provider retries and fallback do not emit duplicate boundaries; progress is clamped so it never decreases.

The server may send SSE comment heartbeats every **15 seconds** while work is active: `: heartbeat\n\n`. They are not named events and clients ignore them. No `id` or `retry` field is sent; reconnecting does not resume a running computation.

## Error behavior

Before SSE headers are committed, use the normal JSON error envelope and appropriate HTTP status (including verification/active checks, validation, idempotency conflicts, and `409 ANALYSIS_STATE_CONFLICT` when a created/retried row cannot transition to processing). If SSE setup itself throws (`writer.start`, controller registration, or `meta` send) for an owned processing row, its controller is unregistered and the row is persisted `failed` (`ANALYSIS_FAILED`) or `cancelled` if a cancel/failure race won, so no row remains orphaned in `processing` and retry/delete are not blocked. After the `meta` event, a processing failure emits one terminal `error` event and closes:

```text
event: error
data: {"code":"ANALYSIS_FAILED","message":"Analysis could not be completed.","retryable":true,"stage":"ai_section_failed","section":"topics"}

```

`code` is a stable public code (`ANALYSIS_FAILED`, provider/section codes, `ANALYSIS_SELECTION_EMPTY`, or `ANALYSIS_CANCELLED` when an explicit cancel or a lost completion/failure race aborts a processing run); `message` is safe and generic; `retryable` is boolean (true for 5xx `HttpError` and provider errors marked retryable, false for 4xx/selection-empty/cancelled). Optional `stage`/`section` identify a failed AI section; `stage` is `analysis_failed` for other terminal errors. A scoped run that selects zero submissions is HTTP 200 SSE: `meta` first, then terminal `error` event code `ANALYSIS_SELECTION_EMPTY` (`retryable:false`, `stage:"analysis_failed"`), while the analysis row is persisted as `failed` with `error_code = ANALYSIS_SELECTION_EMPTY` and no AI section runs. This terminal event represents both AI-section failed and analysis failed. No stack, SQL, provider response, credentials, or internal error detail is exposed. `error` and `complete` are mutually exclusive. If failure-state persistence itself fails, close the stream without a success event and log the request ID.

## Persistence, cancellation, and guarantees

1. Validate/authenticate and create an owned `pending` analysis record before returning the stream; transition it to `processing` with `started_at` and a 5-minute processing lease (`lease_owner`/`lease_expires_at`) before emitting `meta`.
2. Fetch and validate Codeforces data, calculate deterministic metrics, obtain each AI section (with fallback re-running all sections on the fallback provider/model, no duplicate section/started events, and non-decreasing progress), and validate the assembled report.
3. Persist `full_content`, `completed` status, and `completed_at` atomically, clearing the lease. Only after commit emit `complete`. If completion loses a state race (`complete` returns null), emit `ANALYSIS_CANCELLED` and send only the cancelled notification.
4. On a stage failure, persist `failed` and a sanitized `error_code`, clearing the lease; no report is saved. If the failure transition loses a state race, emit `ANALYSIS_CANCELLED` instead of the failure event and send only the cancelled notification. Scoped selection-empty failures persist `error_code = ANALYSIS_SELECTION_EMPTY`.
5. Client disconnect only stops stream delivery; processing continues durably and persists completion/failure, discoverable via `GET /api/v1/analyses/:analysisId/status` or history. Explicit `POST /api/v1/analyses/:analysisId/cancel` aborts supported network/model work, stops subsequent stages, clears the lease, and marks the record `cancelled`; never persist a partial report.
6. On server startup (and on Vercel via `waitUntil`), any leftover `pending` or `processing` analyses with null/expired leases are claimed back into `processing` with `FOR UPDATE SKIP LOCKED` under a new runtime owner and resumed in the background with bounded concurrency 4; clients discover results via status/history. No partial report is kept.
7. A repeated `POST /api/v1/analyses` with the same `Idempotency-Key` emits `meta` for the existing analysis ID and replays its terminal `complete`/`error` event without restarting work. While the original analysis is processing, the repeated stream waits for it to finish; explicit cancellation aborts the original job and replay streams observe the cancelled state. Terminal runs notify the account email through the durable mail outbox on completion, failure, or explicit cancellation (code `ANALYSIS_CANCELLED`), with single notification path (no duplicates on cancel/complete/fail races).

The guarantee is that `complete` is never sent before successful persistence and incomplete reports are never saved. A network failure after commit but before the client receives `complete` can leave a completed record discoverable in history; the client may retrieve it through `GET /api/v1/analyses/:analysisId`. There is no automatic replay or exactly-once delivery guarantee.
