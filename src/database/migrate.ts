import 'dotenv/config';
import { Pool } from 'pg';
import { z } from 'zod';
import { readMigrations } from './migration-files';
import { applyMigrations } from './migration-runner';

const databaseUrlSchema = z.string().url().refine((value) => {
  const protocol = new URL(value).protocol;
  return protocol === 'postgres:' || protocol === 'postgresql:';
}, 'DATABASE_URL must use PostgreSQL.');

async function main(): Promise<void> {
  const parsedUrl = databaseUrlSchema.safeParse(process.env.DATABASE_URL);
  if (!parsedUrl.success) throw new Error('DATABASE_URL is missing or invalid.');

  const pool = new Pool({ connectionString: parsedUrl.data });
  try {
    const migrations = await readMigrations();
    const applied = await applyMigrations(pool, migrations);
    console.log(applied.length
      ? `Applied migrations: ${applied.join(', ')}`
      : 'Database schema is already up to date.');
  } finally {
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown database migration error.';
  console.error(`Database migration failed: ${message}`);
  process.exitCode = 1;
});
