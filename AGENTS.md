# AGENTS.md

Guide for AI agents working in this repository.

## Documentation

- Shared project docs live in `docs/`. Keep them in sync with code changes.
- Read relevant docs before changing behavior:
  - API routes: `docs/API_ENDPOINTS.md`, `docs/ROUTES.md`
  - SSE stream: `docs/SSE_PROTOCOL.md`
  - Database: `docs/DATABASE_SCHEMA.md`
  - Analysis report: `docs/ANALYSIS_DATA_CONTRACT.md`
  - AI prompts/schemas: `docs/AI_PROMPTS_AND_OUTPUTS.md`
  - Architecture/security/conventions: `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/DEVELOPMENT.md`
- `TODO.md` is the feature checklist. Check off an item only after implementation and verification. Add newly discovered missing features or bugs there.

## Required updates after changes

- New or changed endpoint: update `docs/API_ENDPOINTS.md` and `docs/ROUTES.md`.
- SSE change: update `docs/SSE_PROTOCOL.md`.
- Schema/migration change: update `docs/DATABASE_SCHEMA.md`.
- Report/metric/prompt change: update `docs/ANALYSIS_DATA_CONTRACT.md` or `docs/AI_PROMPTS_AND_OUTPUTS.md`.
- Security/config change: update `docs/SECURITY.md` and `.env.example`.
- Feature progress: update `TODO.md` checkboxes.

## Commands

```sh
npm run typecheck
npm test
npm run test:unit
npm run build
npm run db:seed
```

## Rules

- Read `RULES.md` for testing and tooling rules.

## Conventions

- Follow `docs/DEVELOPMENT.md`: TypeScript strict, Zod at boundaries, repository SQL parameterized, short transactions, no network calls inside transactions.
- Never put secrets, tokens, passwords, cookies, or raw prompts in logs or docs.
- Keep controllers HTTP-only, services use-case focused, repositories SQL-only.
- Do not mark TODO items complete without running relevant tests and typecheck.
