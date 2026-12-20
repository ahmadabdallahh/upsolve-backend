# Next milestone scope

## Primary customer decision (#66, #67)

**Primary customer: solo competitive programmers** (individual users practicing Codeforces contests and upsolving problems). This is the current next milestone scope — call it the solo milestone, **not an "MVP"** covering every subsystem.

This is the cheapest path that fits the core analysis loop: sign up, analyze Codeforces history, get a report and training plan, return for the next contest. A coach plan and self-serve collaboration are deferred to a later milestone.

## Explicitly frozen

To protect activation and retention, the following expansion is **frozen for this milestone** (existing functionality stays working, but no new work):

- RBAC expansion: no new roles, permissions, coach self-serve invites, coach comments/assignments, or multi-student coach dashboards.
- BYOK expansion: no new provider integrations or billing/payment tiers; only the existing BYOK path and its quota-bypass behavior matter.

## Milestone features

1. Solo activation: sign-up/login, first analysis, and clear report/training output.
2. Quota transparency and escape hatch: visible per-user daily server-Gemini quota, `AI_USER_BUDGET_EXCEEDED` behavior, graceful deterministic-only report degradation on quota exhaustion, and a documented BYOK upgrade path so one user or a busy day cannot exhaust the shared free budget.
3. Retention loop: missed-opportunity-first weekly training plan generation/sync, one-click next-week rollover, analysis history, weekly digest with re-analysis/compare link, and saved/shareable reports.
4. Reliability: existing tests/typecheck stay green; no new admin/coach surface area.

See [PRODUCT_MODEL.md](PRODUCT_MODEL.md) for the free/BYOK/future-paid quota model.
