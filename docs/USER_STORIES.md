# User stories

Priorities: **P0** is required for the first usable release; **P1** is important but can follow the core flow.

## Authentication

### AUTH-01 — Sign up (P0)

As a new user, I want to create an account so I can save my analyses.

- Accept a unique username, email, and password meeting documented validation.
- Hash the password with bcrypt; never return it or its hash.
- Create an unverified account and issue a single-use email-verification code.
- Return a non-enumerating acknowledgement; duplicate account attempts do not disclose which identifier exists.

### AUTH-02 — Verify email (P0)

As a registered user, I want to verify my email so I can authenticate.

- A valid, unexpired code for the account changes verification state once.
- Expired, consumed, exhausted, or incorrect codes do not verify the account.
- Verification attempts are bounded; success consumes the code atomically.

### AUTH-03 — Log in (P0)

As a verified user, I want to log in so my requests are associated with my account.

- Accept username or email and password.
- Reject invalid credentials with a generic response; unverified accounts cannot establish an authenticated session.
- Regenerate the session identifier on success and return only public profile fields.

### AUTH-04 — Log out (P0)

As an authenticated user, I want to end my session.

- Require authentication and CSRF validation.
- Destroy the server-side session and expire its cookie.
- Repeated logout without a valid session is an authentication failure (`AUTH_REQUIRED`), checked before CSRF token validation.

### AUTH-05 — Request password reset (P0)

As a user who cannot log in, I want a reset link so I can regain access.

- Accept an email address and return the same response whether or not an account exists.
- Generate a cryptographically random, single-use token with a bounded lifetime for existing accounts, including unverified accounts.
- Store only an HMAC-protected token representation; do not reveal token existence.

### AUTH-06 — Reset password (P0)

As a user with a valid reset token, I want to set a new password.

- Enforce password rules and consume the token atomically once.
- Hash the new password with bcrypt and revoke existing sessions.
- Invalid, expired, or consumed tokens fail without changing account credentials.

### AUTH-07 — Obtain CSRF token (P0)

As a browser client, I want a session-bound CSRF token to safely use cookie-authenticated requests.

- Return a token bound to the current server-side session.
- Unsafe requests require the token and an allowed `Origin`.

### AUTH-08 — Sign in with Google (P1)

As a user, I want to sign in with my Google account so I can use a verified identity without a local password.

- Use authorization code flow with PKCE, state, and nonce.
- Require a verified Google email; create a verified account when no account with that email exists.
- Never silently link Google to an existing local account; an authenticated user can link only the same verified email.
- Establish a regenerated server-side session and never expose provider tokens to the browser.

### AUTH-09 — Resend email verification (P1)

As an unverified user, I want another verification code so I can complete registration.

- Accept an email address and return a non-enumerating acknowledgement.
- Invalidate previous active verification codes and issue a fresh bounded-lifetime code.

## Users

### USER-01 — View profile (P0)

As an authenticated user, I want to see my account profile.

- Return only my own user ID, username, email, verification state, and creation time.
- Derive identity from the session; ignore caller-supplied user IDs.

### USER-02 — Update profile (P1)

As an authenticated user, I want to update my username.

- Accept only a validated username and update only the session user's row.
- A username conflict returns a stable conflict error; email and authentication fields are not editable through this endpoint.

## Codeforces and analysis

### ANALYSIS-01 — Submit Codeforces username (P0)

As a verified user, I want to submit a Codeforces handle to start an analysis.

- Validate the handle before contacting Codeforces.
- Create an owned analysis record and stream progress using POST + fetch SSE.
- Do not accept an owner/user ID from the request body.

### ANALYSIS-02 — Generate analysis (P0)

As a user, I want a report that combines reproducible activity metrics with useful AI interpretations.

- Validate Codeforces profile/submission/rating responses.
- Compute all metrics deterministically; pass only validated aggregates to the AI adapter.
- Persist a complete report only after final Zod validation.
- If AI section outputs report different model identifiers, fail the analysis with a stable model-consistency error.

### ANALYSIS-03 — Receive live updates (P0)

As a user, I want to see analysis progress while it runs.

- Emit the documented SSE events in order, with heartbeats while work is active.
- On client disconnect, abort work and mark the record cancelled without a partial report.
- Emit `complete` only after successful report persistence.

### ANALYSIS-04 — View graph data (P1)

As a user, I want chart-ready rating, topic, and difficulty data from a completed report.

- Return graph series derived from persisted validated metrics.
- Do not recalculate statistics differently from the analysis contract.

### ANALYSIS-05 — Browse analysis history (P0)

As a user, I want to browse my past analyses.

- Return only my records, in descending creation order, with bounded cursor pagination.
- Do not expose another user's records or include full report JSON in list results.

### ANALYSIS-06 — Retrieve a historical analysis (P0)

As a user, I want to reopen one of my saved reports.

- Return analysis state and full report only for an owned record.
- A missing or non-owned ID is indistinguishable as not found.
- Non-completed records never contain partial report content.

### ANALYSIS-07 — Delete an analysis (P1)

As an authenticated user, I want to remove one of my saved analyses.

- Delete only a record owned by the session user.
- A processing analysis cannot be deleted; it returns a conflict rather than racing the pipeline.
- Successful deletion removes the report and returns no content.
