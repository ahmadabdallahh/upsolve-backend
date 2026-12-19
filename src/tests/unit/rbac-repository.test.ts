import type { Pool, PoolClient } from 'pg';
import { PostgresAdminAuditRepository } from '../../modules/rbac/admin-audit.repository';
import { PostgresAdminUsersRepository } from '../../modules/rbac/admin-users.repository';
import { PostgresAdminRepository } from '../../modules/rbac/admin.repository';
import { PostgresRbacRepository } from '../../modules/rbac/rbac.repository';
import { RBAC_ADMIN_ADVISORY_LOCK_SQL } from '../../modules/rbac/rbac.constants';
import { RoleBootstrapService } from '../../modules/rbac/role-bootstrap.service';
import { logger } from '../../utils/logger';

const adminId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const targetId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const studentId = 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const context = { ip: '127.0.0.1', userAgent: 'jest-agent' };

const actorSnapshot = { id: adminId, username: 'admin_user', email: 'admin@example.com' };
const targetSnapshot = { id: targetId, username: 'coder_17', email: 'coder@example.com' };
const studentSnapshot = { id: studentId, username: 'student_17', email: 'student@example.com' };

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

function adminRepository(pool: Pool): PostgresAdminRepository {
  return new PostgresAdminRepository(pool, {
    list: jest.fn().mockResolvedValue({ events: [], hasMore: false }),
  });
}

function isIdentityQuery(text: string): boolean {
  return text.includes('SELECT id, username, email FROM users');
}

function identityRows(...rows: Array<{ id: string; username: string; email: string }>) {
  return { rows };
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
    deactivated_by_admin: false,
    ...overrides,
  };
}

function auditMetadata(calls: QueryCall[]): Record<string, unknown> {
  const insert = calls.find((call) => call.text.includes('INSERT INTO admin_audit_events'));
  expect(insert).toBeDefined();
  return JSON.parse(String(insert?.values[3])) as Record<string, unknown>;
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
      .resolves.toBe('admin_exists');
    expect(active.calls.some((call) => call.text.includes('UPDATE users'))).toBe(false);
    expect(active.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const noCandidate = createClient((call) => {
      if (call.text.includes('SELECT EXISTS')) return { rows: [{ has_active_admin: false }] };
      if (call.text.includes('FROM users')) return { rows: [] };
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(noCandidate.pool)
      .bootstrapInitialAdmin('admin@example.com')).resolves.toBe('no_candidate');
    expect(noCandidate.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const promoted = createClient((call) => {
      if (call.text.includes('SELECT EXISTS')) return { rows: [{ has_active_admin: false }] };
      if (call.text.includes('SELECT id') && call.text.includes('lower(email)')) {
        return { rows: [{ id: targetId }] };
      }
      if (isIdentityQuery(call.text)) {
        return identityRows({ id: targetId, username: 'coder_17', email: 'admin@example.com' });
      }
      return { rows: [] };
    });
    await expect(new PostgresRbacRepository(promoted.pool)
      .bootstrapInitialAdmin('admin@example.com')).resolves.toBe('promoted');
    const update = promoted.calls.find((call) => call.text.includes('UPDATE users SET role'));
    expect(update?.values).toEqual([targetId]);
    const audit = promoted.calls.find((call) => call.text.includes('INSERT INTO admin_audit_events'));
    expect(audit?.values.slice(0, 3)).toEqual([null, targetId, 'admin_bootstrapped']);
    expect(auditMetadata(promoted.calls)).toEqual({
      email: 'admin@example.com',
      actor: null,
      target: { id: targetId, username: 'coder_17', email: 'admin@example.com' },
    });
  });
});

describe('RoleBootstrapService', () => {
  it('skips empty email and normalizes before delegating', async () => {
    const repository = { bootstrapInitialAdmin: jest.fn().mockResolvedValue('promoted') };
    await expect(new RoleBootstrapService(repository, '   ').ensureInitialAdmin())
      .resolves.toBe(false);
    expect(repository.bootstrapInitialAdmin).not.toHaveBeenCalled();

    await expect(new RoleBootstrapService(repository, '  Admin@Example.COM ').ensureInitialAdmin())
      .resolves.toBe(true);
    expect(repository.bootstrapInitialAdmin).toHaveBeenCalledWith('admin@example.com');
  });

  it('caches admin_exists and promoted outcomes permanently', async () => {
    const adminExists = { bootstrapInitialAdmin: jest.fn().mockResolvedValue('admin_exists') };
    const adminExistsService = new RoleBootstrapService(adminExists, 'admin@example.com');
    await expect(adminExistsService.ensureInitialAdmin()).resolves.toBe(false);
    await expect(adminExistsService.ensureInitialAdmin()).resolves.toBe(false);
    expect(adminExists.bootstrapInitialAdmin).toHaveBeenCalledTimes(1);

    const promoted = { bootstrapInitialAdmin: jest.fn().mockResolvedValue('promoted') };
    const promotedService = new RoleBootstrapService(promoted, 'admin@example.com');
    await expect(promotedService.ensureInitialAdmin()).resolves.toBe(true);
    await expect(promotedService.ensureInitialAdmin()).resolves.toBe(false);
    expect(promoted.bootstrapInitialAdmin).toHaveBeenCalledTimes(1);
  });

  it('cools down no_candidate retries and warns once per attempt', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    let now = 1_000;
    const repository = { bootstrapInitialAdmin: jest.fn().mockResolvedValue('no_candidate') };
    const service = new RoleBootstrapService(repository, 'admin@example.com', {
      now: () => now,
      retryMs: 30_000,
    });

    await expect(service.ensureInitialAdmin()).resolves.toBe(false);
    await expect(service.ensureInitialAdmin()).resolves.toBe(false);
    expect(repository.bootstrapInitialAdmin).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    now += 29_999;
    await expect(service.ensureInitialAdmin()).resolves.toBe(false);
    expect(repository.bootstrapInitialAdmin).toHaveBeenCalledTimes(1);

    now += 1;
    await expect(service.ensureInitialAdmin()).resolves.toBe(false);
    expect(repository.bootstrapInitialAdmin).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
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
    await expect(adminRepository(demote.pool).changeRole({
      actorUserId: adminId,
      targetUserId: adminId,
      toRole: 'user',
      context,
    })).resolves.toEqual({ status: 'last_admin' });
    expect(demote.calls.some((call) => call.text.includes('UPDATE users SET role'))).toBe(false);
    expect(demote.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);
    expect(demote.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(true);

    const demoteUnverifiedToCoach = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ id: adminId, role: 'admin', is_verified: false })] };
      }
      if (call.text.includes('COUNT(*)')) return { rows: [{ count: 1 }] };
      return { rows: [] };
    });
    await expect(adminRepository(demoteUnverifiedToCoach.pool).changeRole({
      actorUserId: adminId,
      targetUserId: adminId,
      toRole: 'coach',
      context,
    })).resolves.toEqual({ status: 'last_admin' });
    expect(demoteUnverifiedToCoach.calls.some((call) => call.text.includes('UPDATE users SET role')))
      .toBe(false);

    const deactivate = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ id: adminId, role: 'admin' })] };
      }
      if (call.text.includes('COUNT(*)')) return { rows: [{ count: 1 }] };
      return { rows: [] };
    });
    await expect(adminRepository(deactivate.pool).deactivateUser({
      actorUserId: adminId,
      targetUserId: adminId,
      context,
    })).resolves.toEqual({ status: 'last_admin' });
    expect(deactivate.calls.some((call) => call.text.includes('DELETE FROM session'))).toBe(false);
    expect(deactivate.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);
    expect(deactivate.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(true);
  });

  it('records role change audit metadata and is idempotent for the same role', async () => {
    const repository = adminRepository(createClient((call) => {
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
    await expect(adminRepository(noOp.pool).changeRole({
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
      if (isIdentityQuery(call.text)) {
        return identityRows(actorSnapshot, targetSnapshot);
      }
      return { rows: [] };
    });
    await adminRepository(audit.pool).changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'coach',
      context,
    });
    const insert = audit.calls.find((call) => call.text.includes('INSERT INTO admin_audit_events'));
    expect(insert?.values.slice(0, 3)).toEqual([adminId, targetId, 'role_changed']);
    expect(insert?.values.slice(4)).toEqual(['127.0.0.1', 'jest-agent']);
    expect(auditMetadata(audit.calls)).toEqual({
      fromRole: 'user',
      toRole: 'coach',
      actor: actorSnapshot,
      target: targetSnapshot,
    });

    const ineligible = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ is_verified: false })] };
      }
      return { rows: [] };
    });
    await expect(adminRepository(ineligible.pool).changeRole({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'admin',
      context,
    })).resolves.toEqual({ status: 'not_eligible' });
  });

  it('records identity snapshots for deactivate and reactivate audits', async () => {
    const deactivate = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow()] };
      }
      if (call.text.includes('UPDATE users SET deactivated_at = now()')) {
        return { rows: [userRow({ deactivated_at: '2026-01-04T00:00:00.000Z' })] };
      }
      if (isIdentityQuery(call.text)) {
        return identityRows(actorSnapshot, targetSnapshot);
      }
      return { rows: [] };
    });
    await expect(adminRepository(deactivate.pool).deactivateUser({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toMatchObject({ status: 'changed' });
    expect(deactivate.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(true);
    expect(auditMetadata(deactivate.calls)).toEqual({
      actor: actorSnapshot,
      target: targetSnapshot,
    });

    const reactivate = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return { rows: [userRow({ deactivated_at: '2026-01-04T00:00:00.000Z', deactivated_by_admin: true })] };
      }
      if (call.text.includes('UPDATE users SET deactivated_at = NULL')) {
        return { rows: [userRow()] };
      }
      if (isIdentityQuery(call.text)) {
        return identityRows(actorSnapshot, targetSnapshot);
      }
      return { rows: [] };
    });
    await expect(adminRepository(reactivate.pool).reactivateUser({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toMatchObject({ status: 'changed' });
    expect(reactivate.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(false);
    expect(auditMetadata(reactivate.calls)).toEqual({
      actor: actorSnapshot,
      target: targetSnapshot,
    });
  });

  it('upgrades self-deactivated users to admin-deactivated and keeps flag idempotence', async () => {
    const upgraded = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return {
          rows: [userRow({
            deactivated_at: '2026-01-04T00:00:00.000Z',
            deactivated_by_admin: false,
          })],
        };
      }
      if (call.text.includes('UPDATE users SET deactivated_by_admin = true')) {
        return {
          rows: [userRow({
            deactivated_at: '2026-01-04T00:00:00.000Z',
            deactivated_by_admin: true,
          })],
        };
      }
      if (isIdentityQuery(call.text)) return identityRows(actorSnapshot, targetSnapshot);
      return { rows: [] };
    });
    await expect(adminRepository(upgraded.pool).deactivateUser({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toMatchObject({ status: 'changed' });
    expect(upgraded.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(true);
    expect(upgraded.calls.some((call) => call.text.includes('UPDATE users SET deactivated_by_admin = true')))
      .toBe(true);
    expect(upgraded.calls.some((call) => call.text.includes('DELETE FROM session'))).toBe(true);
    expect(auditMetadata(upgraded.calls)).toEqual({
      previousDeactivatedByAdmin: false,
      actor: actorSnapshot,
      target: targetSnapshot,
    });

    const alreadyAdminDeactivated = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = $1 FOR UPDATE')) {
        return {
          rows: [userRow({
            deactivated_at: '2026-01-04T00:00:00.000Z',
            deactivated_by_admin: true,
          })],
        };
      }
      return { rows: [] };
    });
    await expect(adminRepository(alreadyAdminDeactivated.pool).deactivateUser({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toMatchObject({ status: 'unchanged' });
    expect(alreadyAdminDeactivated.calls.some((call) => call.text.includes('UPDATE users'))).toBe(false);
    expect(alreadyAdminDeactivated.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);
  });

  it('revokes sessions without taking the admin advisory lock', async () => {
    const revoke = createClient((call) => {
      if (call.text === 'SELECT id FROM users WHERE id = $1 FOR UPDATE') return { rows: [{ id: targetId }] };
      if (call.text.includes("DELETE FROM session")) return { rowCount: 2 };
      if (isIdentityQuery(call.text)) return identityRows(actorSnapshot, targetSnapshot);
      return { rows: [] };
    });
    await expect(adminRepository(revoke.pool).revokeSessions({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toEqual({ status: 'revoked', revokedSessions: 2 });
    expect(revoke.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(false);
    expect(auditMetadata(revoke.calls)).toEqual({
      revokedSessions: 2,
      actor: actorSnapshot,
      target: targetSnapshot,
    });

    const raced = createClient((call) => {
      if (call.text === 'SELECT id FROM users WHERE id = $1 FOR UPDATE') {
        return { rows: [{ id: targetId }] };
      }
      if (call.text.includes('INSERT INTO admin_audit_events')) {
        throw Object.assign(new Error('fk'), { code: '23503' });
      }
      return { rows: [] };
    });
    await expect(adminRepository(raced.pool).revokeSessions({
      actorUserId: adminId,
      targetUserId: targetId,
      context,
    })).resolves.toEqual({ status: 'not_found' });
  });

  it('assigns and unassigns coach links with audit only on state change', async () => {
    const assignInserted = createClient((call) => {
      if (isIdentityQuery(call.text)) return identityRows(actorSnapshot, studentSnapshot);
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
    await expect(adminRepository(assignInserted.pool).assignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toEqual({
      status: 'linked',
      link: {
        coachId: adminId,
        studentId,
        createdBy: adminId,
        createdAt: '2026-01-05T10:00:00.000Z',
      },
    });
    expect(assignInserted.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(true);
    expect(assignInserted.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(false);
    expect(auditMetadata(assignInserted.calls)).toEqual({
      coachId: adminId,
      studentId,
      actor: actorSnapshot,
      target: studentSnapshot,
    });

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
    await expect(adminRepository(assignExisting.pool).assignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toMatchObject({ status: 'linked' });
    expect(assignExisting.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(false);

    const removed = createClient((call) => {
      if (isIdentityQuery(call.text)) return identityRows(actorSnapshot, studentSnapshot);
      if (call.text.includes('FROM users WHERE id = ANY($1::uuid[])')) {
        return { rows: [{ id: adminId }, { id: studentId }] };
      }
      if (call.text.includes('DELETE FROM coach_students')) return { rows: [], rowCount: 1 };
      return { rows: [] };
    });
    await expect(adminRepository(removed.pool).unassignCoachLink({
      actorUserId: adminId,
      coachId: adminId,
      studentId,
      context,
    })).resolves.toEqual({ status: 'removed' });
    expect(removed.calls.some((call) => call.text.includes('INSERT INTO admin_audit_events')))
      .toBe(true);
    expect(removed.calls.some((call) => call.text === RBAC_ADMIN_ADVISORY_LOCK_SQL)).toBe(false);
    const lockQuery = removed.calls.find((call) => call.text.includes('FROM users WHERE id = ANY($1::uuid[])'));
    expect(lockQuery?.text).toContain('ORDER BY id');
    expect(lockQuery?.text).toContain('FOR UPDATE');
    expect(auditMetadata(removed.calls)).toEqual({
      coachId: adminId,
      studentId,
      actor: actorSnapshot,
      target: studentSnapshot,
    });

    const absent = createClient((call) => {
      if (call.text.includes('FROM users WHERE id = ANY($1::uuid[])')) {
        return { rows: [{ id: adminId }, { id: studentId }] };
      }
      if (call.text.includes('DELETE FROM coach_students')) return { rows: [], rowCount: 0 };
      return { rows: [] };
    });
    await expect(adminRepository(absent.pool).unassignCoachLink({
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
    expect(queries[0]?.text).toContain('(created_at, id) <');
    expect(queries[0]?.text).toContain('ORDER BY created_at DESC, id DESC');
    expect(queries[0]?.text).not.toContain('date_trunc');
  });
});

describe('PostgresAdminUsersRepository', () => {
  it('uses raw timestamp keyset ordering and prefix search predicates', async () => {
    const queries: QueryCall[] = [];
    const pool = {
      query: jest.fn(async (text: string, values: unknown[] = []) => {
        queries.push({ text, values });
        return { rows: [userRow()] };
      }),
    } as unknown as Pool;
    const repository = new PostgresAdminUsersRepository(pool);

    await repository.listUsers({
      query: 'cod',
      role: 'user',
      status: 'active',
      limit: 10,
      cursor: { createdAt: '2026-01-03T10:15:00.000Z', id: targetId },
    });

    expect(queries[0]?.text).toContain("lower(username) LIKE lower($1::text) || '%'");
    expect(queries[0]?.text).toContain('(created_at, id)');
    expect(queries[0]?.text).toContain('ORDER BY created_at DESC, id DESC');
    expect(queries[0]?.text).not.toContain('date_trunc');
  });
});
