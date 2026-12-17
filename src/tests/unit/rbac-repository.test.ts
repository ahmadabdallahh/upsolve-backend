import type { Pool, PoolClient } from 'pg';
import { PostgresAdminAuditRepository } from '../../modules/rbac/admin-audit.repository';
import { PostgresAdminRepository } from '../../modules/rbac/admin.repository';
import { PostgresRbacRepository } from '../../modules/rbac/rbac.repository';
import { RoleBootstrapService } from '../../modules/rbac/role-bootstrap.service';

const adminId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const targetId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const studentId = 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const context = { ip: '127.0.0.1', userAgent: 'jest-agent' };

interface QueryCall {
  text: string;
  values: unknown[];
}

function createClient(handler: (call: QueryCall) => { rows?: unknown[]; rowCount?: number } = () => ({ rows: [] })) {
  const calls: QueryCall[] = [];
  const client = {
    query: jest.fn(async (text: string, values: unknown[] = []) => {
      const call = { text, values };
      calls.push(call);
      const result = handler(call);
      return { rows: result.rows ?? [], rowCount: result.rowCount ?? result.rows?.length ?? 0 };
    }),
    release: jest.fn(),
  } as unknown as PoolClient;
  const pool = { connect: jest.fn(async () => client), query: client.query } as unknown as Pool;
  return { client, pool, calls };
}

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: targetId,
    username: 'coder_17',
    email: 'coder@example.com',
    role: 'user',
    is_verified: true,
    codeforces_handle: 'tourist',
    created_at: '2026-01-03T10:15:00.000Z',
    display_name: null,
    bio: null,
    links: {},
    avatar_key: null,
    deactivated_at: null,
    ...overrides,
  };
}

describe('PostgresRbacRepository', () => {
  it('maps access state and returns null for missing users', async () => {
    const { pool, client } = createClient((call) => {
      if (call.text.includes('FROM users WHERE id')) {
        return {
          rows: [{
            role: 'coach',
            is_verified: true,
            deactivated_at: '2026-01-04T00:00:00.000Z',
          }],
        };
      }
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(pool).findAccessState(adminId)).resolves.toEqual({
      role: 'coach',
      isVerified: true,
      deactivatedAt: '2026-01-04T00:00:00.000Z',
    });
    expect(client.query).toHaveBeenCalledWith(
      'SELECT role, is_verified, deactivated_at FROM users WHERE id = $1',
      [adminId],
    );

    const missing = createClient(() => ({ rows: [] }));
    await expect(new PostgresRbacRepository(missing.pool).findAccessState(adminId))
      .resolves.toBeNull();
  });

  it('bootstraps only when there is no active admin and records an audit event', async () => {
    const active = createClient((call) => {
      if (call.text.includes('SELECT EXISTS')) return { rows: [{ has_active_admin: true }] };
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(active.pool).bootstrapInitialAdmin('admin@example.com'))
      .resolves.toBe(false);
    expect(active.calls.some((call) => call.text.includes('UPDATE users'))).toBe(false);
    expect(active.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const noCandidate = createClient((call) => {
      if (call.text.includes('SELECT EXISTS')) return { rows: [{ has_active_admin: false }] };
      if (call.text.includes('FROM users')) return { rows: [] };
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(noCandidate.pool)
      .bootstrapInitialAdmin('admin@example.com')).resolves.toBe(false);
    expect(noCandidate.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const promoted = createClient((call) => {
      if (call.text.includes('SELECT EXISTS')) return { rows: [{ has_active_admin: false }] };
      if (call.text.includes('SELECT id') && call.text.includes('lower(email)')) {
        return { rows: [{ id: targetId }] };
      }
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(promoted.pool)
      .bootstrapInitialAdmin('admin@example.com')).resolves.toBe(true);
    const update = promoted.calls.find((call) => call.text.includes('UPDATE users SET role'));
    expect(update?.values).toEqual([targetId]);
    const audit = promoted.calls.find((call) => call.text.includes('INSERT INTO admin_audit_events'));
    expect(audit?.values).toEqual([
      null,
      targetId,
      'admin_bootstrapped',
      JSON.stringify({ email: 'admin@example.com' }),
      null,
      null,
    ]);
  });
});

describe('RoleBootstrapService', () => {
  it('skips empty email and normalizes before delegating', async () => {
    const repository = { bootstrapInitialAdmin: jest.fn().mockResolvedValue(true) };
    await expect(new RoleBootstrapService(repository, '   ').ensureInitialAdmin())
      .resolves.toBe(false);
    expect(repository.bootstrapInitialAdmin).not.toHaveBeenCalled();

    await expect(new RoleBootstrapService(repository, '  Admin@Example.COM ').ensureInitialAdmin())
      .resolves.toBe(true);
    expect(repository.bootstrapInitialAdmin).toHaveBeenCalledWith('admin@example.com');
  });
});

describe('PostgresAdminRepository', () => {
  it('blocks demoting or deactivating the last active admin', async () => {
    const demote = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ id: adminId, role: 'admin' })] };
      }
      if (call.text.includes('COUNT(*)')) return { rows: [{ count: 1 }] };
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(demote.pool).changeRole({
      actorUserId: adminId,
      targetUserId: adminId,
      toRole: 'user',
      context,
    })).resolves.toEqual({ status: 'last_admin' });
    expect(demote.calls.some((call) => call.text.includes('UPDATE users SET role'))).toBe(false);
    expect(demote.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const deactivate = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ id: adminId, role: 'admin' })] };
      }
      if (call.text.includes('COUNT(*)')) return { rows: [{ count: 1 }] };
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(deactivate.pool).deactivateUser({
      actorUserId: adminId,
      targetUserId: adminId,
      context,
    })).resolves.toEqual({ status: 'last_admin' });
    expect(deactivate.calls.some((call) => call.text.includes('DELETE FROM session'))).toBe(false);
    expect(deactivate.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);
  });

  it('records role change audit metadata and is idempotent for the same role', async () => {
    const repository = new PostgresAdminRepository(createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ role: 'user' })] };
      }
      if (call.text.includes('UPDATE users SET role')) {
        return { rows: [userRow({ role: 'coach' })] };
      }
      return { rows: [] };
    }).pool);
    const changed = await repository.changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'coach',
      context,
    });
    expect(changed.status).toBe('changed');

    const noOp = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ role: 'coach' })] };
      }
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(noOp.pool).changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'coach',
      context,
    })).resolves.toMatchObject({ status: 'unchanged' });
    expect(noOp.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events'))).toBe(false);

    const audit = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ role: 'user' })] };
      }
      if (call.text.includes('UPDATE users SET role')) {
        return { rows: [userRow({ role: 'coach' })] };
      }
      if (call.text.includes('INSERT INTO admin_audit_events')) {
        return { rows: [] };
      }
      return { rows: [] };
    });
    await new PostgresAdminRepository(audit.pool).changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'coach',
      context,
    });
    const insert = audit.calls.find((call) => call.text.includes('INSERT INTO admin_audit_events'));
    expect(insert?.values).toEqual([
      adminId,
      targetId,
      'role_changed',
      JSON.stringify({ fromRole: 'user', toRole: 'coach' }),
      '127.0.0.1',
      'jest-agent',
    ]);

    const ineligible = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ is_verified: false })] };
      }
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(ineligible.pool).changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'admin',
      context,
    })).resolves.toEqual({ status: 'not_eligible' });
  });

  it('assigns and unassigns coach links with audit only on state change', async () => {
    const assignInserted = createClient((call) => {
      if (call.text.includes('WHERE id = ANY($1::uuid[])')) {
        return {
          rows: [
            { id: adminId, role: 'coach', is_verified: true, deactivated_at: null },
            { id: studentId, role: 'user', is_verified: true, deactivated_at: null },
          ],
        };
      }
      if (call.text.includes('INSERT INTO coach_students')) {
        return {
          rows: [{
            coach_id: adminId,
            student_id: studentId,
            created_by: adminId,
            created_at: '2026-01-05T10:00:00.000Z',
          }],
        };
      }
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(assignInserted.pool).assignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toEqual({
      status: 'linked',
      created: true,
      link: {
        coachId: adminId,
        studentId,
        createdBy: adminId,
        createdAt: '2026-01-05T10:00:00.000Z',
      },
    });
    expect(assignInserted.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(true);

    const assignExisting = createClient((call) => {
      if (call.text.includes('WHERE id = ANY($1::uuid[])')) {
        return {
          rows: [
            { id: adminId, role: 'coach', is_verified: true, deactivated_at: null },
            { id: studentId, role: 'user', is_verified: true, deactivated_at: null },
          ],
        };
      }
      if (call.text.includes('INSERT INTO coach_students')) return { rows: [] };
      if (call.text.includes('SELECT coach_id, student_id')) {
        return {
          rows: [{
            coach_id: adminId,
            student_id: studentId,
            created_by: adminId,
            created_at: '2026-01-05T10:00:00.000Z',
          }],
        };
      }
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(assignExisting.pool).assignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toMatchObject({ status: 'linked', created: false });
    expect(assignExisting.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const removed = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = ANY($1::uuid[])')) {
        return { rows: [{ id: adminId }, { id: studentId }] };
      }
      if (call.text.includes('DELETE FROM coach_students')) return { rows: [], rowCount: 1 };
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(removed.pool).unassignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toEqual({ status: 'removed' });
    expect(removed.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(true);

    const absent = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = ANY($1::uuid[])')) {
        return { rows: [{ id: adminId }, { id: studentId }] };
      }
      if (call.text.includes('DELETE FROM coach_students')) return { rows: [], rowCount: 0 };
      return { rows: [] };
    });
    await expect(new PostgresAdminRepository(absent.pool).unassignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toEqual({ status: 'absent' });
    expect(absent.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);
  });
});

describe('PostgresAdminAuditRepository', () => {
  it('lists audit events with filters, cursor, and metadata mapping', async () => {
    const queries: QueryCall[] = [];
    const pool = {
      query: jest.fn(async (text: string, values: unknown[] = []) => {
        queries.push({ text, values });
        return {
          rows: [{
            id: 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d',
            actor_user_id: adminId,
            target_user_id: targetId,
            action: 'role_changed',
            metadata: { fromRole: 'user', toRole: 'admin' },
            ip: '127.0.0.1',
            user_agent: 'jest',
            created_at: '2026-01-03T10:15:00.000Z',
          }],
        };
      }),
    } as unknown as Pool;
    const repository = new PostgresAdminAuditRepository(pool);

    const result = await repository.list({
      actorUserId: adminId,
      targetUserId: targetId,
      action: 'role_changed',
      limit: 1,
      cursor: { createdAt: '2026-01-03T10:15:00.000Z', id: 'd1d2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d' },
    });

    expect(result.events).toEqual([{
      id: 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d',
      actorUserId: adminId,
      targetUserId: targetId,
      action: 'role_changed',
      metadata: { fromRole: 'user', toRole: 'admin' },
      ip: '127.0.0.1',
      userAgent: 'jest',
      createdAt: '2026-01-03T10:15:00.000Z',
    }]);
    expect(result.hasMore).toBe(false);
    expect(queries[0]?.values).toEqual([
      adminId,
      targetId,
      'role_changed',
      '2026-01-03T10:15:00.000Z',
      'd1d2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d',
      2,
    ]);
  });
});
