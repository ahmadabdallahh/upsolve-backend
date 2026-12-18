import type { Pool } from 'pg';
import { logger } from '../utils/logger';
import { readMigrationsForRuntime } from './migration-files';
import { applyMigrations } from './migration-runner';

export async function runPendingMigrations(pool: Pool): Promise<string[]> {
  const migrations = await readMigrationsForRuntime();
  const applied = await applyMigrations(pool, migrations);
  if (applied.length > 0) logger.info('database.migrations_applied', { count: applied.length });
  return applied;
}
