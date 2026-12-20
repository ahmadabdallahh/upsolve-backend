import type { Pool, PoolClient } from 'pg';
import {
  applyMigrations,
  assertAppliedMigrations,
  concurrentIndexNames,
  migrationChecksum,
  orderMigrations,
} from '../../database/migration-runner';
import type { SqlMigration } from '../../database/migration-runner';
import { logger } from '../../utils/logger';

describe('database migration runner', () => {
  const migrations: SqlMigration[] = [
    { name: '002_google_oauth.sql', sql: 'ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;' },
    { name: '001_initial_schema.sql', sql: 'CREATE TABLE users (id uuid PRIMARY KEY);' },
  ];

  function mockPool(
    handler: (sql: string, values?: unknown[]) => { rows?: unknown[]; rowCount?: number } = () => ({}),
  ) {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        const result = handler(sql, values);
        return { rows: result.rows ?? [], rowCount: result.rowCount ?? result.rows?.length ?? 0 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;
    return { pool, client, calls };
  }

  it('orders migrations numerically and rejects ambiguous filenames', () => {
    expect(orderMigrations(migrations).map(({ name }) => name)).toEqual([
      '001_initial_schema.sql',
      '002_google_oauth.sql',
    ]);
    expect(() => orderMigrations([
      migrations[0]!,
      { ...migrations[0]! },
    ])).toThrow('Invalid or duplicate migration filename');
  });

  it('applies pending files with checksums inside one transaction and sets migration timeouts', async () => {
    const { pool, client, calls } = mockPool((sql) => {
      if (sql.includes('SELECT filename, checksum FROM schema_migrations')) return { rows: [] };
      return {};
    });

    await expect(applyMigrations(pool, migrations)).resolves.toEqual([
      '001_initial_schema.sql',
      '002_google_oauth.sql',
    ]);

    expect(calls[0]?.sql).toBe('BEGIN');
    expect(calls.some((call) => call.sql.includes('SET LOCAL statement_timeout'))).toBe(true);
    expect(calls.some((call) => call.sql.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(calls.some((call) => call.sql.includes('ADD COLUMN IF NOT EXISTS checksum'))).toBe(true);
    expect(calls.some((call) => call.sql === migrations[1]?.sql)).toBe(true);
    const inserts = calls.filter((call) => call.sql.includes('INSERT INTO schema_migrations'));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.values).toEqual([
      '001_initial_schema.sql',
      migrationChecksum(migrations[1]!.sql),
    ]);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('skips migrations already recorded in schema_migrations and verifies matching checksums', async () => {
    const { pool, client, calls } = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? {
          rows: [
            { filename: '001_initial_schema.sql', checksum: migrationChecksum(migrations[1]!.sql) },
            { filename: '002_google_oauth.sql', checksum: migrationChecksum(migrations[0]!.sql) },
          ],
        }
      : {});

    await expect(applyMigrations(pool, migrations)).resolves.toEqual([]);
    expect(calls.some((call) => call.sql === migrations[0]?.sql)).toBe(false);
    expect(calls.some((call) => call.sql === migrations[1]?.sql)).toBe(false);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('fails on migration checksum drift before applying new files', async () => {
    const { pool, calls } = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? { rows: [{ filename: '001_initial_schema.sql', checksum: '0'.repeat(64) }] }
      : {});

    await expect(applyMigrations(pool, migrations)).rejects.toThrow('Migration checksum mismatch');
    expect(calls.some((call) => call.sql === migrations[1]?.sql)).toBe(false);
    expect(calls.some((call) => call.sql.includes('INSERT INTO schema_migrations'))).toBe(false);
  });

  it('backfills legacy null checksums when migrating an existing database', async () => {
    const { pool, calls } = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? {
          rows: [
            { filename: '001_initial_schema.sql', checksum: null },
            { filename: '002_google_oauth.sql', checksum: null },
          ],
        }
      : {});

    await expect(applyMigrations(pool, migrations)).resolves.toEqual([]);
    const backfills = calls.filter((call) => call.sql.includes('UPDATE schema_migrations SET checksum'));
    expect(backfills).toHaveLength(2);
    expect(backfills[0]?.values).toEqual([
      '001_initial_schema.sql',
      migrationChecksum(migrations[1]!.sql),
    ]);
  });

  it('rolls back and records no migration when SQL fails', async () => {
    const { pool, calls } = mockPool((sql) => {
      if (sql === 'BROKEN MIGRATION') throw new Error('migration failure');
      return {};
    });

    await expect(applyMigrations(pool, [
      { name: '001_initial_schema.sql', sql: 'BROKEN MIGRATION' },
    ])).rejects.toThrow('migration failure');

    expect(calls.some((call) => call.sql === 'ROLLBACK')).toBe(true);
    expect(calls.some((call) => call.sql.includes('INSERT INTO schema_migrations'))).toBe(false);
  });

  it('runs CREATE INDEX CONCURRENTLY migrations outside a transaction with checksums and session timeouts', async () => {
    const { pool, client, calls } = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? { rows: [] }
      : {});

    await expect(applyMigrations(pool, [
      { name: '001_initial_schema.sql', sql: 'CREATE TABLE users (id uuid PRIMARY KEY);' },
      { name: '002_indexes.sql', sql: 'CREATE INDEX CONCURRENTLY idx_users ON users (id);' },
    ])).resolves.toEqual(['001_initial_schema.sql', '002_indexes.sql']);

    expect(calls.some((call) => call.sql.includes('SET statement_timeout'))).toBe(true);
    expect(calls.some((call) => call.sql === 'SELECT pg_advisory_lock($1)')).toBe(true);
    expect(calls.some((call) => call.sql.includes('CREATE INDEX CONCURRENTLY'))).toBe(true);
    expect(calls.some((call) => call.sql === 'SELECT pg_advisory_unlock($1)')).toBe(true);
    expect(calls.some((call) => call.sql.includes('RESET statement_timeout'))).toBe(true);
    expect(calls.filter((call) => call.sql === 'BEGIN')).toHaveLength(1);
    expect(calls.filter((call) => call.sql === 'COMMIT')).toHaveLength(1);
    const inserts = calls.filter((call) => call.sql.includes('INSERT INTO schema_migrations'));
    expect(inserts.map((call) => call.values?.[1])).toEqual([
      migrationChecksum('CREATE TABLE users (id uuid PRIMARY KEY);'),
      migrationChecksum('CREATE INDEX CONCURRENTLY idx_users ON users (id);'),
    ]);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('extracts concurrent index names from migration SQL', () => {
    expect(concurrentIndexNames(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_a ON t (a);\n' +
      'CREATE UNIQUE INDEX CONCURRENTLY "idx_b" ON t (b);',
    )).toEqual(['idx_a', 'idx_b']);
    expect(concurrentIndexNames('CREATE INDEX CONCURRENTLY idx_c ON t (c);')).toEqual(['idx_c']);
    expect(concurrentIndexNames('CREATE TABLE t (id int);')).toEqual([]);
  });

  it('drops an invalid leftover concurrent index before rerunning the migration', async () => {
    const { pool, calls } = mockPool((sql) => {
      if (sql.includes('SELECT filename, checksum FROM schema_migrations')) return { rows: [] };
      if (sql.includes('FROM pg_index i') && sql.includes('indisvalid = false')) {
        return { rows: [{ index_name: 'idx_users' }] };
      }
      return { rows: [] };
    });

    await expect(applyMigrations(pool, [
      { name: '001_indexes.sql', sql: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users ON users (id);' },
    ])).resolves.toEqual(['001_indexes.sql']);

    const dropIndex = calls.findIndex((call) => call.sql === 'DROP INDEX CONCURRENTLY IF EXISTS "idx_users"');
    const runMigration = calls.findIndex((call) => call.sql.includes('CREATE INDEX CONCURRENTLY'));
    expect(dropIndex).toBeGreaterThanOrEqual(0);
    expect(dropIndex).toBeLessThan(runMigration);
    expect(calls.some((call) => call.sql.includes('FROM unnest($1::text[])'))).toBe(true);
    expect(calls.some((call) => call.sql.includes('INSERT INTO schema_migrations'))).toBe(true);
  });

  it('refuses to record a concurrent migration when a created index is invalid or missing', async () => {
    const { pool, calls } = mockPool((sql) => {
      if (sql.includes('SELECT filename, checksum FROM schema_migrations')) return { rows: [] };
      if (sql.includes('FROM unnest($1::text[])')) {
        return { rows: [{ index_name: 'idx_users' }] };
      }
      return { rows: [] };
    });

    await expect(applyMigrations(pool, [
      { name: '001_indexes.sql', sql: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users ON users (id);' },
    ])).rejects.toThrow('left invalid or missing indexes: idx_users');
    expect(calls.some((call) => call.sql.includes('INSERT INTO schema_migrations'))).toBe(false);
  });

  it('warns loudly about applied migration rows with no matching file without failing', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const { pool, calls } = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
        ? {
            rows: [
              { filename: '001_initial_schema.sql', checksum: migrationChecksum(migrations[1]!.sql) },
              { filename: '002_google_oauth.sql', checksum: migrationChecksum(migrations[0]!.sql) },
              { filename: '019_byok_audit_and_security.sql', checksum: null },
              { filename: '019_perf_indexes.sql', checksum: null },
              { filename: '020_training_loop_security.sql', checksum: null },
            ],
          }
        : {});
      await expect(applyMigrations(pool, migrations)).resolves.toEqual([]);
      expect(warn).toHaveBeenCalledWith('database.migration_file_missing', {
        migration: '019_byok_audit_and_security.sql',
      });
      expect(warn).toHaveBeenCalledWith('database.migration_file_missing', {
        migration: '020_training_loop_security.sql',
      });
      expect(calls.some((call) => call.sql.includes('INSERT INTO schema_migrations'))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('verifies expected migrations are applied without mutating them or running DDL', async () => {
    const ordered = orderMigrations(migrations);
    const applied = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? {
          rows: ordered.map((migration) => ({
            filename: migration.name,
            checksum: migrationChecksum(migration.sql),
          })),
        }
      : {});
    await expect(assertAppliedMigrations(applied.pool, migrations)).resolves.toBeUndefined();
    expect(applied.calls.some((call) => /^(CREATE|ALTER|UPDATE|INSERT|DELETE)\b/i.test(call.sql.trim()))).toBe(false);

    const behind = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? { rows: [{ filename: '001_initial_schema.sql', checksum: migrationChecksum(migrations[1]!.sql) }] }
      : {});
    await expect(assertAppliedMigrations(behind.pool, migrations))
      .rejects.toThrow('Database schema is behind: missing migrations 002_google_oauth.sql');

    const drifted = mockPool((sql) => sql.includes('SELECT filename, checksum FROM schema_migrations')
      ? { rows: [{ filename: '001_initial_schema.sql', checksum: 'f'.repeat(64) }] }
      : {});
    await expect(assertAppliedMigrations(drifted.pool, migrations))
      .rejects.toThrow('Migration checksum mismatch');

    const missingTable = mockPool((sql) => {
      if (sql.includes('SELECT filename, checksum FROM schema_migrations')) {
        throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
      }
      return {};
    });
    await expect(assertAppliedMigrations(missingTable.pool, migrations))
      .rejects.toThrow('Database schema is behind');
  });

  it('supports explicit deployment rollouts with new migrations in name order', () => {
    expect(orderMigrations([
      { name: '037_share_token_compat.sql', sql: 'SELECT 1;' },
      { name: '034_pending_signup_password.sql', sql: 'SELECT 1;' },
    ]).map(({ name }) => name)).toEqual([
      '034_pending_signup_password.sql',
      '037_share_token_compat.sql',
    ]);
  });
});
