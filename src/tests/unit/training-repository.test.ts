import type { Pool, PoolClient } from 'pg';
import { PostgresTrainingRepository } from '../../modules/training/training.repository';
import {
  trainingItemParamsSchema,
  updateTrainingItemSchema,
} from '../../modules/training/training.validation';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const planId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const analysisId = 'b1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const itemId = 'c1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const itemId2 = 'd1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

function makeTransactionPool(
  handler: (sql: string, values?: unknown[]) => unknown,
): { pool: Pool; calls: Array<{ sql: string; values?: unknown[] }>; client: PoolClient } {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      return handler(sql, values);
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client) } as unknown as Pool;
  return { pool, calls, client };
}

function planRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: planId,
    user_id: userId,
    analysis_id: analysisId,
    handle: 'tourist',
    status: 'active',
    week_start: '2026-12-14',
    summary: 'Focus on DP',
    created_at: '2026-12-14T08:00:00.000Z',
    archived_at: null,
    last_synced_at: null,
    ...overrides,
  };
}

function itemRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: itemId,
    plan_id: planId,
    problem_identity: '10-A',
    contest_id: 10,
    problem_index: 'A',
    title: 'First Problem',
    rating: 1200,
    tags: ['dp', 'math'],
    reason: 'Weak topic',
    status: 'pending',
    completed_at: null,
    skipped_at: null,
    created_at: '2026-12-14T08:00:00.000Z',
    ...overrides,
  };
}

describe('PostgresTrainingRepository.findActivePlan', () => {
  it('maps plan and items ordered by position then id', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        if (sql.startsWith('SELECT id, user_id')) { return { rows: [planRow()] }; }
        return {
          rows: [
            itemRow(),
            itemRow({
              id: itemId2,
              problem_identity: '20-B',
              contest_id: 20,
              problem_index: 'B',
              rating: 1500,
              status: 'done',
              completed_at: '2026-12-15T10:00:00.000Z',
            }),
          ],
        };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    const plan = await repo.findActivePlan(userId);

    expect(queries[0]?.values).toEqual([userId]);
    expect(queries[0]?.sql).toContain("status = 'active'");
    expect(queries[1]?.values).toEqual([planId]);
    expect(queries[1]?.sql).toContain('ORDER BY position, id');
    expect(plan).toEqual({
      id: planId,
      userId,
      analysisId,
      handle: 'tourist',
      status: 'active',
      weekStart: '2026-12-14',
      summary: 'Focus on DP',
      createdAt: '2026-12-14T08:00:00.000Z',
      archivedAt: null,
      lastSyncedAt: null,
      items: [
        {
          id: itemId,
          planId,
          problemIdentity: '10-A',
          contestId: 10,
          problemIndex: 'A',
          title: 'First Problem',
          rating: 1200,
          tags: ['dp', 'math'],
          reason: 'Weak topic',
          origin: 'weak_tag',
          status: 'pending',
          completedAt: null,
          skippedAt: null,
          createdAt: '2026-12-14T08:00:00.000Z',
        },
        {
          id: itemId2,
          planId,
          problemIdentity: '20-B',
          contestId: 20,
          problemIndex: 'B',
          title: 'First Problem',
          rating: 1500,
          tags: ['dp', 'math'],
          reason: 'Weak topic',
          origin: 'weak_tag',
          status: 'done',
          completedAt: '2026-12-15T10:00:00.000Z',
          skippedAt: null,
          createdAt: '2026-12-14T08:00:00.000Z',
        },
      ],
    });
  });

  it('returns null when no active plan exists', async () => {
    const pool = {
      query: jest.fn(async () => ({ rows: [] })),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.findActivePlan(userId)).resolves.toBeNull();
  });
});

describe('PostgresTrainingRepository.createActivePlan', () => {
  it('locks user, archives current plan, inserts positioned items, returns mapped plan', async () => {
    const itemInsertCalls: Array<{ sql: string; values?: unknown[] }> = [];
    const { pool, calls } = makeTransactionPool((sql, values) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('UPDATE training_plans')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('INSERT INTO training_plans')) return { rows: [planRow()] };
      if (sql.startsWith('INSERT INTO training_plan_items')) {
        itemInsertCalls.push({ sql, values });
        return {
          rows: [itemRow({
            id: (values?.[1] as number) === 0 ? itemId : itemId2,
            problem_identity: values?.[2],
            contest_id: values?.[3],
            problem_index: values?.[4],
            title: values?.[5],
            rating: values?.[6],
            tags: values?.[7],
            reason: values?.[8],
          })],
        };
      }
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    const result = await repo.createActivePlan({
      userId,
      analysisId,
      handle: 'tourist',
      weekStart: '2026-12-14',
      summary: 'Focus on DP',
      items: [
        {
          problemIdentity: '10-A',
          contestId: 10,
          problemIndex: 'A',
          title: 'First Problem',
          rating: 1200,
          tags: ['dp', 'math'],
          reason: 'Weak topic',
        },
        {
          problemIdentity: '20-B',
          contestId: 20,
          problemIndex: 'B',
          title: 'Second Problem',
          rating: null,
          tags: [],
          reason: 'Contest practice',
        },
      ],
    });

    expect(calls[0]?.sql).toBe('BEGIN');
    const lock = calls.find(({ sql }) => sql.startsWith('SELECT id FROM users'));
    expect(lock?.sql).toContain('FOR UPDATE');
    expect(lock?.values).toEqual([userId]);
    const archive = calls.find(({ sql }) => sql.startsWith('UPDATE training_plans'));
    expect(archive?.sql).toContain("status = 'archived'");
    expect(archive?.sql).toContain('archived_at = NOW()');
    expect(archive?.values).toEqual([userId]);
    expect(itemInsertCalls).toHaveLength(2);
    expect(itemInsertCalls[0]?.values).toEqual([
      planId, 0, '10-A', 10, 'A', 'First Problem', 1200, ['dp', 'math'], 'Weak topic',
      'weak_tag', 'pending', null, null,
    ]);
    expect(itemInsertCalls[1]?.values).toEqual([
      planId, 1, '20-B', 20, 'B', 'Second Problem', null, [], 'Contest practice',
      'weak_tag', 'pending', null, null,
    ]);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
    expect(result.items.map((item) => item.problemIdentity)).toEqual(['10-A', '20-B']);
    expect(result.items[0]).toMatchObject({ id: itemId, planId, rating: 1200, status: 'pending' });
    expect(result).toMatchObject({
      id: planId,
      userId,
      analysisId,
      weekStart: '2026-12-14',
      status: 'active',
      archivedAt: null,
    });
  });
});

describe('PostgresTrainingRepository.updateItemStatus', () => {
  it('returns null when item is not owned by an active plan', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('UPDATE training_plan_items')) return { rowCount: 0, rows: [] };
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.updateItemStatus(userId, itemId, 'done')).resolves.toBeNull();

    const update = calls.find(({ sql }) => sql.startsWith('UPDATE training_plan_items'));
    expect(update?.values).toEqual([itemId, userId, 'done']);
    expect(update?.sql).toContain('p.user_id = $2');
    expect(update?.sql).toContain("p.status = 'active'");
    expect(calls.some(({ sql }) => sql.startsWith('SELECT id, user_id'))).toBe(false);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('sets timestamps and returns the updated active plan', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('UPDATE training_plan_items')) return { rowCount: 1, rows: [{ id: itemId }] };
      if (sql.startsWith('SELECT id, user_id')) return { rows: [planRow()] };
      if (sql.startsWith('SELECT id, plan_id')) {
        return {
          rows: [itemRow({
            status: 'skipped',
            skipped_at: '2026-12-16T10:00:00.000Z',
          })],
        };
      }
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    const plan = await repo.updateItemStatus(userId, itemId, 'skipped');

    const update = calls.find(({ sql }) => sql.startsWith('UPDATE training_plan_items'));
    expect(update?.sql).toContain("WHEN $3 = 'done'");
    expect(update?.sql).toContain("WHEN $3 = 'skipped'");
    expect(update?.sql).toContain('COALESCE');
    expect(update?.values).toEqual([itemId, userId, 'skipped']);
    expect(plan?.items[0]).toMatchObject({
      id: itemId,
      status: 'skipped',
      skippedAt: '2026-12-16T10:00:00.000Z',
      completedAt: null,
    });
  });
});

describe('PostgresTrainingRepository.markSynced', () => {
  it('returns null when the plan is not the user\'s active plan', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM training_plans')) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.markSynced(userId, planId, [
      { problemIdentity: '10-A', completedAtSeconds: 1_000 },
    ])).resolves.toBeNull();

    const lock = calls.find(({ sql }) => sql.startsWith('SELECT id FROM training_plans'));
    expect(lock?.sql).toContain('user_id = $2');
    expect(lock?.sql).toContain("status = 'active'");
    expect(lock?.sql).toContain('FOR UPDATE');
    expect(lock?.values).toEqual([planId, userId]);
    expect(calls.some(({ sql }) => sql.startsWith('UPDATE training_plan_items'))).toBe(false);
    expect(calls.some(({ sql }) => sql.startsWith('UPDATE training_plans'))).toBe(false);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('marks only matched pending items done, sets last_synced_at, returns updated plan', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM training_plans')) return { rowCount: 1, rows: [{ id: planId }] };
      if (sql.startsWith('UPDATE training_plan_items')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('UPDATE training_plans')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('SELECT id, user_id')) {
        return { rows: [planRow({ last_synced_at: '2026-12-16T00:00:00.000Z' })] };
      }
      if (sql.startsWith('SELECT id, plan_id')) {
        return {
          rows: [itemRow({
            status: 'done',
            completed_at: '2026-12-15T10:00:00.000Z',
          })],
        };
      }
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    const plan = await repo.markSynced(userId, planId, [
      { problemIdentity: '10-A', completedAtSeconds: 1_000 },
    ]);

    const updateItems = calls.find(({ sql }) => sql.startsWith('UPDATE training_plan_items'));
    expect(updateItems?.sql).toContain("t.status = 'pending'");
    expect(updateItems?.sql).toContain('to_timestamp(c.completed_at_seconds)');
    expect(updateItems?.sql).toContain('skipped_at = NULL');
    expect(updateItems?.values).toEqual([planId, ['10-A'], [1_000]]);
    const updatePlan = calls.find(({ sql }) => sql.startsWith('UPDATE training_plans'));
    expect(updatePlan?.sql).toContain('last_synced_at = NOW()');
    expect(updatePlan?.values).toEqual([planId, userId]);
    expect(plan?.lastSyncedAt).toBe('2026-12-16T00:00:00.000Z');
    expect(plan?.items[0]).toMatchObject({ status: 'done', completedAt: '2026-12-15T10:00:00.000Z' });
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });

  it('still updates last_synced_at when there are no completed matches', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM training_plans')) return { rowCount: 1, rows: [{ id: planId }] };
      if (sql.startsWith('UPDATE training_plans')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('SELECT id, user_id')) return { rows: [planRow()] };
      if (sql.startsWith('SELECT id, plan_id')) return { rows: [itemRow()] };
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    await repo.markSynced(userId, planId, []);

    expect(calls.some(({ sql }) => sql.startsWith('UPDATE training_plan_items'))).toBe(false);
    expect(calls.some(({ sql }) => sql.includes('last_synced_at = NOW()'))).toBe(true);
  });
});

describe('PostgresTrainingRepository.listHistory', () => {
  it('maps archived plan counts and passes limit', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        return {
          rows: [{
            id: planId,
            week_start: '2026-12-07',
            created_at: '2026-12-07T08:00:00.000Z',
            archived_at: '2026-12-14T08:00:00.000Z',
            total_items: 6,
            done_items: 4,
          }],
        };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    const history = await repo.listHistory(userId, 5);

    expect(queries[0]?.sql).toContain("tp.status = 'archived'");
    expect(queries[0]?.sql).toContain('LEFT JOIN training_plan_items');
    expect(queries[0]?.sql).toContain('COUNT(tpi.id)::int AS total_items');
    expect(queries[0]?.sql).toContain('LIMIT $2');
    expect(queries[0]?.values).toEqual([userId, 5]);
    expect(history).toEqual([{
      id: planId,
      weekStart: '2026-12-07',
      createdAt: '2026-12-07T08:00:00.000Z',
      archivedAt: '2026-12-14T08:00:00.000Z',
      totalItems: 6,
      doneItems: 4,
    }]);
  });
});

describe('PostgresTrainingRepository.listCompletedWeeks', () => {
  it('returns distinct week strings descending', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        return { rows: [{ week_start: '2026-12-14' }, { week_start: '2026-12-07' }] };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.listCompletedWeeks(userId)).resolves.toEqual(['2026-12-14', '2026-12-07']);
    expect(queries[0]?.sql).toContain("date_trunc('week', tpi.completed_at AT TIME ZONE 'UTC')");
    expect(queries[0]?.sql).toContain('tpi.completed_at IS NOT NULL');
    expect(queries[0]?.sql).toContain("tpi.status = 'done'");
    expect(queries[0]?.sql).toContain('ORDER BY week_start DESC');
    expect(queries[0]?.values).toEqual([userId]);
  });
});

describe('PostgresTrainingRepository.findCompletedAnalysis', () => {
  it('returns completed analysis with optional filter null', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        return {
          rows: [{
            id: analysisId,
            codeforces_username: 'tourist',
            full_content: { summary: 'done' },
          }],
        };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    const result = await repo.findCompletedAnalysis(userId);

    expect(result).toEqual({
      id: analysisId,
      codeforcesUsername: 'tourist',
      fullContent: { summary: 'done' },
    });
    expect(queries[0]?.sql).toContain("status = 'completed'");
    expect(queries[0]?.sql).toContain('($2::uuid IS NULL OR id = $2::uuid)');
    expect(queries[0]?.values).toEqual([userId, null, null]);
  });

  it('passes analysisId and handle filters and returns null when missing', async () => {
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const pool = {
      query: jest.fn(async (sql: string, values?: unknown[]) => {
        queries.push({ sql, values });
        return { rows: [] };
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.findCompletedAnalysis(userId, analysisId)).resolves.toBeNull();
    expect(queries[0]?.values).toEqual([userId, analysisId, null]);
    expect(queries[0]?.sql).toContain('lower(codeforces_username) = lower($3::text)');

    await repo.findCompletedAnalysis(userId, undefined, 'Tourist');
    expect(queries[1]?.values).toEqual([userId, null, 'Tourist']);
  });
});

describe('PostgresTrainingRepository.findSavedHandle and guarded create', () => {
  it('returns the saved codeforces handle or null', async () => {
    const pool = {
      query: jest.fn().mockResolvedValue({ rows: [{ codeforces_handle: 'tourist' }] }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);
    await expect(repo.findSavedHandle(userId)).resolves.toBe('tourist');
    expect((pool.query as jest.Mock).mock.calls[0]?.[0]).toContain('SELECT codeforces_handle FROM users');
  });

  it('carries done and skipped item state for matching problem identities across regenerate', async () => {
    const inserted: Array<{ values?: unknown[] }> = [];
    const { pool } = makeTransactionPool((sql, values) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.startsWith('SELECT tpi.problem_identity')) {
        return {
          rows: [{
            problem_identity: '10-A',
            status: 'done',
            completed_at: '2026-12-15T10:00:00.000Z',
            skipped_at: null,
          }],
        };
      }
      if (sql.startsWith('UPDATE training_plans')) return { rowCount: 1, rows: [] };
      if (sql.startsWith('INSERT INTO training_plans')) return { rows: [planRow()] };
      if (sql.startsWith('INSERT INTO training_plan_items')) {
        inserted.push({ values });
        return {
          rows: [itemRow({
            id: values?.[1] === 0 ? itemId : itemId2,
            problem_identity: values?.[2],
            origin: values?.[9],
            status: values?.[10],
            completed_at: values?.[11],
            skipped_at: values?.[12],
          })],
        };
      }
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    const result = await repo.createActivePlan({
      userId,
      analysisId,
      handle: 'tourist',
      weekStart: '2026-12-14',
      summary: 'Focus',
      items: [
        {
          problemIdentity: '10-A',
          contestId: 10,
          problemIndex: 'A',
          title: 'First',
          rating: 1200,
          tags: [],
          reason: 'Reason',
        },
        {
          problemIdentity: '20-B',
          contestId: 20,
          problemIndex: 'B',
          title: 'Second',
          rating: 1300,
          tags: [],
          reason: 'Reason',
        },
      ],
    });

    expect(inserted[0]?.values?.slice(9)).toEqual([
      'weak_tag',
      'done',
      '2026-12-15T10:00:00.000Z',
      null,
    ]);
    expect(inserted[1]?.values?.slice(9)).toEqual(['weak_tag', 'pending', null, null]);
    expect(result.items[0]).toMatchObject({
      problemIdentity: '10-A',
      status: 'done',
      completedAt: '2026-12-15T10:00:00.000Z',
    });
  });

  it('skips replacing an active plan when auto generation is stale or for the same analysis', async () => {
    const { pool, calls } = makeTransactionPool((sql) => {
      if (sql.startsWith('SELECT id FROM users')) return { rows: [{ id: userId }] };
      if (sql.includes('AS skip')) {
        return { rows: [{ id: planId, analysis_id: analysisId, skip: true }] };
      }
      if (sql.startsWith('SELECT id, user_id')) return { rows: [planRow()] };
      if (sql.startsWith('SELECT id, plan_id')) return { rows: [itemRow()] };
      return { rows: [] };
    });
    const repo = new PostgresTrainingRepository(pool);

    const plan = await repo.createActivePlan({
      userId,
      analysisId,
      handle: 'tourist',
      weekStart: '2026-12-14',
      summary: 'Focus',
      items: [],
    }, { onlyIfNewer: true });

    expect(plan.id).toBe(planId);
    expect(calls.some(({ sql }) => sql.includes('AS skip'))).toBe(true);
    expect(calls.some(({ sql }) => sql.startsWith('INSERT INTO training_plans'))).toBe(false);
    expect(calls.at(-1)?.sql).toBe('COMMIT');
  });
});

describe('PostgresTrainingRepository generation job fencing', () => {
  it('claims due jobs without incrementing attempts and returns the claim token', async () => {
    const pool = {
      query: jest.fn().mockResolvedValue({
        rows: [{
          user_id: userId,
          analysis_id: analysisId,
          attempts: 2,
          claim_token: 'claimed-token',
        }],
      }),
    } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await expect(repo.claimDueGenerationJobs(5, 'batch-token', new Date('2026-01-07T12:00:00Z')))
      .resolves.toEqual([{
        userId,
        analysisId,
        attempts: 2,
        claimToken: 'claimed-token',
      }]);
    const [sql, values] = (pool.query as jest.Mock).mock.calls[0] as [string, unknown[]];
    expect(sql).not.toContain('attempts = attempts + 1');
    expect(sql).toContain('claim_token = $3::uuid');
    expect(sql).toContain('RETURNING user_id, analysis_id, attempts, claim_token');
    expect(values).toEqual([new Date('2026-01-07T12:00:00Z'), 5, 'batch-token']);
  });

  it('fences completion and reschedule by claim token while keeping legacy unclaimed calls', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [], rowCount: 1 }) } as unknown as Pool;
    const repo = new PostgresTrainingRepository(pool);

    await repo.completeGenerationJob(userId, analysisId, 'token-1');
    let [sql, values] = (pool.query as jest.Mock).mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('claim_token = $3::uuid');
    expect(sql).toContain('claim_token IS NULL');
    expect(values).toEqual([userId, analysisId, 'token-1']);

    await repo.completeGenerationJob(userId, analysisId);
    [, values] = (pool.query as jest.Mock).mock.calls[1] as [string, unknown[]];
    expect(values).toEqual([userId, analysisId, null]);

    const nextAttemptAt = new Date('2026-01-07T12:01:00Z');
    await repo.rescheduleGenerationJob(userId, analysisId, 2, nextAttemptAt, 'token-1');
    [sql, values] = (pool.query as jest.Mock).mock.calls[2] as [string, unknown[]];
    expect(sql).toContain('claim_token = $5::uuid');
    expect(sql).toContain('claim_token IS NULL');
    expect(sql).toContain('SET attempts = GREATEST(attempts, $3)');
    expect(values).toEqual([userId, analysisId, 2, nextAttemptAt, 'token-1']);

    await repo.rescheduleGenerationJob(userId, analysisId, 1, nextAttemptAt);
    [, values] = (pool.query as jest.Mock).mock.calls[3] as [string, unknown[]];
    expect(values).toEqual([userId, analysisId, 1, nextAttemptAt, null]);
  });
});

describe('training validation schemas', () => {
  it('accepts valid itemId and rejects non-uuid or extra keys', () => {
    expect(trainingItemParamsSchema.parse({ itemId })).toEqual({ itemId });
    expect(trainingItemParamsSchema.safeParse({ itemId: 'not-a-uuid' }).success).toBe(false);
    expect(trainingItemParamsSchema.safeParse({ itemId, extra: true }).success).toBe(false);
  });

  it('accepts done/skipped and rejects other statuses or extra keys', () => {
    expect(updateTrainingItemSchema.parse({ status: 'done' })).toEqual({ status: 'done' });
    expect(updateTrainingItemSchema.parse({ status: 'skipped' })).toEqual({ status: 'skipped' });
    expect(updateTrainingItemSchema.parse({ status: 'pending' })).toEqual({ status: 'pending' });
    expect(updateTrainingItemSchema.safeParse({ status: 'done', extra: 1 }).success).toBe(false);
  });
});
