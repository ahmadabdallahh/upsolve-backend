import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { applyMigrations } from '../../database/migration-runner';
import { readMigrations } from '../../database/migration-files';
import { inTransaction } from '../../database/transaction';
import { PostgresAuthRepository } from '../../modules/auth/auth.repository';
import { PostgresUserRepository } from '../../modules/users/users.repository';
import { PostgresAnalysisRepository } from '../../modules/analysis/analysis.repository';
import type { AnalysisReportV1 } from '../../modules/analysis/engine/schemas/analysis-report.schema';

const databaseUrl = process.env.PG_TEST_DATABASE_URL;
const migrationsDirectory = resolve(__dirname, '../../database/migrations');
const describeDb = databaseUrl ? describe : describe.skip;

describeDb('real PostgreSQL persistence', () => {
    let pool: Pool;
    let authRepository: PostgresAuthRepository;
    let userRepository: PostgresUserRepository;
    let analysisRepository: PostgresAnalysisRepository;
    const createdUserIds: string[] = [];

    beforeAll(async () => {
        pool = new Pool({ connectionString: databaseUrl });
        await applyMigrations(pool, await readMigrations(migrationsDirectory));
        authRepository = new PostgresAuthRepository(pool);
        userRepository = new PostgresUserRepository(pool);
        analysisRepository = new PostgresAnalysisRepository(pool, randomUUID());
    });

    afterAll(async () => {
        if (createdUserIds.length > 0) {
            await pool.query("DELETE FROM session WHERE sess->>'userId' = ANY($1::text[])", [createdUserIds]);
            await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
        }
        await pool.end();
    });

    async function createVerifiedAccount(label: string) {
        const id = randomUUID();
        createdUserIds.push(id);
        const username = `db_${label}_${randomUUID().slice(0, 8)}`;
        const email = `${username}@example.test`;
        const codeHash = `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
        const created = await authRepository.createLocalAccount({
            id,
            username,
            email,
            passwordHash: 'stored-password-hash',
            verificationHash: codeHash,
            expiresAt: new Date(Date.now() + 60_000),
        });
        expect(created).not.toBeNull();
        await expect(authRepository.confirmEmail({ email, userId: id, codeHash })).resolves.toBe(true);
        return { id, username, email };
    }

    it('applies and records every migration', async () => {
        const expected = (await readMigrations(migrationsDirectory)).map(({ name }) => name);
        const result = await pool.query<{ filename: string }>(
            'SELECT filename FROM schema_migrations ORDER BY filename',
        );
        const applied = result.rows.map(({ filename }) => filename);
        expect(applied).toEqual(expect.arrayContaining(expected));
    });

    it('persists accounts, unique constraints, and single-use email verification', async () => {
        const id = randomUUID();
        createdUserIds.push(id);
        const username = `db_auth_${randomUUID().slice(0, 8)}`;
        const email = `${username}@example.test`;
        const codeHash = `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
        const input = {
            id,
            username,
            email,
            passwordHash: 'stored-password-hash',
            verificationHash: codeHash,
            expiresAt: new Date(Date.now() + 60_000),
        };

        const created = await authRepository.createLocalAccount(input);
        expect(created).toMatchObject({ id, username, email, isVerified: false, role: 'user' });
        await expect(authRepository.createLocalAccount({ ...input, id: randomUUID() })).resolves.toBeNull();

        const account = await authRepository.findByIdentifier(email);
        expect(account).toMatchObject({ id, username, email, passwordHash: 'stored-password-hash' });

        await expect(authRepository.confirmEmail({ email, userId: id, codeHash })).resolves.toBe(true);
        await expect(authRepository.confirmEmail({ email, userId: id, codeHash })).resolves.toBe(false);
        await expect(authRepository.findByIdentifier(username)).resolves.toMatchObject({
            id,
            isVerified: true,
            passwordHash: 'stored-password-hash',
        });
    });

    it('keeps signup passwords but clears pre-existing passwords after a claim verification', async () => {
        const signupId = randomUUID();
        createdUserIds.push(signupId);
        const signupUsername = `db_signup_${randomUUID().slice(0, 8)}`;
        const signupEmail = `${signupUsername}@example.test`;
        const signupCodeHash = `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
        await authRepository.createLocalAccount({
            id: signupId,
            username: signupUsername,
            email: signupEmail,
            passwordHash: 'chosen-password-hash',
            verificationHash: signupCodeHash,
            expiresAt: new Date(Date.now() + 60_000),
        });
        await expect(
            authRepository.confirmEmail({
                email: signupEmail,
                userId: signupId,
                codeHash: signupCodeHash,
            }),
        ).resolves.toBe(true);
        await expect(authRepository.findByIdentifier(signupEmail)).resolves.toMatchObject({
            id: signupId,
            isVerified: true,
            passwordHash: 'chosen-password-hash',
        });

        const claimId = randomUUID();
        createdUserIds.push(claimId);
        const claimUsername = `db_claim_${randomUUID().slice(0, 8)}`;
        const claimEmail = `${claimUsername}@example.test`;
        const initialCodeHash = `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
        await authRepository.createLocalAccount({
            id: claimId,
            username: claimUsername,
            email: claimEmail,
            passwordHash: 'squatter-password-hash',
            verificationHash: initialCodeHash,
            expiresAt: new Date(Date.now() + 60_000),
        });
        // Simulate a resend after the 60-second issuance cooldown.
        await pool.query(
            `UPDATE email_verifications SET created_at = now() - interval '2 minutes'
             WHERE user_id = $1 AND purpose = 'email_verification'`,
            [claimId],
        );
        const resentCodeHash = `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`;
        await expect(
            authRepository.issueVerification({
                email: claimEmail,
                userId: claimId,
                purpose: 'email_verification',
                codeHash: resentCodeHash,
                expiresAt: new Date(Date.now() + 60_000),
                clearPasswordOnConfirm: true,
            }),
        ).resolves.toBe(true);
        await expect(
            authRepository.confirmEmail({
                email: claimEmail,
                userId: claimId,
                codeHash: resentCodeHash,
            }),
        ).resolves.toBe(true);
        await expect(authRepository.findByIdentifier(claimEmail)).resolves.toMatchObject({
            id: claimId,
            isVerified: true,
            passwordHash: null,
        });
        const cleared = await pool.query<{ password_cleared_reason: string | null }>(
            'SELECT password_cleared_reason FROM users WHERE id = $1',
            [claimId],
        );
        expect(cleared.rows[0]?.password_cleared_reason).toBe('email_verification_claim');
    });

    it('persists profile updates and enforces username availability', async () => {
        const first = await createVerifiedAccount('profile');
        const second = await createVerifiedAccount('profile');

        const updated = await userRepository.updateProfile(first.id, {
            displayName: 'Database User',
            bio: 'Persistence test',
            codeforcesHandle: 'tourist',
            links: { github: 'https://github.com/example' },
        });
        expect(updated).toMatchObject({
            id: first.id,
            displayName: 'Database User',
            bio: 'Persistence test',
            codeforcesHandle: 'tourist',
        });
        await expect(userRepository.isUsernameAvailable(first.username, second.id)).resolves.toBe(false);
        await expect(userRepository.isUsernameAvailable(first.username, first.id)).resolves.toBe(true);
    });

    it('rolls back failed transactions and commits successful work', async () => {
        const rollbackId = randomUUID();
        createdUserIds.push(rollbackId);
        await expect(
            inTransaction(pool, async (client) => {
                await client.query(
                    `INSERT INTO users (id, username, email, password_hash, is_verified)
                     VALUES ($1, $2, $3, $4, true)`,
                    [rollbackId, `db_rollback_${randomUUID().slice(0, 8)}`, `${rollbackId}@example.test`, 'hash'],
                );
                throw new Error('force rollback');
            }),
        ).rejects.toThrow('force rollback');
        const row = await pool.query('SELECT id FROM users WHERE id = $1', [rollbackId]);
        expect(row.rowCount).toBe(0);

        const committed = await createVerifiedAccount('commit');
        await expect(userRepository.findById(committed.id)).resolves.toMatchObject({ id: committed.id });
    });

    it('persists analysis lifecycle, idempotency, ownership, and JSONB reports', async () => {
        const owner = await createVerifiedAccount('owner');
        const other = await createVerifiedAccount('other');
        const idempotencyKey = `idem-${randomUUID()}`;
        const selection = { contestIds: [10, 20] };

        const created = await analysisRepository.createAndStart(owner.id, 'tourist', idempotencyKey, selection);
        expect(created.outcome).toBe('created');
        if (created.outcome !== 'created') throw new Error('Expected created outcome');
        expect(created.created).toBe(true);
        expect(created.record).toMatchObject({
            userId: owner.id,
            codeforcesUsername: 'tourist',
            selection,
            status: 'processing',
        });

        const duplicate = await analysisRepository.createAndStart(owner.id, 'tourist', idempotencyKey, selection);
        expect(duplicate.outcome).toBe('created');
        if (duplicate.outcome !== 'created') throw new Error('Expected duplicate outcome');
        expect(duplicate.created).toBe(false);
        expect(duplicate.record.id).toBe(created.record.id);

        await expect(analysisRepository.findOwned(created.record.id, other.id)).resolves.toBeNull();

        const report = {
            metadata: { handle: 'tourist' },
            sections: {},
        } as unknown as AnalysisReportV1;
        const completedAt = await analysisRepository.complete(created.record.id, owner.id, report);
        expect(completedAt).not.toBeNull();

        const persisted = await analysisRepository.findOwned(created.record.id, owner.id);
        expect(persisted).toMatchObject({
            id: created.record.id,
            userId: owner.id,
            status: 'completed',
            selection,
        });
        expect(persisted?.fullContent).toEqual(report);

        await expect(analysisRepository.deleteOwned(created.record.id, other.id)).resolves.toBe('not_found');
        await expect(analysisRepository.deleteOwned(created.record.id, owner.id)).resolves.toBe('deleted');
        await expect(analysisRepository.findOwned(created.record.id, owner.id)).resolves.toBeNull();
    });
});
