import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { authenticate } from '../../middlewares/authenticate.middleware';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createAuthRouter } from '../../modules/auth/auth.routes';
import { AuthService } from '../../modules/auth/auth.service';
import type { AuthRepository, PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import { AUTHENTICATED_SESSION_MAX_AGE_MS } from '../../modules/auth/session-lifetime';
import type { MailDelivery } from '../../modules/mail/mail.types';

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

describe('authentication routes', () => {
  let app: express.Express;
  let repository: AuthRepository;

  beforeAll(async () => {
    repository = {
      createLocalAccount: jest.fn().mockResolvedValue(user),
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: 'stored-hash' }),
      findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: user.isVerified }),
      issueVerification: jest.fn().mockResolvedValue(true),
      verifyTwoFactor: jest.fn().mockResolvedValue(true),
      createTwoFactorChallenge: jest.fn().mockResolvedValue(undefined),
      consumeTwoFactorChallenge: jest.fn().mockResolvedValue(true),
      hasActiveTwoFactorChallenge: jest.fn().mockResolvedValue(true),
      confirmEmail: jest.fn().mockResolvedValue(true),
      resetPassword: jest.fn().mockResolvedValue(true),
      reactivateAccount: jest.fn().mockResolvedValue(true),
    };
    const mailer: MailDelivery = {
      sendVerification: jest.fn().mockResolvedValue(undefined),
      sendPasswordReset: jest.fn().mockResolvedValue(undefined),
      sendEmailChangeVerification: jest.fn().mockResolvedValue(undefined),
      sendEmailChanged: jest.fn().mockResolvedValue(undefined),
      sendTwoFactorCode: jest.fn().mockResolvedValue(undefined),
      sendAnalysisCompleted: jest.fn().mockResolvedValue(undefined),
      sendAnalysisFailed: jest.fn().mockResolvedValue(undefined),
    };
    const passwords: PasswordHasher = {
      hash: jest.fn().mockResolvedValue('new-hash'),
      compare: jest.fn().mockResolvedValue(true),
    };
    const service = new AuthService(repository, mailer, passwords, {
      hmacSecret: 'integration-hmac-secret-long-enough-123456',
      bcryptRounds: 12,
    });
    app = express();
    app.use(express.json());
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/csrf', createCsrfTokenHandler(FRONTEND_ORIGIN));
    app.get('/seed-expired-session', (request, response, next) => {
      request.session.userId = user.id;
      request.session.authenticatedAt = Date.now() - AUTHENTICATED_SESSION_MAX_AGE_MS;
      request.session.save((error) => error ? next(error) : response.sendStatus(204));
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/auth', createAuthRouter(service, {
      cookieSecure: false,
      cookieSameSite: 'lax',
    }));
    app.get('/me', authenticate, (request, response) => {
      response.json({ userId: request.auth?.userId });
    });
    app.use(errorMiddleware);
  });

  it('regenerates the session on login, strips credentials, and destroys it on logout', async () => {
    const client = request.agent(app);
    const csrfResponse = await client.get('/csrf').set('Origin', FRONTEND_ORIGIN);
    const csrfToken = csrfResponse.body.data.csrfToken as string;
    const login = await client
      .post('/auth/login')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken)
      .send({ identifier: ' CODER_17 ', password: 'a secure password' });

    expect(login.status).toBe(200);
    expect(login.body).toMatchObject({ data: { user } });
    expect(login.body.data.user.role).toBe('user');
    expect(login.body).not.toHaveProperty('data.user.passwordHash');

    const authenticated = await client.get('/me');
    expect(authenticated.body).toEqual({ userId: user.id });

    const missingCsrfLogout = await client
      .post('/auth/logout')
      .set('Origin', FRONTEND_ORIGIN);
    expect(missingCsrfLogout.status).toBe(403);
    expect(missingCsrfLogout.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });

    const logout = await client
      .post('/auth/logout')
      .set('Origin', FRONTEND_ORIGIN)
      .set('X-CSRF-Token', csrfToken);

    expect(logout.status).toBe(204);
    expect(logout.headers['set-cookie']?.[0]).toContain('cfai.sid=');
    expect((await client.get('/me')).status).toBe(401);

    const repeatedLogout = await client
      .post('/auth/logout')
      .set('Origin', FRONTEND_ORIGIN);

    expect(repeatedLogout.status).toBe(401);
    expect(repeatedLogout.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
  });

  it('destroys authenticated sessions after the absolute lifetime', async () => {
    const expiredClient = request.agent(app);
    await expiredClient.get('/seed-expired-session');

    expect((await expiredClient.get('/me')).status).toBe(401);
    expect((await expiredClient.get('/me')).status).toBe(401);
  });

  it('binds two-factor login and resend to the returned challenge token', async () => {
    const client = request.agent(app);
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf };
    const enabled = { ...user, twoFactorEnabled: true, passwordHash: 'stored-hash' };
    (repository.findByIdentifier as jest.Mock).mockResolvedValueOnce(enabled);
    const login = await client.post('/auth/login').set(headers)
      .send({ identifier: 'coder_17', password: 'a secure password' });
    expect(login.status).toBe(202);
    expect(login.body).toMatchObject({ data: { twoFactorRequired: true, email: user.email } });
    const challengeToken = login.body.data.challengeToken as string;
    expect(challengeToken).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect((await client.get('/me')).status).toBe(401);

    const missing = await client.post('/auth/login/two-factor/resend').set(headers)
      .send({ email: user.email });
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const resent = await client.post('/auth/login/two-factor/resend').set(headers)
      .send({ email: user.email, challengeToken });
    expect(resent.status).toBe(202);
    expect(repository.hasActiveTwoFactorChallenge).toHaveBeenCalled();

    (repository.findByIdentifier as jest.Mock).mockResolvedValueOnce(enabled);
    const verified = await client.post('/auth/login/two-factor').set(headers)
      .send({ email: user.email, code: '123456', challengeToken });
    expect(verified.status).toBe(200);
    expect(verified.body.data.user.id).toBe(user.id);
    expect(repository.consumeTwoFactorChallenge).toHaveBeenCalled();
  });

  it('skips CSRF on logout for an expired authenticated session so authenticate clears it', async () => {
    const expiredClient = request.agent(app);
    await expiredClient.get('/seed-expired-session');

    const logout = await expiredClient
      .post('/auth/logout')
      .set('Origin', FRONTEND_ORIGIN);

    expect(logout.status).toBe(401);
    expect(logout.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    expect(logout.headers['set-cookie']?.[0]).toContain('cfai.sid=;');
  });
});
