import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { AccountService } from '../../modules/users/account.service';
import type {
  AccountRepository,
  EmailChangeRepository,
} from '../../modules/users/account.types';
import { createUsersRouter } from '../../modules/users/users.routes';
import { UsersService } from '../../modules/users/users.service';
import type { UserRepository } from '../../modules/users/users.types';
import type { UserAccount } from '../../modules/auth/auth.types';
import { mailDeliveryStub } from '../helpers/fakes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const user: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: 'tourist',
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};

describe('account routes', () => {
  let app: express.Express;
  let accountRepository: jest.Mocked<AccountRepository>;
  let emailChanges: jest.Mocked<EmailChangeRepository>;

  beforeAll(() => {
    accountRepository = {
      findAccount: jest.fn().mockResolvedValue({
        id: userId,
        email: 'coder@example.com',
        isVerified: true,
        twoFactorEnabled: false,
        passwordHash: null,
      }),
      findUserAccount: jest.fn().mockResolvedValue(user),
      emailInUse: jest.fn().mockResolvedValue(false),
      updatePassword: jest.fn().mockResolvedValue(true),
      deactivateAccount: jest.fn().mockResolvedValue('ok'),
      deleteAccount: jest.fn().mockResolvedValue('ok'),
      listGoogleAccounts: jest.fn().mockResolvedValue([
        { provider: 'google', linkedAt: '2026-01-03T10:15:00.000Z' },
      ]),
      unlinkGoogleAccount: jest.fn().mockResolvedValue({ status: 'no_password' }),
      issueTwoFactorSetup: jest.fn().mockResolvedValue(true),
      confirmTwoFactorSetup: jest.fn().mockResolvedValue(true),
      setTwoFactorEnabled: jest.fn(),
    };
    emailChanges = {
      issueEmailChange: jest.fn().mockResolvedValue(true),
      confirmEmailChange: jest.fn().mockResolvedValue({
        oldEmail: 'coder@example.com',
        newEmail: 'new@example.com',
      }),
    };
    const userRepository: jest.Mocked<UserRepository> = {
      findById: jest.fn().mockResolvedValue(user),
      updateProfile: jest.fn().mockResolvedValue(user),
      isUsernameAvailable: jest.fn().mockResolvedValue(true),
      listActiveCoachesForStudent: jest.fn().mockResolvedValue([]),
      listActiveCoachIdsForStudent: jest.fn().mockResolvedValue([]),
    };
    const accountService = new AccountService(
      accountRepository,
      mailDeliveryStub(),
      {
        hash: jest.fn().mockResolvedValue('new-hash'),
        compare: jest.fn().mockResolvedValue(true),
      },
      emailChanges,
      { hmacSecret: 'integration-hmac-secret-with-32-chars', bcryptRounds: 12 },
    );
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
      request.session.userId = userId;
      request.session.authenticatedAt = Date.now();
      response.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/users', createUsersRouter(new UsersService(userRepository), accountService));
    app.use(errorMiddleware);
  });

  it('exposes email change, Google listing, and recent re-auth account deletion', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf };

    const accounts = await client.get('/users/me/oauth-accounts');
    expect(accounts.status).toBe(200);
    expect(accounts.body).toEqual({
      data: { accounts: [{ provider: 'google', linkedAt: '2026-01-03T10:15:00.000Z' }] },
    });

    const requested = await client
      .post('/users/me/email')
      .set(headers)
      .send({ email: 'new@example.com' });
    expect(requested.status).toBe(202);
    expect(emailChanges.issueEmailChange).toHaveBeenCalledTimes(1);

    const deleted = await client.delete('/users/me').set(headers);
    expect(deleted.status).toBe(204);
    expect(accountRepository.deleteAccount).toHaveBeenCalledWith(userId);
  });

  it('soft-deactivates an account after recent re-auth and clears the session', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    const deactivated = await client
      .post('/users/me/deactivate')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrf);
    expect(deactivated.status).toBe(204);
    expect(accountRepository.deactivateAccount).toHaveBeenCalledWith(userId);
    expect(deactivated.headers['set-cookie']?.[0]).toContain('cfai.sid=;');
  });
});
