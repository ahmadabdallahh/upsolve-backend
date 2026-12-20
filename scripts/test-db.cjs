// Runs the real PostgreSQL persistence suite against PG_TEST_DATABASE_URL
// (or DATABASE_URL when the dedicated test variable is unset).
require('dotenv').config();

const { spawnSync } = require('node:child_process');

const explicitTestUrl = process.env.PG_TEST_DATABASE_URL?.trim();
const fallbackUrl = process.env.DATABASE_URL?.trim();
const databaseUrl = explicitTestUrl || fallbackUrl;
if (!databaseUrl) {
    console.error('Set PG_TEST_DATABASE_URL before running npm run test:db.');
    process.exit(1);
}
function normalizeHost(host) {
    return host
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
}
function isLocalHost(host) {
    return (
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host === '0.0.0.0' ||
        host.endsWith('.localhost')
    );
}
function isLocalUrl(value) {
    try {
        const parsed = new URL(value);
        if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) return false;
        const hosts = [parsed.hostname, ...parsed.searchParams.getAll('host').flatMap((entry) => entry.split(','))]
            .map(normalizeHost)
            .filter(Boolean);
        return hosts.length > 0 && hosts.every(isLocalHost);
    } catch {
        return false;
    }
}
if (
    !explicitTestUrl &&
    !isLocalUrl(databaseUrl) &&
    !['true', '1', 'yes'].includes((process.env.TEST_DB_ALLOW_REMOTE || '').toLowerCase())
) {
    console.error(
        'Refusing to use non-local DATABASE_URL for test:db. Set PG_TEST_DATABASE_URL or TEST_DB_ALLOW_REMOTE=true explicitly.',
    );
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
