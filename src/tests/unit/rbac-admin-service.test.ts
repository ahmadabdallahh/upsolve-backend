import { AdminService } from '../../modules/rbac/admin.service';
import type {
  AdminRepository,
  AdminUserDetail,
  AdminUserSummary,
} from '../../modules/rbac/admin.types';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';

const adminId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const targetId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const context = { ip: '127.0.0.1', userAgent: 'jest' };

const user: AdminUserSummary = {
  id: targetId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  isVerified: true,
  codeforcesHandle: 'tourist',
  displayName: 'Coder',
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
  createdAt: '2026-01-03T10:15:00.000Z',
};

function createRepository(): jest.Mocked<AdminRepository> {
  return {
    listUsers: jest.fn(),
    findUserDetail: jest.fn(),
    changeRole: jest.fn(),
    deactivateUser: jest.fn(),
    reactivateUser: jest.fn(),
    revokeSessions: jest.fn(),
    listCoachStudents: jest.fn(),
    assignCoachLink: jest.fn(),
    unassignCoachLink: jest.fn(),
    listAnalyses: jest.fn(),
    findAnalysis: jest.fn(),
    listAuditEvents: jest.fn(),
  };
}

describe('AdminService', () => {
  it('forwards filters, paginates users, and validates cursors', async () => {
    const repository = createRepository();
    repository.listUsers.mockResolvedValue({ users: [user], hasMore: true });
    const service = new AdminService(repository);

    const result = await service.listUsers({
      query: 'coder',
      role: 'user',
      status: 'active',
      limit: 1,
    });
    expect(repository.listUsers).toHaveBeenCalledWith({
      query: 'coder',
      role: 'user',
      status: 'active',
      limit: 1,
      cursor: undefined,
    });
    expect(result.nextCursor).not.toBeNull();
    const decoded = JSON.parse(Buffer.from(result.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded).toMatchObject({ createdAt: user.createdAt, id: user.id });
    expect(decoded).toHaveProperty('f', expect.any(String));

    await service.listUsers({
      query: 'coder',
      role: 'user',
      status: 'active',
      limit: 1,
      cursor: result.nextCursor!,
    });
    expect(repository.listUsers).toHaveBeenLastCalledWith({
      query: 'coder',
      role: 'user',
      status: 'active',
      limit: 1,
      cursor: { createdAt: user.createdAt, id: user.id },
    });
    await expect(service.listUsers({ limit: 20, cursor: 'bad' }))
      .rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });

    await expect(service.listUsers({ limit: 1, role: 'admin', cursor: result.nextCursor! }))
      .rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
  });

  it('returns user detail with coach links and hides missing users', async () => {
    const repository = createRepository();
    const detail: AdminUserDetail = {
      ...user,
      coachLinks: { students: [], coaches: [] },
    };
    repository.findUserDetail.mockResolvedValue(detail);
    const service = new AdminService(repository);

    await expect(service.getUser(targetId)).resolves.toEqual(detail);
    repository.findUserDetail.mockResolvedValueOnce(null);
    await expect(service.getUser(targetId)).rejects.toMatchObject({ status: 404 });
  });

  it('maps role mutation outcomes including last-admin and eligibility guards', async () => {
    const repository = createRepository();
    const service = new AdminService(repository);

    repository.changeRole.mockResolvedValueOnce({ status: 'not_found' });
    await expect(service.changeRole(adminId, targetId, 'admin', context))
      .rejects.toMatchObject({ status: 404 });

    repository.changeRole.mockResolvedValueOnce({ status: 'last_admin' });
    await expect(service.changeRole(adminId, targetId, 'user', context))
      .rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN_REQUIRED' });

    repository.changeRole.mockResolvedValueOnce({ status: 'not_eligible' });
    await expect(service.changeRole(adminId, targetId, 'coach', context))
      .rejects.toMatchObject({ status: 422, code: 'ROLE_NOT_ELIGIBLE' });

    repository.changeRole.mockResolvedValueOnce({ status: 'unchanged', user });
    await expect(service.changeRole(adminId, targetId, 'user', context)).resolves.toEqual(user);
    expect(repository.changeRole).toHaveBeenCalledWith({
      actorUserId: adminId,
      targetUserId: targetId,
      toRole: 'user',
      context,
    });
  });

  it('handles deactivate, reactivate, and session revocation outcomes', async () => {
    const repository = createRepository();
    const service = new AdminService(repository);

    repository.deactivateUser.mockResolvedValueOnce({ status: 'last_admin' });
    await expect(service.deactivateUser(adminId, targetId, context))
      .rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN_REQUIRED' });
    repository.deactivateUser.mockResolvedValueOnce({ status: 'unchanged', user });
    await expect(service.deactivateUser(adminId, targetId, context)).resolves.toEqual(user);

    repository.reactivateUser.mockResolvedValueOnce({ status: 'not_found' });
    await expect(service.reactivateUser(adminId, targetId, context))
      .rejects.toMatchObject({ status: 404 });

    repository.revokeSessions.mockResolvedValueOnce({ status: 'revoked', revokedSessions: 3 });
    await expect(service.revokeSessions(adminId, targetId, context))
      .resolves.toEqual({ userId: targetId, revokedSessions: 3 });
    repository.revokeSessions.mockResolvedValueOnce({ status: 'not_found' });
    await expect(service.revokeSessions(adminId, targetId, context))
      .rejects.toMatchObject({ status: 404 });
  });

  it('paginates admin coach links and enforces link eligibility errors', async () => {
    const repository = createRepository();
    const service = new AdminService(repository);
    repository.listCoachStudents.mockResolvedValue({
      links: [{
        student: user,
        eligible: true,
        createdAt: '2026-01-04T10:00:00.000Z',
        createdBy: adminId,
      }],
      hasMore: true,
    });

    const page = await service.listCoachStudents(adminId, { limit: 1 });
    expect(page.coachId).toBe(adminId);
    expect(page.students).toHaveLength(1);
    const decoded = JSON.parse(Buffer.from(page.nextCursor!, 'base64url').toString('utf8'));
    expect(decoded).toMatchObject({ createdAt: user.createdAt, studentId: user.id });
    expect(decoded).toHaveProperty('f', expect.any(String));

    repository.listCoachStudents.mockResolvedValueOnce(null);
    await expect(service.listCoachStudents(adminId, { limit: 1 }))
      .rejects.toMatchObject({ status: 404 });

    repository.assignCoachLink.mockResolvedValueOnce({ status: 'not_found' });
    await expect(service.assignCoachStudent(adminId, adminId, targetId, context))
      .rejects.toMatchObject({ status: 404 });
    repository.assignCoachLink.mockResolvedValueOnce({ status: 'not_eligible' });
    await expect(service.assignCoachStudent(adminId, adminId, targetId, context))
      .rejects.toMatchObject({ status: 422, code: 'COACH_LINK_NOT_ELIGIBLE' });
    const link = {
      coachId: adminId,
      studentId: targetId,
      createdBy: adminId,
      createdAt: '2026-01-04T10:00:00.000Z',
    };
    repository.assignCoachLink.mockResolvedValueOnce({ status: 'linked', link });
    await expect(service.assignCoachStudent(adminId, adminId, targetId, context))
      .resolves.toEqual(link);

    repository.unassignCoachLink.mockResolvedValueOnce({ status: 'not_found' });
    await expect(service.unassignCoachStudent(adminId, adminId, targetId, context))
      .rejects.toMatchObject({ status: 404 });
    repository.unassignCoachLink.mockResolvedValueOnce({ status: 'absent' });
    await expect(service.unassignCoachStudent(adminId, adminId, targetId, context))
      .resolves.toBeUndefined();
  });

  it('lists admin analyses with filters/cursor and preserves 404/409 on report endpoints', async () => {
    const repository = createRepository();
    const service = new AdminService(repository);
    const summary = {
      id: analysisId,
      userId: targetId,
      owner: { id: targetId, username: 'coder_17', email: 'coder@example.com' },
      codeforcesUsername: 'tourist',
      status: 'pending' as const,
      startedAt: null,
      completedAt: null,
      createdAt: '2026-01-03T10:15:00.000Z',
    };
    repository.listAnalyses.mockResolvedValue({ analyses: [summary], hasMore: true });

    const result = await service.listAnalyses({
      userId: targetId,
      status: 'pending',
      limit: 1,
    });
    expect(repository.listAnalyses).toHaveBeenCalledWith({
      userId: targetId,
      status: 'pending',
      limit: 1,
      cursor: undefined,
    });
    expect(result.nextCursor).not.toBeNull();

    repository.findAnalysis.mockResolvedValueOnce(null);
    await expect(service.getAnalysis(analysisId)).rejects.toMatchObject({ status: 404 });

    const processing = {
      id: analysisId,
      userId: targetId,
      codeforcesUsername: 'tourist',
      selection: null,
      status: 'processing' as const,
      fullContent: null,
      errorCode: null,
      startedAt: '2026-01-03T10:15:00.000Z',
      completedAt: null,
      createdAt: '2026-01-03T10:15:00.000Z',
    };
    repository.findAnalysis.mockResolvedValueOnce(processing);
    await expect(service.getAnalysis(analysisId)).resolves.toMatchObject({
      id: analysisId,
      userId: targetId,
      fullContent: null,
    });
    repository.findAnalysis.mockResolvedValueOnce(processing);
    await expect(service.getAnalysisStatus(analysisId)).resolves.toMatchObject({
      id: analysisId,
      userId: targetId,
      errorCode: null,
    });
    repository.findAnalysis.mockResolvedValueOnce(processing);
    await expect(service.getAnalysisVisualizations(analysisId))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
    repository.findAnalysis.mockResolvedValueOnce(processing);
    await expect(service.exportAnalysis(analysisId, 'markdown'))
      .rejects.toMatchObject({ status: 409, code: 'ANALYSIS_NOT_COMPLETED' });
  });

  it('parses stored completed reports for admin detail, export, and visualizations', async () => {
    const deterministic = new DeterministicAnalysisEngine().analyze({
      profile: {
        handle: 'tourist',
        rank: null,
        maxRank: null,
        rating: null,
        maxRating: null,
        contribution: null,
        friendOfCount: null,
        registrationTimeSeconds: null,
      },
      submissions: [],
      ratingChanges: [],
    });
    const report = {
      schemaVersion: '1.0.0',
      ...deterministic,
      metadata: {
        analysisId,
        generatedAt: '2026-01-03T10:15:00.000Z',
        analysisWindow: { startAt: null, endAt: null },
        source: {
          provider: 'codeforces',
          handle: 'tourist',
          submissionsFetched: 0,
          ratingChangesFetched: 0,
        },
        metricVersion: '1.0.0',
        ai: { provider: 'google-genai', model: 'gemini-test', promptVersion: '1.1.0' },
      },
      interpretations: {
        performance: { summary: 'Insufficient data.', observations: [] },
        topics: { summary: 'Insufficient data.', insights: [] },
        difficulty: { summary: 'Insufficient data.', insights: [] },
        consistency: { summary: 'Insufficient data.', observations: [] },
        recommendations: { items: [] },
      },
    };
    const completed = {
      id: analysisId,
      userId: targetId,
      codeforcesUsername: 'tourist',
      selection: null,
      status: 'completed' as const,
      fullContent: report,
      errorCode: null,
      startedAt: '2026-01-03T10:15:00.000Z',
      completedAt: '2026-01-03T10:16:00.000Z',
      createdAt: '2026-01-03T10:15:00.000Z',
    };
    const repository = createRepository();
    repository.findAnalysis.mockResolvedValue(completed);
    const service = new AdminService(repository);

    await expect(service.getAnalysis(analysisId)).resolves.toMatchObject({
      id: analysisId,
      userId: targetId,
      status: 'completed',
      fullContent: expect.objectContaining({ schemaVersion: '1.0.0' }),
    });
    await expect(service.exportAnalysis(analysisId, 'markdown')).resolves.toMatchObject({
      contentType: 'text/markdown; charset=utf-8',
      filename: `analysis-${analysisId}.md`,
      body: expect.stringContaining('# Codeforces Analysis - tourist'),
    });
    await expect(service.getAnalysisVisualizations(analysisId)).resolves.toMatchObject({
      analysisId,
      ratingProgression: [],
      topicSolveRates: [],
      difficultySolveRates: [],
    });
  });

  it('lists audit events with filters and cursor pagination', async () => {
    const repository = createRepository();
    repository.listAuditEvents.mockResolvedValue({
      events: [{
        id: 'c1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d',
        actorUserId: adminId,
        targetUserId: targetId,
        action: 'role_changed',
        metadata: { fromRole: 'user', toRole: 'coach' },
        ip: '127.0.0.1',
        userAgent: 'jest',
        createdAt: '2026-01-03T10:15:00.000Z',
      }],
      hasMore: true,
    });
    const service = new AdminService(repository);

    const result = await service.listAuditEvents({
      actorUserId: adminId,
      targetUserId: targetId,
      action: 'role_changed',
      limit: 1,
    });
    expect(repository.listAuditEvents).toHaveBeenCalledWith({
      actorUserId: adminId,
      targetUserId: targetId,
      action: 'role_changed',
      limit: 1,
      cursor: undefined,
    });
    expect(result.events).toHaveLength(1);
    expect(result.nextCursor).not.toBeNull();
  });

  it('requires step-up reauthentication for every admin mutation when configured', async () => {
    const repository = createRepository();
    repository.changeRole.mockResolvedValue({ status: 'changed', user });
    repository.deactivateUser.mockResolvedValue({ status: 'changed', user });
    repository.reactivateUser.mockResolvedValue({ status: 'changed', user });
    repository.revokeSessions.mockResolvedValue({ status: 'revoked', revokedSessions: 1 });
    repository.assignCoachLink.mockResolvedValue({
      status: 'linked',
      link: { coachId: adminId, studentId: targetId, createdBy: adminId, createdAt: user.createdAt },
    });
    repository.unassignCoachLink.mockResolvedValue({ status: 'removed' });
    const passwords = {
      hash: jest.fn(),
      compare: jest.fn(async (password: string) => password === 'current-password'),
    };
    const reauth = {
      findAccount: jest.fn(async () => ({ passwordHash: 'stored-hash' })),
      passwords,
    };
    const service = new AdminService(repository, { reauth });

    const mutations = [
      () => service.changeRole(adminId, targetId, 'coach', context),
      () => service.changeRole(adminId, targetId, 'coach', context, { recentReauth: true }),
      () => service.deactivateUser(adminId, targetId, context),
      () => service.deactivateUser(adminId, targetId, context, { password: 'wrong', recentReauth: false }),
      () => service.reactivateUser(adminId, targetId, context),
      () => service.revokeSessions(adminId, targetId, context),
      () => service.assignCoachStudent(adminId, adminId, targetId, context),
      () => service.unassignCoachStudent(adminId, adminId, targetId, context),
    ];
    await expect(mutations[0]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[1]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[2]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[3]!()).rejects.toMatchObject({ status: 403, code: 'INVALID_CURRENT_PASSWORD' });
    await expect(mutations[4]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[5]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[6]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(mutations[7]!()).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });

    const proof = { password: 'current-password', recentReauth: false };
    await expect(service.changeRole(adminId, targetId, 'coach', context, proof)).resolves.toEqual(user);
    await expect(service.deactivateUser(adminId, targetId, context, proof)).resolves.toEqual(user);
    await expect(service.reactivateUser(adminId, targetId, context, proof)).resolves.toEqual(user);
    await expect(service.revokeSessions(adminId, targetId, context, proof))
      .resolves.toEqual({ userId: targetId, revokedSessions: 1 });
    await expect(service.assignCoachStudent(adminId, adminId, targetId, context, proof)).resolves.toMatchObject({
      coachId: adminId,
      studentId: targetId,
    });
    await expect(service.unassignCoachStudent(adminId, adminId, targetId, context, proof)).resolves.toBeUndefined();

    const googleService = new AdminService(repository, {
      reauth: { findAccount: jest.fn(async () => ({ passwordHash: null })), passwords },
    });
    await expect(googleService.revokeSessions(adminId, targetId, context, { recentReauth: false }))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(googleService.revokeSessions(adminId, targetId, context, { recentReauth: true }))
      .resolves.toEqual({ userId: targetId, revokedSessions: 1 });
  });
});
