import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

export const DEMO_ACCOUNTS = [
    { role: 'admin', username: 'rbac_demo_admin', email: 'rbac_demo_admin@example.com' },
    { role: 'coach', username: 'rbac_demo_coach', email: 'rbac_demo_coach@example.com' },
    { role: 'user', username: 'rbac_demo_student', email: 'rbac_demo_student@example.com' },
] as const;

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

function isTruthyFlag(value: string | undefined): boolean {
    return ['true', '1', 'yes'].includes(value?.trim().toLowerCase() ?? '');
}

function normalizeHost(host: string): string {
    return host
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
}

function isLocalHost(host: string): boolean {
    return LOCAL_DB_HOSTS.has(host) || host.endsWith('.localhost');
}

function databaseUrlHosts(databaseUrl: string): string[] | null {
    try {
        const parsed = new URL(databaseUrl);
        if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) return null;
        const hosts = [parsed.hostname, ...parsed.searchParams.getAll('host').flatMap((value) => value.split(','))]
            .map(normalizeHost)
            .filter(Boolean);
        return Array.from(new Set(hosts));
    } catch {
        return null;
    }
}

export function databaseUrlHost(databaseUrl: string): string | null {
    const hosts = databaseUrlHosts(databaseUrl);
    if (!hosts || hosts.length === 0) return null;
    // Why: libpq-style ?host= can override the URL hostname, so surface the non-local one first.
    return hosts.find((host) => !isLocalHost(host)) ?? hosts[0] ?? null;
}

export function isLocalDatabaseUrl(databaseUrl: string): boolean {
    const hosts = databaseUrlHosts(databaseUrl);
    if (!hosts || hosts.length === 0) return false;
    return hosts.every(isLocalHost);
}

export function assertSafeE2eDatabase(input: Record<string, string | undefined> = process.env): {
    databaseUrl: string;
    remote: boolean;
} {
    const databaseUrl = input.DATABASE_URL?.trim();
    if (!databaseUrl) throw new Error('DATABASE_URL is required for the E2E backend.');
    const host = databaseUrlHost(databaseUrl);
    if (host === null) {
        throw new Error('DATABASE_URL must be a valid postgres/postgresql URL before running the E2E backend.');
    }
    const local = isLocalDatabaseUrl(databaseUrl);
    if (!local && !isTruthyFlag(input.E2E_ALLOW_REMOTE_DB)) {
        throw new Error(
            `Refusing to run the E2E backend against non-local database host "${host}". ` +
                'Set E2E_ALLOW_REMOTE_DB=true to explicitly allow a remote database.',
        );
    }
    return { databaseUrl, remote: !local };
}

export function shouldSeedDemo(input: Record<string, string | undefined> = process.env): boolean {
    return input.E2E_SEED_DEMO?.trim().toLowerCase() === 'true';
}

export function assertDemoAccountsAllowed(input: Record<string, string | undefined> = process.env): void {
    const nodeEnv = input.NODE_ENV?.trim().toLowerCase();
    const vercelEnv = input.VERCEL_ENV?.trim().toLowerCase();
    if (nodeEnv === 'production' || vercelEnv === 'production') {
        throw new Error('Demo accounts may only be seeded outside production (NODE_ENV/VERCEL_ENV != production).');
    }
}

export function resolveDemoPassword(input: Record<string, string | undefined> = process.env): string {
    const override = input.E2E_DEMO_PASSWORD?.trim();
    if (override) {
        if (override.length < 12) {
            throw new Error('E2E_DEMO_PASSWORD must be at least 12 characters long.');
        }
        return override;
    }
    return randomBytes(24).toString('base64url');
}

export function shouldPrintDemoPassword(input: Record<string, string | undefined> = process.env): boolean {
    return isTruthyFlag(input.E2E_PRINT_DEMO_PASSWORD);
}

export async function cleanupDemoAccounts(pool: Pool): Promise<{ users: number; demoRows: number }> {
    const usernames = DEMO_ACCOUNTS.map((account) => account.username);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `DELETE FROM session
             WHERE sess->>'userId' IN (SELECT id::text FROM users WHERE username = ANY($1::text[]))`,
            [usernames],
        );
        const users = await client.query('DELETE FROM users WHERE username = ANY($1::text[])', [usernames]);
        const demoRows = await client.query('DELETE FROM demo_accounts WHERE username = ANY($1::text[])', [usernames]);
        await client.query('COMMIT');
        return { users: users.rowCount ?? 0, demoRows: demoRows.rowCount ?? 0 };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
    } finally {
        client.release();
    }
}
