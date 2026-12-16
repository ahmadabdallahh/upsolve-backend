# Working Rules

## Testing

- Always use Browserless MCP (`browserless_agent`) for browser/UI and end-to-end testing. Do not use local testing or a local browser (no `agent-browser`, no local Playwright, no Chrome DevTools).
- API tests: `supertest` + `jest`, or `curl` against the running app.
- Unit tests: `npm run test:unit` / `npm test`.
- Run the narrowest check that proves the change, then `npm run typecheck` and `npm test`.

## Tools

- Use native tools first: `read`, `edit`, `write`, `grep`, `glob`.
- Use shell only when native tools cannot do the job.
- Use Python only when the task needs it (data processing, one-off analysis). Prefer Node/TypeScript (`tsx`) inside this repo.
- Do not add a dependency for a few lines of code.

## Changes

- Read the code and its callers before editing.
- Keep the smallest complete change. No unrequested options or abstractions.
- Never log secrets, tokens, passwords, cookies, or raw prompts.
- Keep `docs/` and `TODO.md` in sync with behavior changes, as required by `AGENTS.md`.
- Check off TODO items only after tests and typecheck pass.
- Keep commits small and atomic: split large work into logical commits (one feature, fix, docs update, or wiring change per commit). Do not bundle unrelated changes into one large commit.
- Use Conventional Commits (`type(scope): summary`) with a short `Why:` and `Impact:` body when non-obvious.
