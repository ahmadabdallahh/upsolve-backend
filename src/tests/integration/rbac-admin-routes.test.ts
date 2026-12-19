import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createRequireRole } from '../../middlewares/require-role.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AdminService } from '../../modules/rbac/admin.service';
import type { AdminRepository, AdminUserSummary } from '../../modules/rbac/admin.types';
import { createAdminRouter } from '../../modules/rbac/admin.routes';
import type { UserRole } from '../../modules/rbac/rbac.types';

const adminId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const targetId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const user: AdminUserSummary = {
  id: targetId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  isVerified: true,
  codeforcesHandle: 'tourist',
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

describe('admin RBAC routes', () => {
  let app: express.Express;
  let repository: jest.Mocked<AdminRepository>;
  let role: UserRole = 'admin';

  beforeAll(() => {
    repository = {
      listUsers: jest.fn().mockResolvedValue({ users: [user], hasMore: false }),
      findUserDetail: jest.fn().mockResolvedValue({
        ...user,
        coachLinks: { students: [], coaches: [] },
      }),
      changeRole: jest.fn().mockResolvedValue({ status: 'changed', user }),
      deactivateUser: jest.fn().mockResolvedValue({ status: 'changed', user }),
      reactivateUser: jest.fn().mockResolvedValue({ status: 'unchanged', user }),
      revokeSessions: jest.fn().mockResolvedValue({ status: 'revoked', revokedSessions: 2 }),
      listCoachStudents: jest.fn().mockResolvedValue({
        links: [{ student: user, eligible: true, createdAt: user.createdAt, createdBy: adminId }],
        hasMore: false,
      }),
      assignCoachLink: jest.fn().mockResolvedValue({
        status: 'linked',
        link: {
          coachId: adminId,
          studentId: targetId,
          createdBy: adminId,
          createdAt: user.createdAt,
        },
      }),
      unassignCoachLink: jest.fn().mockResolvedValue({ status: 'removed' }),
      listAnalyses: jest.fn().mockResolvedValue({
        analyses: [{
          id: analysisId,
          userId: targetId,
          owner: { id: targetId, username: user.username, email: user.email },
          codeforcesUsername: 'tourist',
          status: 'processing',
          startedAt: user.createdAt,
          completedAt: null,
          createdAt: user.createdAt,
        }],
        hasMore: false,
      }),
      findAnalysis: jest.fn().mockResolvedValue({
        id: analysisId,
        userId: targetId,
        codeforcesUsername: 'tourist',
        selection: null,
        status: 'processing',
        fullContent: null,
        errorCode: null,
        startedAt: user.createdAt,
        completedAt: null,
        createdAt: user.createdAt,
      }),
      listAuditEvents: jest.fn().mockResolvedValue({
        events: [{
          id: 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d',
          actorUserId: adminId,
          targetUserId: targetId,
          action: 'role_changed',
          metadata: { fromRole: 'user', toRole: 'coach' },
          ip: null,
          userAgent: null,
          createdAt: user.createdAt,
        }],
        hasMore: false,
      }),
    };
    const requireAdmin = createRequireRole({
      findAccessState: async () => ({
        role,
        isVerified: true,
        deactivatedAt: null,
      }),
    })('admin');
    app = express();
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/authenticate-test-session', (request_, response) => {
      request_.session.userId = adminId;
      request_.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use('/api/v1/admin', createAdminRouter(new AdminService(repository), requireAdmin));
    app.use(errorMiddleware);
  });

  beforeEach(() => {
    role = 'admin';
  });

  it('lists/filters users and enforces the admin role guard', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const list = await client.get('/api/v1/admin/users?query=coder&role=user&limit=10');
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ data: { users: [user], nextCursor: null } });
    expect(repository.listUsers).toHaveBeenCalledWith({
      query: 'coder',
      role: 'user',
      status: undefined,
      limit: 10,
      cursor: undefined,
    });

    expect((await client.get('/api/v1/admin/users?unknown=1')).status).toBe(422);
    role = 'user';
    expect((await client.get('/api/v1/admin/users')).status).toBe(403);
  });

  it('handles role mutation with actor/audit context and last-admin conflicts', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const changed = await client
      .patch(`/api/v1/admin/users/${targetId}/role`)
      .set('User-Agent', 'jest-agent')
      .send({ role: 'coach' });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ data: { user } });
    expect(repository.changeRole).toHaveBeenCalledWith({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'coach',
      context: { ip: expect.any(String), userAgent: 'jest-agent' },
    });

    repository.changeRole.mockResolvedValueOnce({ status: 'last_admin' });
    const conflict = await client
      .patch(`/api/v1/admin/users/${targetId}/role`)
      .send({ role: 'user' });
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ error: { code: 'LAST_ADMIN_REQUIRED' } });
  });

  it('truncates admin audit User-Agent to 512 characters', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const longAgent = 'a'.repeat(700);
    await client
      .post(`/api/v1/admin/users/${targetId}/deactivate`)
      .set('User-Agent', longAgent);
    expect(repository.deactivateUser).toHaveBeenLastCalledWith({
      actorUserId: adminId,
      targetUserId: targetId,
      context: { ip: expect.any(String), userAgent: 'a'.repeat(512) },
    });
  });

  it('handles account lifecycle, session revocation, and coach link routes', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    expect((await client.post(`/api/v1/admin/users/${targetId}/deactivate`)).status).toBe(200);
    expect((await client.post(`/api/v1/admin/users/${targetId}/reactivate`)).status).toBe(200);

    const revoked = await client.delete(`/api/v1/admin/users/${targetId}/sessions`);
    expect(revoked.status).toBe(200);
    expect(revoked.body).toEqual({ data: { userId: targetId, revokedSessions: 2 } });

    const links = await client.get(`/api/v1/admin/coaches/${adminId}/students`);
    expect(links.status).toBe(200);
    expect(links.body).toMatchObject({ data: { coachId: adminId, nextCursor: null } });

    repository.assignCoachLink.mockResolvedValueOnce({ status: 'not_eligible' });
    const ineligible = await client.put(`/api/v1/admin/coaches/${adminId}/students/${targetId}`);
    expect(ineligible.status).toBe(422);
    expect(ineligible.body).toMatchObject({ error: { code: 'COACH_LINK_NOT_ELIGIBLE' } });

    const assigned = await client.put(`/api/v1/admin/coaches/${adminId}/students/${targetId}`);
    expect(assigned.status).toBe(200);
    expect(assigned.body).toMatchObject({ data: { link: { coachId: adminId, studentId: targetId } } });

    expect((await client.delete(`/api/v1/admin/coaches/${adminId}/students/${targetId}`)).status)
      .toBe(204);
  });

  it('serves admin analyses and audit events', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const list = await client.get(`/api/v1/admin/analyses?userId=${targetId}&status=processing`);
    expect(list.status).toBe(200);
    expect(list.body.data.analyses[0]).toMatchObject({ id: analysisId, userId: targetId });
    expect(repository.listAnalyses).toHaveBeenCalledWith({
      userId: targetId,
      status: 'processing',
      limit: 20,
      cursor: undefined,
    });

    const detail = await client.get(`/api/v1/admin/analyses/${analysisId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      data: { analysis: { id: analysisId, userId: targetId, status: 'processing' } },
    });

    const status = await client.get(`/api/v1/admin/analyses/${analysisId}/status`);
    expect(status.status).toBe(200);
    expect(status.body.data.analysis).toMatchObject({ id: analysisId, userId: targetId });

    const visualization = await client.get(`/api/v1/admin/analyses/${analysisId}/visualizations`);
    expect(visualization.status).toBe(409);

    const exportResult = await client.get(`/api/v1/admin/analyses/${analysisId}/export?format=csv`);
    expect(exportResult.status).toBe(409);

    const audit = await client.get(`/api/v1/admin/audit-events?action=role_changed`);
    expect(audit.status).toBe(200);
    expect(audit.body.data.events[0]).toMatchObject({ action: 'role_changed' });
    expect(repository.listAuditEvents).toHaveBeenCalledWith({
      actorUserId: undefined,
      targetUserId: undefined,
      action: 'role_changed',
      limit: 20,
      cursor: undefined,
    });

    repository.findUserDetail.mockResolvedValueOnce(null);
    expect((await client.get(`/api/v1/admin/users/${targetId}`)).status).toBe(404);
  });
});
