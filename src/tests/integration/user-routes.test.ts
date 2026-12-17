import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createUsersRouter } from '../../modules/users/users.routes';
import { UsersService } from '../../modules/users/users.service';
import type { UserRepository } from '../../modules/users/users.types';
import type { UserAccount } from '../../modules/auth/auth.types';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const user: UserAccount = {
  id: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac',
  username: 'coder_17',
  email: 'coder@example.com',
  codeforcesHandle: null,
  isVerified: true,
  createdAt: '2026-01-03T10:15:00.000Z',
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
    expect(profile.body).toEqual({ data: { user } });
    expect(repository.findById).toHaveBeenCalledWith(user.id);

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
    expect(repository.updateProfile).toHaveBeenCalledWith(user.id, { username: 'new_name' });
  });
});
