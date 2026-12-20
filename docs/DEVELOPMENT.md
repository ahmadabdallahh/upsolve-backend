# Development conventions

## Code and naming

- TypeScript strict mode; avoid `any`, unsafe casts, non-null assertions, and ignored errors.
- Use `camelCase` for values/functions, `PascalCase` for types/classes, `UPPER_SNAKE_CASE` for constants, and `.middleware.ts`, `.routes.ts`, `.schema.ts` suffixes where appropriate.
- Keep files preferably within 100–150 lines and functions within 10–15 lines; 25–30 lines is a practical upper bound. Split cohesive responsibilities, not arbitrary line counts.
- Prefer small pure functions; use classes only when they own state or a clear responsibility.

## Boundaries and SOLID

- Keep controllers, services, repositories, external adapters, and deterministic analysis separate.
- Depend on interfaces at module boundaries and inject concrete adapters at composition time.
- Keep the analysis engine pure TypeScript with no Express, PostgreSQL, Gemini SDK, or network imports.
- Avoid speculative abstractions, service locators, microservices, queues, and infrastructure not required by the current use case.

## Validation and errors

- Parse untrusted input at the boundary with Zod; use strict schemas for request bodies and persisted report JSON.
- Use stable typed error codes and the shared JSON error envelope. Unexpected failures are logged with request ID and returned as generic internal errors.
- Never silently replace malformed provider/model output with defaults or partial success.
- Redact passwords, cookies, verification codes, reset tokens, API keys, and raw prompts from logs.

## Dependency injection

Use module factories or constructors that receive the smallest needed dependency interfaces. Build the production graph in `server.ts`/`app.ts`; tests should pass fakes directly. Do not add a DI framework until simpler composition is demonstrably insufficient.

## Database

- Use `pg`, parameterized SQL, explicit row mapping, and caller-owned transaction clients.
- Keep transactions short; never perform external network calls inside a transaction.
- Scope user-owned reads/writes by authenticated user ID.
- Treat OAuth identities as `(provider, subject)` keys; never infer account ownership from an email match alone.
- For each schema change, add an ordered SQL migration and update `DATABASE_SCHEMA.md`; check constraints and indexes belong in SQL where applicable.

## API and streaming

- Keep `API_ENDPOINTS.md` and `SSE_PROTOCOL.md` synchronized with route behavior.
- Validate before writing or emitting success headers. SSE `complete` is emitted only after persistence commits.
- On stream cancellation abort downstream work and do not save partial analysis content.

## Tests

Place tests under `src/tests/{unit,integration,e2e,contract,fuzz}` or colocated only when the project later standardizes that choice. Put reusable fixtures/helpers in their named directories. Use Jest; test deterministic metric edge cases, transactional state changes, authorization ownership, error contracts, and SSE cancellation/persistence ordering as implementations arrive.

## Quality gates

- CI (`.github/workflows/ci.yml`, also `workflow_dispatch`) runs lint, `format:check`, typecheck, tests, coverage, real-PostgreSQL `test:db`, build, and gating `npm audit` checks.
- `npm install`/`npm ci` installs the `.githooks/pre-commit` hook via the `prepare` script (lint + `format:check`).
- Production migrations run separately through the manually dispatched `.github/workflows/migrate.yml` (`environment: production`), never from the Vercel build.

## Code review checklist

- Does the change preserve module boundaries and inject dependencies?
- Are input and external responses validated?
- Are errors explicit, stable, and secret-safe?
- Are user ownership and transaction boundaries correct?
- Are contracts/docs/migrations synchronized?
- Are tests focused on introduced behavior and edge cases?
- Did the change avoid unrelated scope, fake implementations, and unnecessary infrastructure?
