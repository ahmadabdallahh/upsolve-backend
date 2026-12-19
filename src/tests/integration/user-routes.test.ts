import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createUsersRouter } from '../../modules/users/users.routes';
import { UsersService } from '../../modules/users/users.service';
import type { CoachSummary, UserRepository } from '../../modules/users/users.types';
import type { UserAccount } from '../../modules/auth/auth.types';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const user: UserAccount = {
  id: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac',
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};
const coach: CoachSummary = {
  id: '0f8c7a2e-9d6f-4b3a-b2d1-9d5e6f1a2b3c',
  username: 'coach_1',
  role: 'coach',
  codeforcesHandle: 'coach_cf',
  isVerified: true,
  createdAt: '2026-01-02T10:15:00.000Z',
  displayName: 'Coach One',
  bio: 'Helps students',
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
};

describe('user profile routes', () => {
  let app: express.Express;
  let repository: jest.Mocked<UserRepository>;

  beforeAll(async () => {
    repository = {
      findById: jest.fn().mockResolvedValue(user),
      updateProfile: jest.fn().mockImplementation(async (_userId, input) => ({
        ...user,
        ...input,
      })),
      isUsernameAvailable: jest.fn().mockResolvedValue(true),
      listActiveCoachesForStudent: jest.fn().mockResolvedValue([]),
      listActiveCoachIdsForStudent: jest.fn().mockResolvedValue([]),
    };
    app = express();
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/csrf', createCsrfTokenHandler(FRONTEND_ORIGIN));
    app.get('/authenticate-test-session', (request, response) => {
      request.session.userId = user.id;
      request.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/users', createUsersRouter(new UsersService(repository)));
    app.use(errorMiddleware);
  });

  it('uses the session identity and rejects client-supplied ownership fields', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrfResponse = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const csrfToken = csrfResponse.body.data.csrfToken as string;

    const profile = await client.get('/users/me');
    expect(profile.body).toEqual({ data: { user, coachIds: [] } });
    expect(profile.body.data.user.role).toBe('user');
    expect(repository.findById).toHaveBeenCalledWith(user.id);
    expect(repository.listActiveCoachIdsForStudent).toHaveBeenCalledWith(user.id);

    const invalidUpdate = await client
      .patch('/users/me')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ username: 'changed_name', userId: 'untrusted-user-id' });
    expect(invalidUpdate.status).toBe(422);
    expect(repository.updateProfile).not.toHaveBeenCalled();

    const update = await client
      .patch('/users/me')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ username: ' New_Name ' });
    expect(update.status).toBe(200);
    expect(update.body.data.user.role).toBe('user');
    expect(update.body).not.toHaveProperty('data.coachIds');
    expect(repository.updateProfile).toHaveBeenCalledWith(user.id, { username: 'new_name' });

    const invalidLink = await client
      .patch('/users/me')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ links: { github: 'not-a-url' } });
    expect(invalidLink.status).toBe(422);
    expect(invalidLink.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('returns active assigned coach IDs on profile and lists active coach summaries', async () => {
    repository.listActiveCoachIdsForStudent.mockResolvedValueOnce([coach.id]);
    repository.listActiveCoachesForStudent.mockResolvedValueOnce([coach]);
    const client = request.agent(app);
    await client.get('/authenticate-test-session');

    const profile = await client.get('/users/me');
    expect(profile.status).toBe(200);
    expect(profile.body).toEqual({ data: { user, coachIds: [coach.id] } });

    const coaches = await client.get('/users/me/coaches');
    expect(coaches.status).toBe(200);
    expect(coaches.body).toEqual({ data: { coaches: [coach] } });
    expect(repository.listActiveCoachesForStudent).toHaveBeenCalledWith(user.id);
  });
});
