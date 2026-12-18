# Backend Testing and Quality Audit

**Date:** 2026-12-07  
**Scope:** Current `Code_Forces_API` working tree. The repository had no commit and its source, docs, and lockfile were untracked at audit start, so there is no committed baseline for comparison.  
**Status:** Partial audit. The complete checked-in unit/HTTP/SSE test suite, typecheck, and build now pass. PostgreSQL repository validation and performance testing remain incomplete; mutation testing completed with a 44.97% score.

The findings and tables before **Follow-up verification** are the initial audit snapshot. For HTTP/SSE execution and session lifetime, use the newer evidence in that follow-up section.

Runtime checks used the available workspace-write sandbox and installed workspace dependencies, not a dedicated read-only source copy with an empty environment and capped scratch directory. They used local fixtures and did not contact live providers. Treat the security-testing evidence as partial rather than a fully isolated penetration test.

## Executive summary

Two implementation defects were reproduced and fixed:

1. **High — Login accepted passwords longer than bcrypt's 72-byte input limit.** The login schema limited JavaScript characters, while bcrypt truncates at 72 UTF-8 bytes. A 72-byte password and the same password plus one byte both compared successfully. Login now rejects values over 72 UTF-8 bytes.
2. **Medium — Codeforces timestamps were not bounded to the report's representable date range.** The upstream schemas accepted extreme integer seconds that later caused `Date.toISOString()` to throw. The schemas now require safe integers and reject timestamps beyond year 9999.

The original Jest setup was also unusable: Jest 19 rejected the configured CLI option and did not load the `.cjs` config, so the default command found no tests. Jest and ts-jest were upgraded to compatible versions; Supertest, fast-check, and StrykerJS were added. A property test, a real bcrypt test, a Supertest HTTP-boundary test, and a Stryker configuration are now present.

The available unit suite passes: **18 suites, 54 tests**. Type checking and build pass. The full HTTP integration suite could not run because the sandbox rejects local TCP binds with `EPERM`. PostgreSQL is not running and no dedicated test database URL is configured. Stryker, real repository tests, full SSE failure/disconnect tests, and performance tests were not executed. This report does not certify production readiness.

## Documentation and implementation discrepancies

| Area | Finding | Status |
|---|---|---|
| Jest setup | `jest@19` and `ts-jest@19` did not support the checked-in Jest configuration/test APIs. `npm test` rejected `--passWithNoTests`; default Jest found zero tests. | Fixed by upgrading Jest/ts-jest and adding a unit-only config. |
| README project structure | It listed test directories (`e2e`, `contract`, `fuzz`, fixtures/helpers) and database seeds that were not present. | Fixed to describe the checked-in unit/integration tests and migrations. |
| Analysis data contract | It described strict schema implementation as future work even though the report schemas existed. | Fixed to describe the implementation. |
| Database contract | Migration SQL and repository queries match the documented tables/constraints on static inspection, but no PostgreSQL execution verified the claim. | Needs database validation. |
| API and SSE contracts | Routes and event code match the documented endpoint/event shapes on static inspection. HTTP behavior, headers, cancellation, and failure persistence were not fully exercised because local server binds were denied. | Partial. |

## Requirements coverage

| Area | Evidence | Result |
|---|---|---|
| Authentication schemas and crypto | Schema tests, token tests, and new real bcrypt hash/compare test. Login byte-length regression was red before the fix and green after. | Partial pass; PostgreSQL races, token consumption, and session revocation remain unverified. |
| Analysis metrics | Independent fixture assertions plus 100 fast-check generated submission arrays checked against reference counts/rates. Empty history, duplicates, sample thresholds, and rate bounds have focused tests. | Partial pass; not every requested edge case or large array was exercised. |
| Weakness detection | Existing deterministic engine tests cover sample threshold and relative signal rules. | Partial; confidence/tie/missing-topic adversarial cases are not comprehensive. |
| PostgreSQL repositories/migrations | Static migration/repository review only. `pg_isready` returned no response; `TEST_DATABASE_URL` is unset; server binaries were unavailable. | Not run. No real PostgreSQL integration tests are checked in. |
| HTTP/API | Existing HTTP tests cover application boundary, auth, profile, history, OAuth, rate limiting, CSRF, and analysis streaming. One application-boundary test now uses Supertest. | Not run to completion: integration suites attempted to bind and received `listen EPERM`. Tests also use fake repositories, so they do not prove SQL ownership or transaction behavior. |
| Codeforces | Controlled fetcher tests cover empty success, provider failure, retry, missing profile, and normalization. New schema regression covers extreme timestamps. | Partial; no live provider was used, and large responses/timeouts/rate-limit cases are incomplete. |
| Gemini | Controlled interpreter tests exercise JSON/schema/reference validation and retry behavior. | Partial; no live Gemini request or full adversarial prompt-injection scenario was run. |
| SSE | Unit tests cover report persistence before completion and cancellation paths. Existing route tests cover stream framing/order when executable. | Partial; HTTP stream tests were blocked, and database-failure/disconnect races were not verified end to end. There is no client-side chunk parser in this backend. |
| Property/fuzz testing | New fast-check property test ran 100 cases for valid submission arrays and independent activity-rate calculations. | Partial; arbitrary JSON and malformed request/provider fuzzing were not run. |
| Mutation testing | `stryker.config.mjs` targets analysis metrics, report/history services, AI references, auth crypto, and validation. | Not run. No mutation score or surviving-mutant review is available. |
| Performance/reliability | Static bounds include a 500,000-submission safety cap (5,000-row pages), 180-second shared cache/cold-load deadline, 5 MiB per-response cap, provider timeouts, and bounded retries. | Not measured; no concurrency, pool exhaustion, memory, or load test ran. |

## Test execution evidence

| Command | Result |
|---|---|
| `npm run test:unit -- --runInBand` | **Pass:** 18 suites, 54 tests on the latest verification run. Includes the bcrypt, timestamp, and property tests. |
| `npm test -- --runInBand` | **Incomplete:** 17 suites passed and 8 integration suites failed while binding local HTTP servers (`listen EPERM: operation not permitted 0.0.0.0`). Hook/test timeouts and “Server is not running” errors followed those bind failures. The run had 52 passed and 15 failed tests; failures were in the HTTP integration suites. This run preceded the Supertest rewrite of `app.test.ts`. |
| `npm run typecheck` | **Pass:** `tsc --noEmit`. |
| `npm run build` | **Pass:** `tsc -p tsconfig.build.json`. |
| `npm audit --omit=dev` | **Pass:** 0 known production dependency advisories. |
| `npm audit` | **Finding:** 24 moderate advisories, 0 high, 0 critical; all are in development/test dependencies and their transitive graph. Do not apply the suggested major downgrades blindly. |
| PostgreSQL readiness | **Not available:** local `pg_isready` reported no response; no `TEST_DATABASE_URL` was configured. |
| Stryker | **Not run:** configuration exists, but a mutation result was not produced. |

## Confirmed defects and fixes

### High — Overlong UTF-8 login passwords could alias a valid bcrypt password — Fixed

`loginSchema` previously used `.max(72)`, which counts JavaScript characters rather than UTF-8 bytes. Bcrypt v6 compared a 72-byte password and the same password with an additional byte as matching. A user whose password ended at byte 72 could therefore be authenticated by a longer value sharing that prefix.

`loginSchema` now checks `Buffer.byteLength(password, 'utf8') <= 72`. The regression test uses a 72-byte multibyte password and verifies that adding one byte is rejected. The focused test failed before the fix and passed afterward.

### Medium — Unrepresentable Codeforces timestamps passed validation — Fixed

`creationTimeSeconds` and `ratingUpdateTimeSeconds` previously accepted any non-negative integer. Extreme values passed Zod and then failed during ISO-date conversion. Codeforces integer fields now require safe integers; timestamps are capped at the last second representable by the report's four-digit year format. A regression test proves the extreme timestamp is rejected by both response schemas.

## Remaining findings and risks

### Medium — Email-enumeration timing needs verification

Signup and password-recovery responses use generic messages, but the existing-account path awaits SMTP delivery while the unknown-account path returns without sending. This creates an account-dependent response-time difference in source. Its practical exploitability was not measured with a controlled delayed mailer over HTTP because local HTTP tests could not bind. Use a durable asynchronous mail/outbox flow or otherwise equalize the observable response path, then verify with a fake delayed mail provider.

### Medium — Repository ownership and transaction guarantees lack PostgreSQL evidence

Repository SQL is parameterized and user-scoped on static review. Existing HTTP tests stub repositories, so they do not prove foreign-key/unique constraints, JSONB behavior, transaction rollback, concurrent verification, session deletion, or cross-user SQL isolation. Run migrations against a dedicated disposable PostgreSQL database and add repository integration tests before relying on these guarantees.

### Medium — Absolute session lifetime remains undecided

The session cookie uses a rolling 24-hour idle expiry. There is no absolute maximum age, and the security documentation lists that as a production decision. A continuously used or stolen session can therefore remain valid beyond 24 hours. Set and test an absolute authenticated-session lifetime before production.

### Medium — Development dependency advisories remain

`npm audit` reports 24 moderate findings in Jest/Stryker and transitive development packages; `npm audit --omit=dev` reports none. Review reachable test-tool advisories and update compatible versions or pin safe transitive releases. No forced remediation was applied because npm proposed major version changes that require compatibility review.

The install also warned that lifecycle scripts for `@google/genai`, `bcrypt`, `esbuild`, and `protobufjs` were not covered by npm's allow-scripts policy. The existing bcrypt binary passed the real hash/compare test, but a clean install/build with a reviewed minimum script allowlist was not verified.

### Informational — Audit breadth is incomplete

The mutation suite, PostgreSQL integration, endpoint-by-endpoint Supertest coverage, full SSE failure matrix, malformed-input fuzzing, prompt-injection fixtures, and performance/load checks remain to be run. The current test suite should not be treated as proof of the full acceptance list.

## Fixed audit infrastructure

- Upgraded Jest and ts-jest to a compatible pair and added Supertest, fast-check, and StrykerJS as development dependencies.
- Added `npm run test:unit` and `npm run test:mutation`.
- Added a unit-only Jest config, a 100-case independent metric property test, a real bcrypt test, an HTTP-boundary Supertest test, and a focused Stryker configuration.
- Added `.stryker-tmp/` to `.gitignore`.

## Recommendations

1. Run `npm run test:mutation` in an isolated CI worker and review surviving business-logic mutants.
2. Configure a dedicated disposable PostgreSQL test database; test migrations, actual repository methods, ownership, constraints, transactions, rollback, and concurrency.
3. Run HTTP/SSE tests in an environment that permits loopback binding; cover all documented endpoints and terminal failure/disconnect ordering.
4. Add delayed-mail enumeration tests and move account-dependent delivery out of the synchronous response path.
5. Decide and enforce an absolute session lifetime; verify production secret generation and shared rate-limit storage for multi-instance deployments.
6. Expand property/fuzz coverage to malformed usernames/emails, arbitrary JSON, unknown verdicts, invalid/missing Codeforces fields, extreme array sizes, and AI prompt-injection strings.
7. Triage moderate development dependency advisories without blindly downgrading Jest or Stryker.

## Follow-up verification

The following changes were made after the initial audit evidence above:

- Authentication and analysis emails now use the durable PostgreSQL `mail_outbox` with background retry and single-instance overlap guard; direct `MailService` remains available as transport adapter. A unit regression test holds both mail sends pending while signup and recovery return. Delivery failures are logged without including addresses or tokens.
- Authenticated sessions now carry a login timestamp and expire after seven days absolutely, in addition to the rolling 24-hour idle cookie expiry. Local/Google login initialize the timestamp; account linking does not refresh it. Expired sessions are destroyed when a protected route authenticates the request.
- HTTP integration tests use Supertest rather than application-owned TCP listeners. SSE durable background processing and explicit cancellation are tested through the controller and real analysis service/repository fakes.

Latest local verification:

| Command | Result |
|---|---|
| `npm test -- --runInBand` | **Latest reviewer verification (PR #6 head `e127c31`): Pass — 61 suites, 298 tests, including HTTP/SSE suites via Supertest. Follow-up auth/ops edits add focused coverage; re-run on final head for exact counts.** |
| `npm run typecheck` | **Pass (latest verification).** |
| `npm run build` | **Pass (latest verification).** |
| `npm run test:mutation` | **Completed:** 44.97% mutation score; 487 mutants killed, 380 survived, 216 had no coverage, and 71 errored. This is a signal for more focused assertions, not a passing mutation-quality gate. |

PostgreSQL-backed repository/migration tests and performance/load tests remain unavailable and unrun. No live Codeforces, Gemini, SMTP, or OAuth provider was contacted. The initial HTTP-bind blocker is resolved for the checked-in suite, but fake repositories still do not validate PostgreSQL ownership, transaction rollback, or concurrency.
