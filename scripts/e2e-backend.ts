import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

const DEMO_ACCOUNTS = [
    { role: 'admin', username: 'rbac_demo_admin', email: 'rbac_demo_admin@example.com' },
    { role: 'coach', username: 'rbac_demo_coach', email: 'rbac_demo_coach@example.com' },
    { role: 'user', username: 'rbac_demo_student', email: 'rbac_demo_student@example.com' },
] as const;
const DEMO_PASSWORD = 'DemoPass123!';

async function seedDemoAccounts(pool: Pool): Promise<void> {
    const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
    for (const account of DEMO_ACCOUNTS) {
        await pool.query(
            `INSERT INTO demo_accounts (role, username, email, password)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (role) DO UPDATE SET
                username = EXCLUDED.username,
                email = EXCLUDED.email,
                password = EXCLUDED.password`,
            [account.role, account.username, account.email, DEMO_PASSWORD],
        );
        await pool.query(
            `INSERT INTO users (id, username, email, password_hash, role, is_verified)
             VALUES ($1, $2, $3, $4, $5, true)
             ON CONFLICT (username) DO UPDATE SET
                email = EXCLUDED.email,
                password_hash = EXCLUDED.password_hash,
                role = EXCLUDED.role,
                is_verified = true,
                deactivated_at = NULL,
                updated_at = now()`,
            [randomUUID(), account.username, account.email, passwordHash, account.role],
        );
    }
}

async function main(): Promise<void> {
    // Fill test defaults when no .env is present; real environment values win.
    require('../jest.setup-env.cjs');
    const { env } = await import('../src/config/env');
    // Prevent src/server.ts from booting its own listener while we create the app.
    process.env.VERCEL = '1';
    const { applyMigrations } = await import('../src/database/migration-runner');
    const { readMigrationsForRuntime } = await import('../src/database/migration-files');
    const { pool } = await import('../src/config/database');
    const migrations = await readMigrationsForRuntime();
    const applied = await applyMigrations(pool, migrations);
    if (applied.length > 0) {
        console.log(`Applied migrations: ${applied.join(', ')}`);
    }
    if (process.env.E2E_SEED_DEMO !== 'false') {
        await seedDemoAccounts(pool);
    }

    const { createRuntimeApp } = await import('../src/server');
    const app = createRuntimeApp();
    const port = Number(process.env.E2E_PORT ?? env.PORT);
    const server = app.listen(port, () => {
        console.log(`E2E backend ready on http://localhost:${port}`);
        if (process.env.E2E_SEED_DEMO !== 'false') {
            console.log(`Seeded demo accounts (password: ${DEMO_PASSWORD}):`);
            for (const account of DEMO_ACCOUNTS) {
                console.log(`  ${account.role}: ${account.email}`);
            }
        }
    });

    const shutdown = () => {
        server.close(() => {
            void pool.end().finally(() => process.exit(0));
        });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
}

void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
