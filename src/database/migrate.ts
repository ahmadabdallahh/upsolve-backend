import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { z } from 'zod';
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
    const migrations = await readMigrations(resolve(process.cwd(), 'src/database/migrations'));
    const applied = await applyMigrations(pool, migrations);
    console.log(applied.length
      ? `Applied migrations: ${applied.join(', ')}`
      : 'Database schema is already up to date.');
  } finally {
    await pool.end();
  }
}

async function readMigrations(directory: string) {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(files.map(async (name) => ({
    name,
    sql: await readFile(resolve(directory, name), 'utf8'),
  })));
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown database migration error.';
  console.error(`Database migration failed: ${message}`);
  process.exitCode = 1;
});
