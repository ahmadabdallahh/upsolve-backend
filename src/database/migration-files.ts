import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { SqlMigration } from './migration-runner';

export const MIGRATIONS_DIRECTORY = 'src/database/migrations';
export const BUILT_MIGRATIONS_DIRECTORY = 'dist/database/migrations';

export async function readMigrations(directory = resolve(process.cwd(), MIGRATIONS_DIRECTORY)): Promise<SqlMigration[]> {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(files.map(async (name) => ({
    name,
    sql: await readFile(resolve(directory, name), 'utf8'),
  })));
}

export async function readMigrationsForRuntime(): Promise<SqlMigration[]> {
  for (const directory of [MIGRATIONS_DIRECTORY, BUILT_MIGRATIONS_DIRECTORY]) {
    try {
      return await readMigrations(resolve(process.cwd(), directory));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  throw new Error('No migration directory found.');
}
