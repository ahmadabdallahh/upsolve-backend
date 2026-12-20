import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { inTransaction } from './transaction';
import { logger } from '../utils/logger';

const MIGRATION_LOCK_ID = 1_129_257_289;
const MIGRATION_NAME_PATTERN = /^\d{3}_[a-z0-9_]+\.sql$/;
const MIGRATION_SESSION_TIMEOUT_SQL = `
  SET statement_timeout = '900000';
  SET lock_timeout = '15000';
  SET idle_in_transaction_session_timeout = '900000'
`;
const MIGRATION_LOCAL_TIMEOUT_SQL = `
  SET LOCAL statement_timeout = '900000';
  SET LOCAL lock_timeout = '15000';
  SET LOCAL idle_in_transaction_session_timeout = '900000'
`;
const MIGRATION_TIMEOUT_RESET_SQL = `
  RESET statement_timeout;
  RESET lock_timeout;
  RESET idle_in_transaction_session_timeout
`;

export interface SqlMigration {
  name: string;
  sql: string;
}

interface AppliedMigrationRow {
  filename: string;
  checksum: string | null;
}

export function orderMigrations(migrations: SqlMigration[]): SqlMigration[] {
  const ordered = [...migrations].sort((left, right) => left.name.localeCompare(right.name));
  const names = new Set<string>();

  for (const migration of ordered) {
    if (!MIGRATION_NAME_PATTERN.test(migration.name) || names.has(migration.name)) {
      throw new Error(`Invalid or duplicate migration filename: ${migration.name}`);
    }
    names.add(migration.name);
  }
  return ordered;
}

export function requiresOutsideTransaction(sql: string): boolean {
  return /\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX|REINDEX)\s+CONCURRENTLY\b/i.test(sql);
}

const CREATE_INDEX_CONCURRENTLY_PATTERN =
  /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?[A-Za-z_][A-Za-z0-9_$]*"?)\.)?("?[A-Za-z_][A-Za-z0-9_$]*"?)/gi;

export function concurrentIndexNames(sql: string): string[] {
  const names: string[] = [];
  for (const match of sql.matchAll(CREATE_INDEX_CONCURRENTLY_PATTERN)) {
    const raw = match[1];
    if (!raw) continue;
    const name = raw.replace(/^"|"$/g, '');
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function migrationChecksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

function checksumMap(migrations: SqlMigration[]): Map<string, string> {
  return new Map(migrations.map((migration) => [migration.name, migrationChecksum(migration.sql)]));
}

async function ensureSchemaMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now(),
      checksum text
    )
  `);
  await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text');
}

async function loadAppliedMigrations(client: PoolClient): Promise<AppliedMigrationRow[]> {
  const result = await client.query<AppliedMigrationRow>(
    'SELECT filename, checksum FROM schema_migrations',
  );
  return result.rows;
}

async function verifyAppliedChecksums(
  client: PoolClient,
  rows: AppliedMigrationRow[],
  checksums: Map<string, string>,
  options: { backfill: boolean },
): Promise<void> {
  for (const row of rows) {
    const expected = checksums.get(row.filename);
    if (!expected) {
      // Why: legacy production rows were renamed/deleted; warn loudly but do not
      // fail deploys for historical orphan records (including null checksums).
      logger.warn('database.migration_file_missing', { migration: row.filename });
      continue;
    }
    if (row.checksum === null) {
      if (options.backfill) {
        await client.query(
          'UPDATE schema_migrations SET checksum = $2 WHERE filename = $1 AND checksum IS NULL',
          [row.filename, expected],
        );
      }
      continue;
    }
    if (row.checksum !== expected) {
      throw new Error(
        `Migration checksum mismatch for ${row.filename}: expected ${expected}, applied ${row.checksum}.`,
      );
    }
  }
}

export async function applyMigrations(pool: Pool, migrations: SqlMigration[]): Promise<string[]> {
  const ordered = orderMigrations(migrations);
  const checksums = checksumMap(ordered);
  if (ordered.some((migration) => requiresOutsideTransaction(migration.sql))) {
    return applyMigrationsWithConcurrent(pool, ordered, checksums);
  }
  return inTransaction(pool, async (client) => {
    await client.query(MIGRATION_LOCAL_TIMEOUT_SQL);
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    await ensureSchemaMigrationsTable(client);
    const rows = await loadAppliedMigrations(client);
    await verifyAppliedChecksums(client, rows, checksums, { backfill: true });
    const appliedNames = new Set(rows.map(({ filename }) => filename));
    const newlyApplied: string[] = [];

    for (const migration of ordered) {
      if (appliedNames.has(migration.name)) continue;
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
        [migration.name, checksums.get(migration.name)],
      );
      newlyApplied.push(migration.name);
    }
    return newlyApplied;
  });
}

async function applyMigrationsWithConcurrent(
  pool: Pool,
  ordered: SqlMigration[],
  checksums: Map<string, string>,
): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query(MIGRATION_SESSION_TIMEOUT_SQL);
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await ensureSchemaMigrationsTable(client);
    const rows = await loadAppliedMigrations(client);
    await verifyAppliedChecksums(client, rows, checksums, { backfill: true });
    const appliedNames = new Set(rows.map(({ filename }) => filename));
    const newlyApplied: string[] = [];

    for (const migration of ordered) {
      if (appliedNames.has(migration.name)) continue;
      const checksum = checksums.get(migration.name);
      if (requiresOutsideTransaction(migration.sql)) {
        const createdIndexes = concurrentIndexNames(migration.sql);
        if (createdIndexes.length > 0) {
          // Why: a killed CREATE INDEX CONCURRENTLY leaves an INVALID index that IF NOT EXISTS skips.
          const invalid = await client.query<{ index_name?: string; relname?: string }>(
            `SELECT c.relname AS index_name
             FROM pg_index i
             JOIN pg_class c ON c.oid = i.indexrelid
             WHERE c.relname = ANY($1::text[]) AND i.indisvalid = false`,
            [createdIndexes],
          );
          for (const row of invalid.rows) {
            const name = row.index_name ?? row.relname;
            if (name) await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${quoteIdentifier(name)}`);
          }
        }
        await client.query(migration.sql);
        if (createdIndexes.length > 0) {
          const invalidOrMissing = await client.query<{ index_name?: string; name?: string; relname?: string }>(
            `SELECT expected.name AS index_name
             FROM unnest($1::text[]) AS expected(name)
             LEFT JOIN pg_class c ON c.relname = expected.name
             LEFT JOIN pg_index i ON i.indexrelid = c.oid
             WHERE c.oid IS NULL OR i.indisvalid IS NOT TRUE`,
            [createdIndexes],
          );
          if (invalidOrMissing.rows.length > 0) {
            throw new Error(
              `Concurrent migration ${migration.name} left invalid or missing indexes: ` +
                `${invalidOrMissing.rows
                  .map((row) => row.index_name ?? row.name ?? row.relname ?? 'unknown')
                  .join(', ')}.`,
            );
          }
        }
        await client.query(
          'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
          [migration.name, checksum],
        );
      } else {
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)',
            [migration.name, checksum],
          );
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      newlyApplied.push(migration.name);
    }
    return newlyApplied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => undefined);
    await client.query(MIGRATION_TIMEOUT_RESET_SQL).catch(() => undefined);
    client.release(false);
  }
}

export async function assertAppliedMigrations(
  pool: Pool,
  migrations: SqlMigration[],
): Promise<void> {
  const ordered = orderMigrations(migrations);
  const checksums = checksumMap(ordered);
  const client = await pool.connect();
  try {
    // Why: assert/readiness path must be read-only (no CREATE/ALTER DDL).
    let rows: AppliedMigrationRow[];
    try {
      rows = await loadAppliedMigrations(client);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === '42P01' || code === '42703') {
        throw new Error('Database schema is behind: schema_migrations table or checksum column is missing.', { cause: error });
      }
      throw error;
    }
    await verifyAppliedChecksums(client, rows, checksums, { backfill: false });
    const appliedNames = new Set(rows.map(({ filename }) => filename));
    const missing = ordered.filter((migration) => !appliedNames.has(migration.name));
    if (missing.length > 0) {
      throw new Error(
        `Database schema is behind: missing migrations ${missing.map(({ name }) => name).join(', ')}.`,
      );
    }
  } finally {
    client.release(false);
  }
}
