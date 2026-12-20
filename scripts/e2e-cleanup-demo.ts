import { assertSafeE2eDatabase, cleanupDemoAccounts } from './e2e-guards';

async function main(): Promise<void> {
    require('../jest.setup-env.cjs');
    const target = assertSafeE2eDatabase(process.env);
    if (target.remote) {
        console.warn('E2E_ALLOW_REMOTE_DB=true: removing demo rows from a remote database.');
    }
    process.env.VERCEL = '1';
    const { pool } = await import('../src/config/database');
    try {
        const removed = await cleanupDemoAccounts(pool);
        console.log(`Removed demo accounts: users=${removed.users}, demo_accounts=${removed.demoRows}`);
    } finally {
        await pool.end();
    }
}

void main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
});
