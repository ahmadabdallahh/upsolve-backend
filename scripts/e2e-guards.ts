import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

export const DEMO_ACCOUNTS = [
    { role: 'admin', username: 'rbac_demo_admin', email: 'rbac_demo_admin@example.com' },
    { role: 'coach', username: 'rbac_demo_coach', email: 'rbac_demo_coach@example.com' },
    { role: 'user', username: 'rbac_demo_student', email: 'rbac_demo_student@example.com' },
] as const;

const LOCAL_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isTruthyFlag(value: string | undefined): boolean {
    return ['true', '1', 'yes'].includes(value?.trim().toLowerCase() ?? '');
}

export function databaseUrlHost(databaseUrl: string): string | null {
    try {
        const parsed = new URL(databaseUrl);
        if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) return null;
        return parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    } catch {
        return null;
    }
}

export function isLocalDatabaseUrl(databaseUrl: string): boolean {
    const host = databaseUrlHost(databaseUrl);
    if (host === null) return false;
    return LOCAL_DB_HOSTS.has(host) || host.endsWith('.localhost');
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

export function resolveDemoPassword(input: Record<string, string | undefined> = process.env): string {
    const override = input.E2E_DEMO_PASSWORD?.trim();
    if (override) return override;
    return randomBytes(24).toString('base64url');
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
