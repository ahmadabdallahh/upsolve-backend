import type { Pool, PoolClient } from 'pg';
import { applyMigrations } from '../../database/migration-runner';
import { GoogleOAuthService } from '../../modules/auth/google-oauth.service';
import type {
  GoogleIdentityProvider,
  GoogleOAuthRepository,
  GoogleSessionState,
} from '../../modules/auth/google-oauth.types';
import type { UserAccount } from '../../modules/auth/auth.types';
import { VerificationRepository } from '../../modules/auth/verification.repository';
import { PostgresTrainingRepository } from '../../modules/training/training.repository';
import {
  buildWeeklyDigestMessage,
  enqueueWeeklyTrainingDigests,
  enqueueWeeklyTrainingDigestsIfDue,
  resetWeeklyDigestScheduleForTests,
} from '../../modules/training/training.digest';
import { PostgresGoogleOAuthRepository } from '../../modules/auth/google-oauth.repository';
import { ExportService } from '../../modules/users/export.service';
import { defaultPreferences } from '../../modules/users/preferences.types';
import type { UserExportRepository } from '../../modules/users/export.repository';
import type { TrainingPlan } from '../../modules/training/training.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const planId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const itemId = 'c1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

function account(overrides: Partial<UserAccount> = {}): UserAccount {
  return {
    id: userId,
    username: 'coder_17',
    email: 'coder@example.com',
    role: 'user',
    codeforcesHandle: null,
    isVerified: true,
    twoFactorEnabled: false,
    createdAt: '2026-01-03T10:15:00.000Z',
    ...overrides,
  };
}

describe('training digest outbox', () => {
  it('formats active and rolled-over weekly digest plain text with re-analysis prompt', () => {
    const links = {
      trainingUrl: 'https://app.example.com/training',
      reportUrl: 'https://app.example.com/dashboard',
      unsubscribeUrl: 'https://app.example.com/unsubscribe#token=abc',
      oneClickUnsubscribeUrl: 'https://app.example.com/api/v1/preferences/unsubscribe/one-click?token=abc',
    };
    const active = buildWeeklyDigestMessage('a@example.com', {
      weekStart: '2026-01-05',
      summary: 'Focus on dp.',
      totalItems: 5,
      pendingItems: 2,
      currentWeekStart: '2026-01-05',
    }, links);
    expect(active.subject).toContain('weekly training digest');
    expect(active.text).toContain('3/5 items done, 2 pending.');
    expect(active.text).not.toContain('run a new analysis');
    expect(active.text).toContain(`Training plan: ${links.trainingUrl}`);
    expect(active.text).toContain(`Your report: ${links.reportUrl}`);
    expect(active.text).toContain(`Unsubscribe from weekly digests: ${links.unsubscribeUrl}`);
    expect(active.headers).toEqual({
      'List-Unsubscribe': `<${links.oneClickUnsubscribeUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });

    const stale = buildWeeklyDigestMessage('a@example.com', {
      weekStart: '2025-12-29',
      summary: 'Focus on dp.',
      totalItems: 5,
      pendingItems: 0,
      currentWeekStart: '2026-01-05',
    }, links);
    expect(stale.text).toContain('run a new analysis');
  });

  it('enqueues digests only for eligible opted-in users and dedupes per week', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.includes('FROM users u')) {
          return {
            rows: [{
              user_id: userId,
              email: 'coder@example.com',
              week_start: '2025-12-29',
              summary: 'Focus on dp.',
              total_items: 5,
              pending_items: 1,
            }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;

    await expect(enqueueWeeklyTrainingDigests(
      pool,
      { hmacSecret: 'test-hmac-secret-with-32-characters-minimum', frontendUrl: 'https://app.example.com' },
      () => new Date('2026-01-07T12:00:00Z'),
    )).resolves.toBe(1);
    const candidateQuery = queries[0]?.text ?? '';
    expect(candidateQuery).toContain("notifications->>'weeklySummary'");
    expect(candidateQuery).toContain('COALESCE');
    expect(candidateQuery).toContain('(tp.id IS NOT NULL OR u.created_at >= $3)');
    const insert = queries.find((query) => query.text.includes('INSERT INTO mail_outbox'));
    expect(insert?.text).toContain('INSERT INTO training_weekly_digests');
    expect(insert?.values).toEqual([
      userId,
      '2026-01-05',
      'coder@example.com',
      'Your UpSolve weekly training digest',
      expect.stringContaining('run a new analysis'),
      expect.stringContaining('List-Unsubscribe-Post'),
    ]);
    const body = insert?.values?.[4] as string;
    expect(body).toContain('https://app.example.com/training');
    expect(body).toContain('https://app.example.com/dashboard');
    expect(body).toMatch(/Unsubscribe from weekly digests: https:\/\/app\.example\.com\/unsubscribe#token=/);
    const headers = JSON.parse(insert?.values?.[5] as string) as Record<string, string>;
    expect(headers['List-Unsubscribe']).toMatch(
      /^<https:\/\/app\.example\.com\/api\/v1\/preferences\/unsubscribe\/one-click\?token=/,
    );
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });
  it('bounds users scanned per run, resumes from the cursor, and avoids malformed preference casts', async () => {
    resetWeeklyDigestScheduleForTests();
    const candidateValues: unknown[][] = [];
    const candidateSql: string[] = [];
    const inserted: unknown[][] = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('FROM users u')) {
          candidateSql.push(text);
          candidateValues.push(values ?? []);
          return {
            rows: [{
              user_id: `00000000-0000-4000-8000-00000000000${candidateValues.length}`,
              email: `u${candidateValues.length}@example.com`,
              week_start: null,
              summary: null,
              total_items: 0,
              pending_items: 0,
            }],
          };
        }
        inserted.push(values ?? []);
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const config = {
      hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
      frontendUrl: 'https://app.example.com',
      batchSize: 1,
      maxUsers: 1,
    };
    const now = () => new Date('2026-01-07T12:00:00Z');

    await expect(enqueueWeeklyTrainingDigests(pool, config, now)).resolves.toBe(1);
    expect(candidateValues).toEqual([[null, 1, new Date('2025-12-08T12:00:00.000Z')]]);
    expect(inserted).toHaveLength(1);

    await expect(enqueueWeeklyTrainingDigests(pool, config, now)).resolves.toBe(1);
    expect(candidateValues[1]?.[0]).toBe('00000000-0000-4000-8000-000000000001');
    expect(inserted).toHaveLength(2);
    expect(candidateSql[0]).not.toContain("notifications->>'weeklySummary')::boolean");
    expect(candidateSql[0]).toContain("LOWER(COALESCE(up.notifications->>'weeklySummary', 'true'))");
    resetWeeklyDigestScheduleForTests();
  });

  it('batches candidates with keyset pagination and throttles repeated scans', async () => {
    resetWeeklyDigestScheduleForTests();
    const candidateQueries: Array<{ text: string; values?: unknown[] }> = [];
    let page = 0;
    const inserted: unknown[][] = [];
    const pool = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        if (text.includes('FROM users u')) {
          candidateQueries.push({ text, values });
          page += 1;
          if (page === 1) {
            return {
              rows: [{
                user_id: '11111111-1111-4111-8111-111111111111',
                email: 'a@example.com',
                week_start: null,
                summary: null,
                total_items: 0,
                pending_items: 0,
              }],
            };
          }
          if (page === 2) {
            return {
              rows: [{
                user_id: '22222222-2222-4222-8222-222222222222',
                email: 'b@example.com',
                week_start: null,
                summary: null,
                total_items: 0,
                pending_items: 0,
              }],
            };
          }
          return { rows: [] };
        }
        inserted.push(values ?? []);
        return { rows: [], rowCount: 1 };
      }),
    } as unknown as Pool;
    const config = {
      hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
      frontendUrl: 'https://app.example.com',
      batchSize: 1,
    };

    await expect(enqueueWeeklyTrainingDigestsIfDue(
      pool,
      config,
      () => new Date('2026-01-07T12:00:00Z'),
    )).resolves.toBe(2);
    const recentCutoff = new Date('2025-12-08T12:00:00.000Z');
    expect(candidateQueries.map((query) => query.values)).toEqual([
      [null, 1, recentCutoff],
      ['11111111-1111-4111-8111-111111111111', 1, recentCutoff],
      ['22222222-2222-4222-8222-222222222222', 1, recentCutoff],
    ]);
    expect(candidateQueries[0]?.text).toContain('ORDER BY u.id');
    expect(candidateQueries[0]?.text).toContain('LIMIT $2');
    expect(candidateQueries[0]?.text).toContain("notifications->>'weeklySummary'");
    expect(candidateQueries[0]?.text).toContain('(tp.id IS NOT NULL OR u.created_at >= $3)');
    expect(inserted).toHaveLength(2);

    const callsBeforeSkip = (pool.query as jest.Mock).mock.calls.length;
    await expect(enqueueWeeklyTrainingDigestsIfDue(
      pool,
      config,
      () => new Date('2026-01-07T18:00:00Z'),
    )).resolves.toBeUndefined();
    expect((pool.query as jest.Mock).mock.calls.length).toBe(callsBeforeSkip);

    resetWeeklyDigestScheduleForTests();
  });

});

describe('training account export', () => {
  const trainingPlan: TrainingPlan = {
    id: planId,
    userId,
    analysisId: null,
    handle: 'tourist',
    status: 'archived',
    weekStart: '2025-12-29',
    summary: 'Focus on dp.',
    createdAt: '2025-12-29T10:00:00.000Z',
    archivedAt: '2026-01-05T10:00:00.000Z',
    lastSyncedAt: null,
    items: [{
      id: itemId,
      planId,
      problemIdentity: '100:A',
      contestId: 100,
      problemIndex: 'A',
      title: 'Missed Problem',
      rating: 1500,
      tags: ['dp'],
      reason: 'Missed contest problem: weak dp.',
      origin: 'missed_contest',
      status: 'pending',
      completedAt: null,
      skippedAt: null,
      createdAt: '2025-12-29T10:00:00.000Z',
    }],
  };

  function makeService() {
    const repository: UserExportRepository = {
      listAnalyses: jest.fn().mockResolvedValue([]),
      listTrainingPlans: jest.fn().mockResolvedValue([trainingPlan]),
    };
    const users = { findById: jest.fn().mockResolvedValue(account()) };
    const preferences = { get: jest.fn().mockResolvedValue(defaultPreferences()) };
    return new ExportService(
      users as never,
      preferences as never,
      repository,
      () => new Date('2026-01-06T00:00:00.000Z'),
    );
  }

  it('includes training plans in streaming JSON export', async () => {
    const service = makeService();
    const chunks: string[] = [];
    await service.streamJson(userId, (chunk) => { chunks.push(chunk); });
    const payload = JSON.parse(chunks.join('')) as {
      training: { plans: TrainingPlan[] };
    };
    expect(payload.training.plans).toEqual([trainingPlan]);
  });

  it('streams training plan and item rows in CSV export', async () => {
    const service = makeService();
    const csv = await service.csv(userId);
    const lines = csv.data.trim().split('\r\n');
    expect(lines[0]).toContain('training_plan_id');
    expect(lines[0]).toContain('training_item_origin');
    expect(lines.some((line) => line.startsWith('training_plan,'))).toBe(true);
    expect(lines.some((line) => line.startsWith('training_item,'))).toBe(true);
    expect(csv.data).toContain('missed_contest');
  });
});

describe('auth pre-hijacking hardening', () => {
  function makeGoogleService(overrides: Partial<GoogleOAuthRepository> = {}) {
    const repository: GoogleOAuthRepository = {
      findUserByGoogleSubject: jest.fn().mockResolvedValue(null),
      findUserByEmail: jest.fn().mockResolvedValue(account({ isVerified: false })),
      findUserById: jest.fn().mockResolvedValue(account()),
      hasGoogleAccount: jest.fn().mockResolvedValue(false),
      createGoogleAccount: jest.fn().mockResolvedValue(account()),
      linkGoogleAccount: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    };
    const provider: GoogleIdentityProvider = {
      createPkce: jest.fn(),
      createAuthorizationUrl: jest.fn(),
      verifyCode: jest.fn().mockResolvedValue({
        subject: 'google-subject-1',
        email: 'coder@example.com',
        emailVerified: true,
        nonce: 'nonce',
      }),
    };
    const service = new GoogleOAuthService(repository, provider, {
      clientId: 'client-id',
      now: () => 1_800_000_000_000,
    });
    const state: GoogleSessionState = {
      state: 'state',
      nonce: 'nonce',
      codeVerifier: 'v'.repeat(43),
      mode: 'login',
      createdAt: 1_800_000_000_000,
    };
    return { service, repository, state };
  }

  it('claims a matching unverified local account on Google sign-in', async () => {
    const claimed = account({ hasLocalPassword: false });
    const { service, repository, state } = makeGoogleService({
      claimUnverifiedAccount: jest.fn().mockResolvedValue(claimed),
    });

    await expect(service.complete({ state: 'state', code: 'code' }, state))
      .resolves.toEqual({ type: 'login', user: claimed });
    expect(repository.claimUnverifiedAccount).toHaveBeenCalledWith(
      userId,
      'google-subject-1',
      'coder@example.com',
    );
  });

  it('requires explicit linking for verified accounts and falls back if claim races', async () => {
    const verified = makeGoogleService({
      findUserByEmail: jest.fn().mockResolvedValue(account()),
    });
    await expect(verified.service.complete({ state: 'state', code: 'code' }, verified.state))
      .resolves.toEqual({ type: 'account_link_required' });

    const raced = makeGoogleService({
      claimUnverifiedAccount: jest.fn().mockResolvedValue(null),
    });
    await expect(raced.service.complete({ state: 'state', code: 'code' }, raced.state))
      .resolves.toEqual({ type: 'account_link_required' });
  });

  it('keeps the chosen local password when normal signup verification succeeds', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) {
          return { rows: [{ id: userId }] };
        }
        if (text.includes('FROM email_verifications')) {
          return {
            rows: [{
              id: 'verification-id',
              user_id: userId,
              code_hash: 'hash',
              expires_at: new Date(Date.now() + 60_000),
              attempts: 0,
            }],
          };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const repository = new VerificationRepository(pool);

    await expect(repository.confirmEmail({
      email: 'coder@example.com',
      userId,
      codeHash: 'hash',
    })).resolves.toBe(true);
    const update = queries.find((query) => query.text.includes('is_verified = true'));
    expect(update?.values?.[1]).toBe(false);
    expect(update?.text).toContain('COALESCE(pending_password_hash, password_hash)');
    expect(update?.text).toContain('pending_password_hash = NULL');
  });

  it('clears the pre-set password only when the verification is flagged as a claim', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
        if (text.includes('FROM email_verifications')) {
          return {
            rows: [{
              id: 'verification-id',
              user_id: userId,
              code_hash: 'hash',
              expires_at: new Date(Date.now() + 60_000),
              attempts: 0,
              clear_password_on_confirm: true,
            }],
          };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const repository = new VerificationRepository(pool);

    await expect(repository.confirmEmail({
      email: 'coder@example.com',
      userId,
      codeHash: 'hash',
    })).resolves.toBe(true);
    const update = queries.find((query) => query.text.includes('is_verified = true'));
    expect(update?.values?.[1]).toBe(true);
    expect(update?.text).toContain("'email_verification_claim'");
  });

  it('clears pre-set passwords and records the reason when Google claims an unverified account', async () => {
    const queries: Array<{ text: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (text: string, values?: unknown[]) => {
        queries.push({ text, values });
        if (text.startsWith('SELECT ') && text.includes('FROM users')) {
          return {
            rows: [{
              id: userId,
              username: 'coder_17',
              email: 'coder@example.com',
              role: 'user',
              is_verified: false,
              created_at: '2026-01-03T10:15:00.000Z',
            }],
          };
        }
        if (text.startsWith('UPDATE users')) {
          return {
            rows: [{
              id: userId,
              username: 'coder_17',
              email: 'coder@example.com',
              role: 'user',
              is_verified: true,
              created_at: '2026-01-03T10:15:00.000Z',
            }],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    const claimed = await new PostgresGoogleOAuthRepository(pool)
      .claimUnverifiedAccount(userId, 'google-subject', 'coder@example.com');
    expect(claimed).toMatchObject({ id: userId, isVerified: true, hasLocalPassword: false });
    const lock = queries.find((query) => query.text.startsWith('SELECT ') && query.text.includes('FROM users'));
    expect(lock?.text).toContain('deactivated_at IS NULL');
    const update = queries.find((query) => query.text.startsWith('UPDATE users'));
    expect(update?.text).toContain('password_hash = NULL');
    expect(update?.text).toContain('deactivated_at IS NULL');
    expect(update?.text).toContain("'google_claim'");
  });

  it('does not claim a deactivated unverified account for Google login', async () => {
    const queries: string[] = [];
    const client = {
      query: jest.fn(async (text: string) => {
        queries.push(text);
        if (text.startsWith('SELECT ') && text.includes('FROM users')) return { rows: [] };
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
    await expect(new PostgresGoogleOAuthRepository(pool)
      .claimUnverifiedAccount(userId, 'google-subject', 'coder@example.com')).resolves.toBeNull();
    const lock = queries.find((query) => query.includes('FROM users'));
    expect(lock).toContain('is_verified = false AND deactivated_at IS NULL');
    expect(queries.some((query) => query.startsWith('UPDATE users'))).toBe(false);
  });
});

describe('training repository hardening', () => {
  function makeTxPool(handler: (sql: string, values?: unknown[]) => unknown) {
    const calls: Array<{ sql: string; values?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        calls.push({ sql, values });
        return handler(sql, values);
      }),
      release: jest.fn(),
    } as unknown as PoolClient;
    return {
      pool: { connect: jest.fn(async () => client) } as unknown as Pool,
      calls,
    };
  }

  it('rejects create when the locked user row vanished', async () => {
    const { pool } = makeTxPool((sql) => {
      if (sql.startsWith('SELECT id FROM users')) return { rowCount: 0, rows: [] };
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);
    await expect(repo.createActivePlan({
      userId,
      analysisId: null,
      handle: 'tourist',
      weekStart: '2026-01-05',
      summary: 'Focus',
      items: [],
    })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('maps foreign key violations during create to 422 TRAINING_ANALYSIS_REQUIRED', async () => {
    const { pool } = makeTxPool((sql) => {
      if (sql.startsWith('SELECT id FROM users')) return { rowCount: 1, rows: [{ id: userId }] };
      if (sql.startsWith('INSERT INTO training_plans')) {
        throw Object.assign(new Error('fk'), { code: '23503' });
      }
      return { rowCount: 1, rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);
    await expect(repo.createActivePlan({
      userId,
      analysisId: 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c',
      handle: 'tourist',
      weekStart: '2026-01-05',
      summary: 'Focus',
      items: [],
    })).rejects.toMatchObject({ status: 422, code: 'TRAINING_ANALYSIS_REQUIRED' });
  });

  it('preserves first completed_at across done to skipped to done transitions', async () => {
    const { pool, calls } = makeTxPool((sql) => {
      if (sql.startsWith('UPDATE training_plan_items')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('SELECT id, user_id')) {
        return { rows: [{
          id: planId,
          user_id: userId,
          analysis_id: null,
          handle: 'tourist',
          status: 'active',
          week_start: '2026-01-05',
          summary: 'Focus',
          created_at: '2026-01-05T00:00:00.000Z',
          archived_at: null,
          last_synced_at: null,
        }] };
      }
      if (sql.startsWith('SELECT id, plan_id')) {
        return { rows: [{
          id: itemId,
          plan_id: planId,
          problem_identity: '100:A',
          contest_id: 100,
          problem_index: 'A',
          title: 'Problem',
          rating: 1500,
          tags: [],
          reason: 'Reason',
          origin: 'weak_tag',
          status: 'skipped',
          completed_at: '2026-01-06T00:00:00.000Z',
          skipped_at: '2026-01-07T00:00:00.000Z',
          created_at: '2026-01-05T00:00:00.000Z',
        }] };
      }
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);
    await repo.updateItemStatus(userId, itemId, 'skipped');
    const update = calls.find((call) => call.sql.startsWith('UPDATE training_plan_items'));
    expect(update?.sql).toContain('ELSE t.completed_at');
    expect(update?.sql).toContain('COALESCE(t.completed_at, NOW())');
  });

  it('bounds completed weeks to a recent 104-week window and exposes cleanup leases/jobs', async () => {
    const pool = {
      query: jest.fn(async (sql: string) => {
        if (sql.startsWith('SELECT DISTINCT')) return { rows: [] };
        return { rowCount: 1, rows: [{ user_id: userId }] };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await repo.listCompletedWeeks(userId);
    expect((pool.query as jest.Mock).mock.calls[0]?.[0]).toContain("interval '104 weeks'");

    await expect(repo.archiveStalePlan(userId, '2026-01-05')).resolves.toBe(true);
    expect((pool.query as jest.Mock).mock.calls[1]?.[0]).toContain('week_start < $2::date');

    await expect(repo.acquireGenerationLease(userId, 'token', 1000)).resolves.toBe(true);
    expect((pool.query as jest.Mock).mock.calls[2]?.[0]).toContain('training_generation_leases');
    await repo.releaseGenerationLease(userId, 'token');
    await repo.enqueueGenerationJob(userId, 'analysis-id');
    expect((pool.query as jest.Mock).mock.calls.at(-1)?.[0]).toContain('training_generation_jobs');
  });
});

describe('migration runner concurrent index support', () => {
  it('runs CREATE INDEX CONCURRENTLY migrations outside a transaction under a session lock', async () => {
    const calls: Array<{ sql: string }> = [];
    const client = {
      query: jest.fn(async (sql: string) => {
        calls.push({ sql });
        if (sql.includes('SELECT filename FROM schema_migrations')) return { rows: [] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn(async () => client) } as unknown as Pool;

    await expect(applyMigrations(pool, [
      { name: '001_initial_schema.sql', sql: 'CREATE TABLE users (id uuid PRIMARY KEY);' },
      {
        name: '002_indexes.sql',
        sql: 'CREATE INDEX CONCURRENTLY idx_users ON users (id);',
      },
    ])).resolves.toEqual(['001_initial_schema.sql', '002_indexes.sql']);

    expect(calls.some((call) => call.sql === 'SELECT pg_advisory_lock($1)')).toBe(true);
    expect(calls.some((call) => call.sql.includes('CREATE INDEX CONCURRENTLY'))).toBe(true);
    expect(calls.some((call) => call.sql.includes('pg_advisory_unlock'))).toBe(true);
    // Non-concurrent migration still uses a transaction; concurrent one is executed directly.
    expect(calls.filter((call) => call.sql === 'BEGIN')).toHaveLength(1);
    expect(calls.filter((call) => call.sql === 'COMMIT')).toHaveLength(1);
    expect(client.release).toHaveBeenCalledWith(false);
  });
});
