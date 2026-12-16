import type { Pool } from 'pg';
import { applyMigrations, orderMigrations } from '../../database/migration-runner';
import type { SqlMigration } from '../../database/migration-runner';

describe('database migration runner', () => {
  const migrations: SqlMigration[] = [
    { name: '002_google_oauth.sql', sql: 'ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;' },
    { name: '001_initial_schema.sql', sql: 'CREATE TABLE users (id uuid PRIMARY KEY);' },
  ];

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

  it('applies pending files and records them in one transaction', async () => {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        return sql.includes('SELECT filename FROM schema_migrations')
          ? { rows: [] }
          : { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;

    await expect(applyMigrations(pool, migrations)).resolves.toEqual([
      '001_initial_schema.sql',
      '002_google_oauth.sql',
    ]);

    expect(calls[0]?.sql).toBe('BEGIN');
    expect(calls[1]?.sql).toContain('pg_advisory_xact_lock');
    expect(calls[4]?.sql).toBe(migrations[1]?.sql);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('skips migrations already recorded in schema_migrations', async () => {
    const client = {
      query: jest.fn(async (sql: string) => sql.includes('SELECT filename FROM schema_migrations')
        ? { rows: [{ filename: '001_initial_schema.sql' }, { filename: '002_google_oauth.sql' }] }
        : { rows: [] }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;

    await expect(applyMigrations(pool, migrations)).resolves.toEqual([]);
    expect(client.query).not.toHaveBeenCalledWith(migrations[1]?.sql);
    expect(client.query).not.toHaveBeenCalledWith(migrations[0]?.sql);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('rolls back and records no migration when SQL fails', async () => {
    const queries: string[] = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        if (sql === 'BROKEN MIGRATION') throw new Error('migration failure');
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn().mockResolvedValue(client) } as unknown as Pool;

    await expect(applyMigrations(pool, [
      { name: '001_initial_schema.sql', sql: 'BROKEN MIGRATION' },
    ])).rejects.toThrow('migration failure');

    expect(queries).toContain('ROLLBACK');
    expect(queries.some((sql) => sql.includes('INSERT INTO schema_migrations'))).toBe(false);
  });
});
