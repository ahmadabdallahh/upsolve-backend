import { readFile } from 'node:fs/promises';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readMigrationsForRuntime } from '../../database/migration-files';

describe('migration file discovery', () => {
  let root: string;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'upsolve-migrations-'));
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(root, { recursive: true, force: true });
  });

  it('skips empty and missing directories until it finds sql files', async () => {
    const empty = join(root, 'empty');
    const valid = join(root, 'valid');
    await mkdir(empty);
    await mkdir(valid);
    await writeFile(join(valid, '001_test.sql'), 'SELECT 1;', 'utf8');

    await expect(readMigrationsForRuntime([
      join(root, 'missing'),
      empty,
      valid,
    ])).resolves.toEqual([{ name: '001_test.sql', sql: 'SELECT 1;' }]);
  });

  it('finds module-relative migrations from another working directory', async () => {
    process.chdir(root);

    const migrations = await readMigrationsForRuntime();

    expect(migrations.length).toBeGreaterThan(0);
    expect(migrations.some(({ name }) => name === '001_initial_schema.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '013_rbac_demo_accounts.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '015_audit_fixes.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '016_training_plans.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '017_training_sync.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '018_ops_progress_fencing.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '019_ai_user_daily_usage.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '020_byok_audit_and_security.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '021_perf_indexes.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '022_training_loop_security.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '023_account_export_and_auth_hardening.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '024_avatar_processed_marker.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '026_analysis_stale_lease_index.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '027_analysis_history_millis_index.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '028_share_expiry.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '029_prehijack_backfill.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '033_mail_outbox_headers.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '034_pending_signup_password.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '035_login_lockout.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '036_demo_account_password_hash.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '037_share_token_compat.sql')).toBe(true);
    expect(migrations.some(({ name }) => name === '021_perf_indexes.sql')).toBe(true);
  });

  it('033 adds nullable mail_outbox headers jsonb', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/033_mail_outbox_headers.sql'),
      'utf8',
    );
    expect(sql).toContain('ALTER TABLE mail_outbox');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS headers jsonb');
    expect(sql).toContain("jsonb_typeof(headers) = 'object'");
  });

  it('026 indexes stale pending/processing lease expiry with a partial index', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/026_analysis_stale_lease_index.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS analyses_stale_lease_idx');
    expect(sql).toContain('ON analyses (lease_expires_at)');
    expect(sql).toContain("WHERE status IN ('pending', 'processing')");
  });

  it('027 adds the immutable milliseconds history expression index', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/027_analysis_history_millis_index.sql'),
      'utf8',
    );
    expect(sql).toContain('CREATE INDEX CONCURRENTLY IF NOT EXISTS analyses_user_history_millis_idx');
    expect(sql).toContain(
      "ON analyses (user_id, date_trunc('milliseconds', created_at AT TIME ZONE 'UTC') DESC, id DESC)",
    );
  });

  it('032 stores only encrypted share tokens and adds a unique token_hash index', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/032_share_token_ciphertext.sql'),
      'utf8',
    );
    expect(sql).toContain('DELETE FROM analysis_shares');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS token_ciphertext');
    expect(sql).toContain('ALTER COLUMN token_ciphertext SET NOT NULL');
    expect(sql).toContain('DROP COLUMN IF EXISTS token');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS analysis_shares_token_hash_uidx');
  });

  it('migration 013 creates only the demo_accounts table without plaintext seed rows', async () => {
    const sql = await readFile(join(__dirname, '../../database/migrations/013_rbac_demo_accounts.sql'), 'utf8');
    expect(sql).toContain('CREATE TABLE demo_accounts');
    expect(sql).not.toMatch(/\bINSERT\b/i);
    expect(sql).not.toContain('DemoPass123!');
  });
});

describe('hardening migrations', () => {
  it('036 renames the demo_accounts plaintext-looking column to password_hash', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/036_demo_account_password_hash.sql'),
      'utf8',
    );
    expect(sql).toContain('RENAME COLUMN password TO password_hash');
  });

  it('037 restores nullable legacy share columns for deploy/rollback compatibility', async () => {
    const sql = await readFile(
      join(__dirname, '../../database/migrations/037_share_token_compat.sql'),
      'utf8',
    );
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS token varchar(64)');
    expect(sql).toContain('ALTER COLUMN token_ciphertext DROP NOT NULL');
    expect(sql).toContain('ALTER COLUMN token_hash DROP NOT NULL');
    expect(sql).toContain('analysis_shares_token_uidx');
  });
});
