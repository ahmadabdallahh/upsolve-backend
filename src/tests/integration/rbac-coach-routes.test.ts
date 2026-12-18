import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createRequireRole } from '../../middlewares/require-role.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AnalysisHistoryService } from '../../modules/analysis/analysis-history.service';
import type { AnalysisRepository } from '../../modules/analysis/analysis.types';
import { CoachService } from '../../modules/rbac/coach.service';
import type { CoachRepository, CoachStudentProfile } from '../../modules/rbac/coach.types';
import { createCoachRouter } from '../../modules/rbac/coach.routes';
import type { UserRole } from '../../modules/rbac/rbac.types';

const coachId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const studentId = 'b1c2d3e4-f5a6-47b8-9c0d-1e2f3a4b5c6d';
const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';

const student: CoachStudentProfile = {
  id: studentId,
  username: 'coder_17',
  role: 'user',
  codeforcesHandle: 'tourist',
  isVerified: true,
  createdAt: '2026-01-03T10:15:00.000Z',
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
};

describe('coach RBAC routes', () => {
  let app: express.Express;
  let coachRepository: jest.Mocked<CoachRepository>;
  let analysisRepository: jest.Mocked<AnalysisRepository>;
  let role: UserRole = 'coach';

  beforeAll(() => {
    coachRepository = {
      listEligibleStudents: jest.fn().mockResolvedValue({ students: [student], hasMore: false }),
      findEligibleStudent: jest.fn().mockResolvedValue(null),
    };
    analysisRepository = {
      createAndStart: jest.fn(),
      markCancelled: jest.fn(),
      markFailed: jest.fn(),
      complete: jest.fn(),
      listOwned: jest.fn().mockResolvedValue({
        entries: [{
          id: analysisId,
          userId: studentId,
          codeforcesUsername: 'tourist',
          selection: null,
          status: 'processing',
          errorCode: null,
          startedAt: student.createdAt,
          completedAt: null,
          createdAt: student.createdAt,
        }],
        hasMore: false,
      }),
      findOwned: jest.fn().mockResolvedValue({
        id: analysisId,
        userId: studentId,
        codeforcesUsername: 'tourist',
        selection: null,
        status: 'processing',
        fullContent: null,
        errorCode: null,
        startedAt: student.createdAt,
        completedAt: null,
        createdAt: student.createdAt,
      }),
      deleteOwned: jest.fn(),
      bulkDeleteOwned: jest.fn(),
      createRetry: jest.fn(),
      cancelActive: jest.fn(),
      findOwnerEmail: jest.fn(),
      findSavedHandle: jest.fn(),
      recoverStale: jest.fn(),
    };
    const requireCoach = createRequireRole({
      findAccessState: async () => ({
        role,
        isVerified: true,
        deactivatedAt: null,
      }),
    })('coach');
    app = express();
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/authenticate-test-session', (request_, response) => {
      request_.session.userId = coachId;
      request_.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(
      '/api/v1/coach',
      createCoachRouter(
        new CoachService(coachRepository, new AnalysisHistoryService(analysisRepository)),
        requireCoach,
      ),
    );
    app.use(errorMiddleware);
  });

  beforeEach(() => {
    role = 'coach';
  });

  it('returns only exact basic student profiles and enforces the coach guard', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const list = await client.get('/api/v1/coach/students');
    expect(list.status).toBe(200);
    expect(list.body).toEqual({ data: { students: [student], nextCursor: null } });
    expect(list.body.data.students[0]).not.toHaveProperty('email');

    role = 'user';
    expect((await client.get('/api/v1/coach/students')).status).toBe(403);

    role = 'coach';
    coachRepository.findEligibleStudent.mockResolvedValueOnce(student);
    const detail = await client.get(`/api/v1/coach/students/${studentId}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toEqual({ data: { student } });
  });

  it('hides unassigned students behind 404 and scopes analyses to eligible students', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    expect((await client.get(`/api/v1/coach/students/${studentId}`)).status).toBe(404);
    expect((await client.get(`/api/v1/coach/students/${studentId}/analyses`)).status).toBe(404);
    expect((await client.get(`/api/v1/coach/students/${studentId}/analyses/${analysisId}`)).status)
      .toBe(404);
    expect(analysisRepository.listOwned).not.toHaveBeenCalled();
    expect(analysisRepository.findOwned).not.toHaveBeenCalled();

    coachRepository.findEligibleStudent.mockResolvedValue(student);
    const analyses = await client.get(`/api/v1/coach/students/${studentId}/analyses?limit=10`);
    expect(analyses.status).toBe(200);
    expect(analyses.body).toEqual({
      data: {
        analyses: [{
          id: analysisId,
          codeforcesUsername: 'tourist',
          selection: null,
          status: 'processing',
          startedAt: student.createdAt,
          completedAt: null,
          createdAt: student.createdAt,
        }],
        nextCursor: null,
      },
    });
    expect(analysisRepository.listOwned).toHaveBeenCalledWith(studentId, 10, undefined);

    const analysis = await client.get(`/api/v1/coach/students/${studentId}/analyses/${analysisId}`);
    expect(analysis.status).toBe(200);
    expect(analysis.body.data.analysis).toMatchObject({ id: analysisId, fullContent: null });
    expect(analysisRepository.findOwned).toHaveBeenCalledWith(analysisId, studentId);

    const status = await client.get(
      `/api/v1/coach/students/${studentId}/analyses/${analysisId}/status`,
    );
    expect(status.status).toBe(200);
    expect(status.body.data.analysis).toMatchObject({ id: analysisId, errorCode: null });

    const visualizations = await client.get(
      `/api/v1/coach/students/${studentId}/analyses/${analysisId}/visualizations`,
    );
    expect(visualizations.status).toBe(409);
    expect(visualizations.body).toMatchObject({ error: { code: 'ANALYSIS_NOT_COMPLETED' } });
  });
});
