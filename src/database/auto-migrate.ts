import type { Pool } from 'pg';
import { logger } from '../utils/logger';
import { readMigrationsForRuntime } from './migration-files';
import { applyMigrations, assertAppliedMigrations } from './migration-runner';

export async function runPendingMigrations(pool: Pool): Promise<string[]> {
  const migrations = await readMigrationsForRuntime();
  const applied = await applyMigrations(pool, migrations);
  if (applied.length > 0) logger.info('database.migrations_applied', { count: applied.length });
  return applied;
}

export async function assertSchemaCurrent(pool: Pool): Promise<void> {
  const migrations = await readMigrationsForRuntime();
  await assertAppliedMigrations(pool, migrations);
}

export async function ensureSchema(
  pool: Pool,
  options: { runMigrations: boolean },
): Promise<string[]> {
  if (options.runMigrations) return runPendingMigrations(pool);
  await assertSchemaCurrent(pool);
  return [];
}
