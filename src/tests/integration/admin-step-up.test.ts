import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AdminService } from '../../modules/rbac/admin.service';
import type { AdminRepository, AdminUserSummary } from '../../modules/rbac/admin.types';
import { createAdminRouter } from '../../modules/rbac/admin.routes';

const adminId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const targetId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const user: AdminUserSummary = {
  id: targetId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  isVerified: true,
  codeforcesHandle: null,
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

function buildApp(passwordHash: string | null, authenticatedAtAgeMs = 0) {
  const repository = {
    listUsers: jest.fn().mockResolvedValue({ users: [], hasMore: false }),
    findUserDetail: jest.fn(),
    changeRole: jest.fn().mockResolvedValue({ status: 'changed', user }),
    deactivateUser: jest.fn().mockResolvedValue({ status: 'changed', user }),
    reactivateUser: jest.fn().mockResolvedValue({ status: 'changed', user }),
    revokeSessions: jest.fn().mockResolvedValue({ status: 'revoked', revokedSessions: 1 }),
    listCoachStudents: jest.fn(),
    assignCoachLink: jest.fn().mockResolvedValue({
      status: 'linked',
      link: { coachId: adminId, studentId: targetId, createdBy: adminId, createdAt: user.createdAt },
    }),
    unassignCoachLink: jest.fn().mockResolvedValue({ status: 'removed' }),
    listAnalyses: jest.fn(),
    findAnalysis: jest.fn(),
    listAuditEvents: jest.fn(),
  } as jest.Mocked<AdminRepository>;
  const passwords = {
    hash: jest.fn(),
    compare: jest.fn(async (password: string) => password === 'current-password'),
  };
  const service = new AdminService(repository, {
    reauth: { findAccount: jest.fn(async () => ({ passwordHash })), passwords },
  });
  const requireAdmin = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.auth = { userId: adminId };
    next();
  };
  const app = express();
  app.use(express.json());
  app.use(session({
    name: 'cfai.sid',
    secret: 'integration-session-secret-long-enough-123456',
    resave: false,
    saveUninitialized: false,
  }));
  app.get('/seed', (req, res) => {
    req.session.userId = adminId;
    req.session.authenticatedAt = Date.now() - authenticatedAtAgeMs;
    res.status(204).end();
  });
  // authenticate middleware reads req.session.userId/authenticatedAt; seed via header-less cookie.
  app.use('/api/v1/admin', createAdminRouter(service, requireAdmin as never));
  app.use(errorMiddleware);
  return { app, repository };
}

describe('admin mutation step-up authentication', () => {
  it('rejects local-password admins without currentPassword and accepts a valid password', async () => {
    const { app, repository } = buildApp('stored-hash');
    const agent = request.agent(app);
    await agent.get('/seed');

    const missing = await agent.patch(`/api/v1/admin/users/${targetId}/role`).send({ role: 'coach' });
    expect(missing.status).toBe(403);
    expect(missing.body).toMatchObject({ error: { code: 'REAUTH_REQUIRED' } });
    expect(repository.changeRole).not.toHaveBeenCalled();

    const wrong = await agent.post(`/api/v1/admin/users/${targetId}/deactivate`)
      .send({ currentPassword: 'wrong' });
    expect(wrong.status).toBe(403);
    expect(wrong.body).toMatchObject({ error: { code: 'INVALID_CURRENT_PASSWORD' } });

    const ok = await agent.patch(`/api/v1/admin/users/${targetId}/role`)
      .send({ role: 'coach', currentPassword: 'current-password' });
    expect(ok.status).toBe(200);
    expect(repository.changeRole).toHaveBeenCalled();

    const link = await agent.put(`/api/v1/admin/coaches/${adminId}/students/${targetId}`)
      .send({ password: 'current-password' });
    expect(link.status).toBe(200);
    const unassign = await agent.delete(`/api/v1/admin/coaches/${adminId}/students/${targetId}`)
      .send({ currentPassword: 'current-password' });
    expect(unassign.status).toBe(204);
  });

  it('allows Google-only admins only with a recent login and leaves reads unaffected', async () => {
    const recent = buildApp(null, 60_000);
    const recentAgent = request.agent(recent.app);
    await recentAgent.get('/seed');
    expect((await recentAgent.delete(`/api/v1/admin/users/${targetId}/sessions`)).status).toBe(200);

    const stale = buildApp(null, 20 * 60_000);
    const staleAgent = request.agent(stale.app);
    await staleAgent.get('/seed');
    const denied = await staleAgent.delete(`/api/v1/admin/users/${targetId}/sessions`);
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ error: { code: 'REAUTH_REQUIRED' } });
    expect((await staleAgent.get('/api/v1/admin/users')).status).toBe(200);
  });

  it('rejects unexpected body fields on reauth mutations', async () => {
    const { app } = buildApp('stored-hash');
    const agent = request.agent(app);
    await agent.get('/seed');
    const response = await agent.post(`/api/v1/admin/users/${targetId}/reactivate`)
      .send({ password: 'current-password', extra: true });
    expect(response.status).toBe(422);
  });
});
