import {
    DEMO_ACCOUNTS,
    assertSafeE2eDatabase,
    cleanupDemoAccounts,
    databaseUrlHost,
    isLocalDatabaseUrl,
    resolveDemoPassword,
    shouldSeedDemo,
} from '../../../scripts/e2e-guards';

describe('E2E database and seed guards', () => {
    it('recognizes local PostgreSQL hosts only', () => {
        expect(isLocalDatabaseUrl('postgresql://u:p@localhost:5432/app')).toBe(true);
        expect(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:5432/app')).toBe(true);
        expect(isLocalDatabaseUrl('postgresql://u:p@[::1]:5432/app')).toBe(true);
        expect(isLocalDatabaseUrl('postgresql://u:p@db.localhost:5432/app')).toBe(true);
        expect(isLocalDatabaseUrl('postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres')).toBe(false);
        expect(isLocalDatabaseUrl('not-a-url')).toBe(false);
        expect(databaseUrlHost('mysql://u:p@localhost/app')).toBeNull();
    });

    it('hard-fails remote databases unless E2E_ALLOW_REMOTE_DB=true', () => {
        const remoteUrl = 'postgresql://u:p@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';
        expect(() => assertSafeE2eDatabase({ DATABASE_URL: remoteUrl }))
            .toThrow('Refusing to run the E2E backend against non-local database host');
        expect(assertSafeE2eDatabase({ DATABASE_URL: remoteUrl, E2E_ALLOW_REMOTE_DB: 'true' }))
            .toEqual({ databaseUrl: remoteUrl, remote: true });
        expect(() => assertSafeE2eDatabase({}))
            .toThrow('DATABASE_URL is required');
        expect(assertSafeE2eDatabase({ DATABASE_URL: 'postgresql://u:p@localhost:5432/app' }))
            .toMatchObject({ remote: false });
    });

    it('requires explicit opt-in seeding and generates a fresh password unless overridden', () => {
        expect(shouldSeedDemo({})).toBe(false);
        expect(shouldSeedDemo({ E2E_SEED_DEMO: 'false' })).toBe(false);
        expect(shouldSeedDemo({ E2E_SEED_DEMO: 'true' })).toBe(true);
        expect(shouldSeedDemo({ E2E_SEED_DEMO: ' TRUE ' })).toBe(true);

        const first = resolveDemoPassword({});
        const second = resolveDemoPassword({});
        expect(first).not.toBe(second);
        expect(first.length).toBeGreaterThanOrEqual(32);
        expect(resolveDemoPassword({ E2E_DEMO_PASSWORD: 'chosen-password' })).toBe('chosen-password');
    });

    it('removes only known demo rows in one transaction', async () => {
        const calls: Array<{ sql: string; values?: unknown[] }> = [];
        const client = {
            query: jest.fn(async (sql: string, values?: unknown[]) => {
                calls.push({ sql, values });
                return { rowCount: sql.startsWith('DELETE FROM users') ? 3 : sql.startsWith('DELETE FROM demo_accounts') ? 3 : 0 };
            }),
            release: jest.fn(),
        };
        const pool = { connect: jest.fn(async () => client) };
        await expect(cleanupDemoAccounts(pool as never)).resolves.toEqual({ users: 3, demoRows: 3 });
        expect(calls[0]?.sql).toBe('BEGIN');
        expect(calls.at(-1)?.sql).toBe('COMMIT');
        const usernames = DEMO_ACCOUNTS.map((account) => account.username);
        expect(calls.find((call) => call.sql.includes('DELETE FROM users'))?.values).toEqual([usernames]);
        expect(calls.find((call) => call.sql.includes('DELETE FROM demo_accounts'))?.values).toEqual([usernames]);
        expect(client.release).toHaveBeenCalled();
    });
});
