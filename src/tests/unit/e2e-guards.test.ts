import {
    DEMO_ACCOUNTS,
    assertDemoAccountsAllowed,
    assertSafeE2eDatabase,
    cleanupDemoAccounts,
    databaseUrlHost,
    isLocalDatabaseUrl,
    resolveDemoPassword,
    shouldPrintDemoPassword,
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
        expect(isLocalDatabaseUrl('postgresql://u:p@localhost:5432/app?host=localhost')).toBe(true);
        expect(isLocalDatabaseUrl('postgresql://u:p@localhost:5432/app?host=db.example.com')).toBe(false);
        expect(isLocalDatabaseUrl('postgresql://u:p@db.example.com:5432/app?host=localhost')).toBe(false);
        expect(databaseUrlHost('postgresql://u:p@localhost:5432/app?host=db.example.com'))
            .toBe('db.example.com');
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
        expect(() => assertSafeE2eDatabase({
            DATABASE_URL: 'postgresql://u:p@localhost:5432/app?host=remote.example.com',
        })).toThrow('Refusing to run the E2E backend against non-local database host');
        expect(() => assertSafeE2eDatabase({
            DATABASE_URL: 'postgresql://u:p@localhost:5432/app?host=localhost,remote.example.com',
        })).toThrow('Refusing to run the E2E backend against non-local database host');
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
        expect(() => resolveDemoPassword({ E2E_DEMO_PASSWORD: 'short' }))
            .toThrow('E2E_DEMO_PASSWORD must be at least 12 characters long');
        expect(shouldPrintDemoPassword({})).toBe(false);
        expect(shouldPrintDemoPassword({ E2E_PRINT_DEMO_PASSWORD: 'true' })).toBe(true);
        expect(shouldPrintDemoPassword({ E2E_PRINT_DEMO_PASSWORD: '1' })).toBe(true);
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

    it('refuses demo account seeding in production runtimes', () => {
        expect(() => assertDemoAccountsAllowed({ NODE_ENV: 'development' })).not.toThrow();
        expect(() => assertDemoAccountsAllowed({ NODE_ENV: 'production' }))
            .toThrow('Demo accounts may only be seeded outside production');
        expect(() => assertDemoAccountsAllowed({ NODE_ENV: 'development', VERCEL_ENV: 'production' }))
            .toThrow('Demo accounts may only be seeded outside production');
    });
});
