// Runs the real PostgreSQL persistence suite against PG_TEST_DATABASE_URL
// (or DATABASE_URL when the dedicated test variable is unset).
require('dotenv').config();

const { spawnSync } = require('node:child_process');
const { resolveTestDatabaseUrl } = require('./test-db-guards.cjs');

let databaseUrl;
try {
    databaseUrl = resolveTestDatabaseUrl(process.env);
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
}

const result = spawnSync(process.execPath, [require.resolve('jest/bin/jest'), '--runInBand', 'src/tests/db'], {
    stdio: 'inherit',
    env: {
        ...process.env,
        PG_TEST_DATABASE_URL: databaseUrl,
    },
});

process.exit(result.status ?? 1);
