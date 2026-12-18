import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { SqlMigration } from './migration-runner';

export const MIGRATIONS_DIRECTORY = 'src/database/migrations';
export const BUILT_MIGRATIONS_DIRECTORY = 'dist/database/migrations';

function runtimeMigrationDirectories(): string[] {
  return [...new Set([
    resolve(__dirname, 'migrations'),
    resolve(process.cwd(), MIGRATIONS_DIRECTORY),
    resolve(process.cwd(), BUILT_MIGRATIONS_DIRECTORY),
  ])];
}

export async function readMigrations(
  directory = resolve(__dirname, 'migrations'),
): Promise<SqlMigration[]> {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort();
  return Promise.all(files.map(async (name) => ({
    name,
    sql: await readFile(resolve(directory, name), 'utf8'),
  })));
}

export async function readMigrationsForRuntime(
  directories = runtimeMigrationDirectories(),
): Promise<SqlMigration[]> {
  for (const directory of directories) {
    try {
      const migrations = await readMigrations(directory);
      if (migrations.length > 0) return migrations;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  throw new Error('No migration directory found.');
}
