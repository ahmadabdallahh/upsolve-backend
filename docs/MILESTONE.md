# Next milestone scope

## Primary customer decision (#66, #67)

**Primary customer: solo competitive programmers** (individual users practicing Codeforces contests and upsolving problems).

This is the cheapest path that fits the core analysis loop: sign up, analyze Codeforces history, get a report and training plan, return for the next contest. A coach plan is deferred to a later milestone.

## Explicitly frozen

To protect activation and retention, the following expansion is **frozen for this milestone** (existing functionality stays working, but no new work):

- RBAC expansion: no new roles, permissions, coach self-serve invites, or multi-student coach dashboards.
- BYOK expansion: no new provider integrations or billing/payment tiers; only the existing BYOK path and its quota-bypass behavior matter.

## Milestone features

1. Solo activation: sign-up/login, first analysis, and clear report/training output.
2. Quota transparency and escape hatch: visible per-user daily server-Gemini quota, `AI_USER_BUDGET_EXCEEDED` behavior, and a documented BYOK upgrade path so one user or a busy day cannot exhaust the shared free budget.
3. Retention loop: training plan generation/sync, analysis history, and saved/shareable reports.
4. Reliability: existing tests/typecheck stay green; no new admin/coach surface area.

See [PRODUCT_MODEL.md](PRODUCT_MODEL.md) for the free-tier quota model.
