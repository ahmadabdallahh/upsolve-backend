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

function isTruthyFlag(value) {
    return ['true', '1', 'yes'].includes((value || '').trim().toLowerCase());
}

function resolveTestDatabaseUrl(env = process.env) {
    const explicitTestUrl = env.PG_TEST_DATABASE_URL?.trim();
    const fallbackUrl = env.DATABASE_URL?.trim();
    const databaseUrl = explicitTestUrl || fallbackUrl;
    if (!databaseUrl) {
        throw new Error('Set PG_TEST_DATABASE_URL before running npm run test:db.');
    }
    if (!isLocalUrl(databaseUrl) && !isTruthyFlag(env.TEST_DB_ALLOW_REMOTE)) {
        throw new Error(
            'Refusing to use non-local database URL for test:db (explicit or fallback). ' +
                'Set TEST_DB_ALLOW_REMOTE=true explicitly for a remote test database.',
        );
    }
    return databaseUrl;
}

module.exports = { isLocalHost, isLocalUrl, resolveTestDatabaseUrl };
