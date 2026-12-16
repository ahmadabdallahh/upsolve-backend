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

export function applyMigrations(pool: Pool, migrations: SqlMigration[]): Promise<string[]> {
  const ordered = orderMigrations(migrations);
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
