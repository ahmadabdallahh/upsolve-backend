import type { Pool } from 'pg';
import { inTransaction } from './transaction';

const MIGRATION_LOCK_ID = 1_129_257_289;
const MIGRATION_NAME_PATTERN = /^\d{3}_[a-z0-9_]+\.sql$/;

export interface SqlMigration {
  name: string;
  sql: string;
}

interface AppliedMigrationRow {
  filename: string;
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

export async function applyMigrations(pool: Pool, migrations: SqlMigration[]): Promise<string[]> {
  const ordered = orderMigrations(migrations);
  if (ordered.some((migration) => requiresOutsideTransaction(migration.sql))) {
    return applyMigrationsWithConcurrent(pool, ordered);
  }
  return inTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const result = await client.query<AppliedMigrationRow>(
      'SELECT filename FROM schema_migrations',
    );
    const appliedNames = new Set(result.rows.map(({ filename }) => filename));
    const newlyApplied: string[] = [];

    for (const migration of ordered) {
      if (appliedNames.has(migration.name)) continue;
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [migration.name]);
      newlyApplied.push(migration.name);
    }
    return newlyApplied;
  });
}

async function applyMigrationsWithConcurrent(
  pool: Pool,
  ordered: SqlMigration[],
): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const result = await client.query<AppliedMigrationRow>(
      'SELECT filename FROM schema_migrations',
    );
    const appliedNames = new Set(result.rows.map(({ filename }) => filename));
    const newlyApplied: string[] = [];

    for (const migration of ordered) {
      if (appliedNames.has(migration.name)) continue;
      if (requiresOutsideTransaction(migration.sql)) {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [migration.name]);
      } else {
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [migration.name]);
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
    client.release(false);
  }
}
