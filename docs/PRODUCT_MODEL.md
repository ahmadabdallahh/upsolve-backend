# Product and AI quota model

## Customer model

The current scope serves **solo competitive programmers** as the primary (and only funded) customer: individuals practicing Codeforces contests and upsolving problems. This scope is the next milestone, not an "MVP" spanning every subsystem. **RBAC and BYOK expansion are explicitly frozen** for this milestone: existing admin/coach roles and existing BYOK provider keys stay working, but no new roles, coach collaboration surface, provider integrations, or billing/payment tiers are built. Acquisition and retention of the solo loop (analyze -> report -> weekly training plan -> re-analyze and compare) are the focus.

## Revenue model

The model is **free tier + BYOK + optional future paid tier**:

| Tier | Price | Server Gemini quota | Notes |
|------|-------|---------------------|-------|
| Free | $0 | 50 requests/user/UTC day (global cap 1000/day) | Deterministic report, training plan, history, sharing, and AI interpretations while quota remains. |
| BYOK | $0 (user pays provider) | Bypasses per-user and global server Gemini quotas | User saves an existing provider key via `PUT /api/v1/ai/keys/:provider` and can set it as default. On BYOK failure, server-Gemini fallback still counts against server quotas. |
| Paid (hypothetical, not yet implemented) | TBD (e.g. monthly subscription) | Higher per-user daily quota (e.g. 300/day) and priority support | No billing, checkout, subscription, or payment-tier code exists yet; the free/BYOK path is what ships now. |

Per-user quotas exist now to stop one user or a busy day from exhausting the shared global budget for everyone. Pricing and paid-tier limits are placeholders until billing is built; `GEMINI_PER_USER_DAILY_BUDGET` and `GEMINI_DAILY_REQUEST_BUDGET` configure the shipped free tier.

## AI quotas (free tier)

| Control | Default | Configuration |
|---------|---------|---------------|
| Global server Gemini request budget per UTC day | 1000 | `GEMINI_DAILY_REQUEST_BUDGET` |
| Per-user server Gemini request budget per UTC day | 50 (capped by global budget) | `GEMINI_PER_USER_DAILY_BUDGET` (optional, read by the AI quota service; default 50) |

- Server-key Gemini requests reserve the shared global budget first, then consume the per-user budget atomically in PostgreSQL (`gemini_user_daily_usage` and `gemini_daily_usage`). If the per-user budget fails (or errors), the global reservation is refunded so global failures never burn user quota and user quota failures never burn the shared global budget.
- BYOK provider calls do not count against either server Gemini budget. On failure, the server-Gemini fallback does count and can fail with the user budget error.
- Exceeding the per-user limit returns error code `AI_USER_BUDGET_EXCEEDED` (HTTP 429, non-retryable) with details `{limit, used, remaining, resetAt, byokEndpoint}` in the analysis SSE error payload.
- Exceeding the global limit returns `AI_BUDGET_EXCEEDED`.

## Graceful deterministic degradation

Deterministic Codeforces metrics do not depend on AI quota. If the server Gemini quota is exhausted (`AI_USER_BUDGET_EXCEEDED` or `AI_BUDGET_EXCEEDED`, including on the server-Gemini fallback after a BYOK provider failure), the analysis still completes: sections are filled with valid deterministic interpretations (single-line plain-text summaries and deterministic topic/difficulty insights with empty recommendations), and `metadata.ai` records `{"provider":"deterministic","model":"deterministic-fallback","promptVersion":"1.1.0"}`. Non-quota AI failures keep the existing failed/retryable analysis behavior. Users can inspect remaining quota before starting an analysis via `GET /api/v1/ai/usage`.

## Quota visibility and upgrade path

Authenticated users can read remaining quota before starting an analysis:

`GET /api/v1/ai/usage` (session auth, `profile-read` rate limit)

```json
{
  "data": {
    "day": "2026-12-20",
    "limit": 50,
    "used": 12,
    "remaining": 38,
    "resetAt": "2026-12-21T00:00:00.000Z",
    "appliesTo": "server_gemini",
    "byokBypassesQuota": true,
    "byokEndpoint": "/api/v1/ai/keys/:provider"
  }
}
```

Quota resets at the next UTC midnight. To bypass the free quota immediately, users save a provider key via `PUT /api/v1/ai/keys/:provider` and optionally set it as default via `PUT /api/v1/ai/preference` (existing AI settings endpoints).
