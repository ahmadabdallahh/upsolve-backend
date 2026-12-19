# Product and AI quota model

## Customer model

The next milestone serves **solo competitive programmers** as the primary customer. The free tier uses the server Gemini key with explicit daily quotas; paid expansion is intentionally limited to **BYOK** (bring your own provider key), which bypasses the server Gemini quota.

## AI quotas (free tier)

| Control | Default | Configuration |
|---------|---------|---------------|
| Global server Gemini request budget per UTC day | 1000 | `GEMINI_DAILY_REQUEST_BUDGET` |
| Per-user server Gemini request budget per UTC day | 50 (capped by global budget) | `GEMINI_PER_USER_DAILY_BUDGET` (optional, read by the AI quota service; default 50) |

- Server-key Gemini requests count against both the per-user budget and the global budget atomically in PostgreSQL (`gemini_user_daily_usage` and `gemini_daily_usage`).
- BYOK provider calls do not count against either server Gemini budget. On failure, the server-Gemini fallback does count and can fail with the user budget error.
- Exceeding the per-user limit returns error code `AI_USER_BUDGET_EXCEEDED` (HTTP 429, non-retryable) with details `{limit, used, remaining, resetAt, byokEndpoint}` in the analysis SSE error payload.
- Exceeding the global limit still returns `AI_BUDGET_EXCEEDED`.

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
