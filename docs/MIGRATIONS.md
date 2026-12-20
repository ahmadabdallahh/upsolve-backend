# Migration history and rollout notes

Migrations live in `src/database/migrations/` and are applied in filename order by
`npm run db:migrate` (the manually dispatched production workflow) or by local
`npm run db:seed` / non-Vercel startup. Applied filenames and SHA-256 checksums are
recorded in `schema_migrations`. **Never edit a migration that has been applied in
production**; add a new numbered migration instead.

## Numbering gaps: 025 and 030

The repository sequence intentionally has gaps at `025` and `030`:

`001..024`, `026..029`, `031..033`, `034..037`

No SQL file was shipped in this repository under those two names after the earlier
migration renumbering; the gap is preserved so existing production filenames and
checksums stay stable. Do not reuse `025` or `030`; new migrations continue from `037`.

## Legacy orphan rows in production `schema_migrations`

Some production databases contain historical rows whose filenames no longer exist in
the repository, with `checksum = NULL`:

- `019_byok_audit_and_security.sql`
- `019_perf_indexes.sql`
- `020_training_loop_security.sql`

These predate the current numbering (`020_byok_audit_and_security.sql`,
`021_perf_indexes.sql`, `022_training_loop_security.sql`). The runner logs a warning
(`database.migration_file_missing`, with the filename) for every applied filename that
has no matching local file, but does **not** fail the deploy. Current checksums are
still verified and new files still apply normally.

## New migrations in this round

- `034_pending_signup_password.sql` — adds `users.pending_password_hash`. Signup
  passwords stay pending until email verification promotes them, and signup
  collisions move the pending password to the latest signup while respecting the claim
  cooldown.
- `035_login_lockout.sql` — adds `users.failed_login_attempts` and
  `users.locked_until`, plus the `account_locked` auth event type.
- `036_demo_account_password_hash.sql` — renames the legacy `demo_accounts.password`
  column to `password_hash` (the values were already bcrypt hashes). Migration `013`
  is unchanged for checksum compatibility.
- `037_share_token_compat.sql` — restores a nullable legacy `analysis_shares.token`
  column with a partial unique index and relaxes `token_ciphertext`/`token_hash` to
  nullable so either the pre-032 or post-032 application version can read and write
  during rollout/rollback. New code continues to fill ciphertext + hash.

## Rollout order (especially destructive migration 032)

Migration `032_share_token_ciphertext.sql` deletes legacy plaintext share rows and
drops the plaintext `token` column. Treat it as a maintenance-window migration:
back up `analysis_shares` first, apply `032` followed immediately by `037` before
deploying application code, then deploy. With `037` in place the legacy `token`
column and the new columns are both nullable, so a rollback to the previous
application version still reads and writes shares. Once all old instances are drained,
a later cleanup migration may drop the legacy `token` column again.

Production runtime requests never run DDL, even if `RUN_RUNTIME_MIGRATIONS=true` is
inherited: `api/index.ts` treats Vercel production (`VERCEL_ENV=production` or
`VERCEL=1`) as assert-only. `assertSchemaCurrent` is read-only (no `CREATE TABLE` /
`ALTER TABLE`); it fails closed with `DATABASE_MIGRATION_FAILED` if the table, column,
or expected migrations are missing. Preview environments may explicitly opt into
runtime migrations/background maintenance only when pointed at their separate preview
database.
