import bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
    DEMO_ACCOUNTS,
    assertDemoAccountsAllowed,
    assertSafeE2eDatabase,
    resolveDemoPassword,
    shouldPrintDemoPassword,
    shouldSeedDemo,
} from './e2e-guards';

async function seedDemoAccounts(pool: Pool, password: string): Promise<void> {
    const passwordHash = await bcrypt.hash(password, 10);
    for (const account of DEMO_ACCOUNTS) {
        await pool.query(
            `INSERT INTO demo_accounts (role, username, email, password_hash)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (role) DO UPDATE SET
                username = EXCLUDED.username,
                email = EXCLUDED.email,
                password_hash = EXCLUDED.password_hash`,
            [account.role, account.username, account.email, passwordHash],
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
    // Refuse remote databases (for example a production Supabase DATABASE_URL from .env) unless explicitly allowed.
    const target = assertSafeE2eDatabase(process.env);
    if (target.remote) {
        console.warn(
            'E2E_ALLOW_REMOTE_DB=true: E2E backend may write to a remote database (including demo admin/coach/user rows when seeded).',
        );
    }
    const seedDemo = shouldSeedDemo(process.env);
    const demoPassword = seedDemo ? resolveDemoPassword(process.env) : undefined;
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
    if (seedDemo && demoPassword) {
        assertDemoAccountsAllowed(process.env);
        await seedDemoAccounts(pool, demoPassword);
    }

    const { createRuntimeApp } = await import('../src/server');
    const app = createRuntimeApp();
    const port = Number(process.env.E2E_PORT ?? env.PORT);
    const server = app.listen(port, () => {
        console.log(`E2E backend ready on http://localhost:${port}`);
        if (seedDemo && demoPassword) {
            const passwordLabel = shouldPrintDemoPassword(process.env)
                ? `one-time password for this run: ${demoPassword}`
                : 'password redacted; set E2E_PRINT_DEMO_PASSWORD=true to print it once';
            console.log(`Seeded demo accounts (${passwordLabel}):`);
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
