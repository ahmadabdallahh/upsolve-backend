import express from 'express';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createAuthRouter } from '../../modules/auth/auth.routes';
import { AuthService } from '../../modules/auth/auth.service';
import type { AuthRepository, PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import { GoogleOAuthService } from '../../modules/auth/google-oauth.service';
import type { GoogleIdentityProvider, GoogleOAuthRepository } from '../../modules/auth/google-oauth.types';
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

describe('Google OAuth routes', () => {
  let app: express.Express;
  let verifyCode: jest.Mock;
  let oauthRepository: GoogleOAuthRepository & {
    findUserByGoogleSubject: jest.Mock;
    findUserByEmail: jest.Mock;
    findUserById: jest.Mock;
  };
  let authRepository: AuthRepository & {
    issueVerification: jest.Mock;
    createTwoFactorChallenge: jest.Mock;
  };
  let mailer: MailDelivery;

  beforeAll(async () => {
    let nonce = '';
    const provider: GoogleIdentityProvider = {
      createPkce: async () => ({ verifier: 'pkce-verifier', challenge: 'pkce-challenge' }),
      createAuthorizationUrl: ({ state, nonce: value }) => {
        nonce = value;
        const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        url.searchParams.set('state', state);
        url.searchParams.set('nonce', value);
        return url.toString();
      },
      verifyCode: jest.fn(async () => ({
        subject: 'google-subject', email: user.email, emailVerified: true, nonce,
      })),
    };
    verifyCode = provider.verifyCode as jest.Mock;
    oauthRepository = {
      findUserByGoogleSubject: jest.fn().mockResolvedValue(user),
      findUserByEmail: jest.fn().mockResolvedValue(user),
      findUserById: jest.fn().mockResolvedValue(user),
      hasGoogleAccount: jest.fn().mockResolvedValue(false),
      createGoogleAccount: jest.fn(),
      linkGoogleAccount: jest.fn(),
    };
    const oauthService = new GoogleOAuthService(oauthRepository, provider, { clientId: 'test-client-id' });
    authRepository = {
      createLocalAccount: jest.fn().mockResolvedValue(user),
      findByIdentifier: jest.fn(),
      findByEmail: jest.fn(),
      issueVerification: jest.fn().mockResolvedValue(true),
      verifyTwoFactor: jest.fn(),
      createTwoFactorChallenge: jest.fn().mockResolvedValue(undefined),
      consumeTwoFactorChallenge: jest.fn().mockResolvedValue(true),
      hasActiveTwoFactorChallenge: jest.fn().mockResolvedValue(true),
      confirmEmail: jest.fn(),
      resetPassword: jest.fn(),
      reactivateAccount: jest.fn(),
    };
    mailer = {
      sendVerification: jest.fn(),
      sendPasswordReset: jest.fn(),
      sendEmailChangeVerification: jest.fn(),
      sendEmailChanged: jest.fn(),
      sendTwoFactorCode: jest.fn().mockResolvedValue(undefined),
      sendAnalysisCompleted: jest.fn(),
      sendAnalysisFailed: jest.fn(),
    };
    const passwords: PasswordHasher = { hash: jest.fn(), compare: jest.fn() };
    const authService = new AuthService(authRepository, mailer, passwords, {
      hmacSecret: 'integration-hmac-secret-long-enough-123456',
      bcryptRounds: 12,
    });
    app = express();
    app.use(session({
      name: 'cfai.sid',
      secret: 'integration-session-secret-long-enough-123456',
      resave: false,
      saveUninitialized: false,
    }));
    app.get('/seed-session', (request, response, next) => {
      request.session.userId = user.id;
      request.session.authenticatedAt = Date.now();
      request.session.save((error) => error ? next(error) : response.sendStatus(204));
    });
    app.get('/expire-session', (request, response, next) => {
      request.session.authenticatedAt = Date.now() - AUTHENTICATED_SESSION_MAX_AGE_MS;
      request.session.save((error) => error ? next(error) : response.sendStatus(204));
    });
    app.get('/session-state', (request, response) => {
      response.json({
        userId: request.session.userId ?? null,
        authenticatedAt: request.session.authenticatedAt ?? null,
        oauthState: request.session.oauthState?.mode ?? null,
      });
    });
    app.use('/auth', createAuthRouter(
      authService,
      { cookieSecure: false, cookieSameSite: 'lax' },
      oauthService,
      FRONTEND_ORIGIN,
    ));
    app.use(errorMiddleware);
  });

  it('persists OAuth state, regenerates the login session, and rejects callback replay as an error redirect', async () => {
    const client = request.agent(app);
    const start = await client.get('/auth/google').redirects(0);
    const cookie = start.headers['set-cookie']?.[0];
    const authorization = new URL(start.headers.location!);
    const state = authorization.searchParams.get('state')!;
    expect(start.status).toBe(302);
    expect(authorization.origin).toBe('https://accounts.google.com');

    const callback = await client.get('/auth/google/callback').query({ code: 'oauth-code', state }).redirects(0);
    const authenticatedCookie = callback.headers['set-cookie']?.[0];
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe(`${FRONTEND_ORIGIN}/auth/callback?status=success`);
    expect(authenticatedCookie).not.toBe(cookie);
    expect(verifyCode).toHaveBeenCalledWith('oauth-code', 'pkce-verifier');

    const replay = await client.get('/auth/google/callback').query({ code: 'oauth-code', state }).redirects(0);
    expect(replay.status).toBe(302);
    expect(replay.headers.location).toBe(`${FRONTEND_ORIGIN}/auth/callback?status=error&code=BAD_REQUEST`);
  });

  it('redirects Google 2FA accounts without creating a session and issues a bound challenge', async () => {
    oauthRepository.findUserByGoogleSubject.mockResolvedValueOnce({ ...user, twoFactorEnabled: true });
    const client = request.agent(app);
    const start = await client.get('/auth/google').redirects(0);
    const state = new URL(start.headers.location!).searchParams.get('state')!;
    const callback = await client.get('/auth/google/callback').query({ code: 'oauth-code', state }).redirects(0);

    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.location!);
    expect(location.pathname).toBe('/auth/callback');
    expect(location.searchParams.get('status')).toBe('two_factor');
    expect(location.searchParams.get('email')).toBe(user.email);
    expect(location.searchParams.get('challengeToken')).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(authRepository.issueVerification).toHaveBeenCalledWith(expect.objectContaining({
      userId: user.id, purpose: 'two_factor',
    }));
    expect(authRepository.createTwoFactorChallenge).toHaveBeenCalledWith(expect.objectContaining({
      userId: user.id, email: user.email, jti: expect.any(String),
    }));
    expect(mailer.sendTwoFactorCode).toHaveBeenCalledWith(user.email, expect.stringMatching(/^\d{6}$/));
    const sessionState = await client.get('/session-state');
    expect(sessionState.body).toMatchObject({ userId: null, authenticatedAt: null });
  });

  it('starts Google linking via authenticated GET and redirects link errors with a stable code', async () => {
    const client = request.agent(app);
    await client.get('/seed-session');
    const started = await client.get('/auth/google/link').redirects(0);
    expect(started.status).toBe(302);
    expect(new URL(started.headers.location!).origin).toBe('https://accounts.google.com');
    expect((await client.get('/session-state')).body.oauthState).toBe('link');
    const state = new URL(started.headers.location!).searchParams.get('state')!;
    oauthRepository.findUserById.mockResolvedValueOnce({ ...user, email: 'other@example.com' });

    const mismatch = await client.get('/auth/google/callback').query({ code: 'oauth-code', state }).redirects(0);
    expect(mismatch.status).toBe(302);
    expect(mismatch.headers.location).toBe(`${FRONTEND_ORIGIN}/auth/callback?status=error&code=OAUTH_EMAIL_MISMATCH`);
  });

  it('destroys an expired authenticated session and clears its cookie on link callback', async () => {
    const client = request.agent(app);
    const seeded = await client.get('/seed-session');
    const originalCookie = seeded.headers['set-cookie']?.[0]?.split(';')[0];
    expect(originalCookie).toBeDefined();
    const startLink = await client.post('/auth/google/link').redirects(0);
    expect(startLink.status).toBe(302);
    const state = new URL(startLink.headers.location!).searchParams.get('state')!;

    await client.get('/expire-session');
    const callback = await client.get('/auth/google/callback').query({ code: 'oauth-code', state }).redirects(0);
    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe(`${FRONTEND_ORIGIN}/auth/callback?status=error&code=AUTH_REQUIRED`);
    expect(callback.headers['set-cookie']?.[0]).toContain('cfai.sid=;');

    const oldSession = await request(app).get('/session-state').set('Cookie', originalCookie!);
    expect(oldSession.body).toEqual({ userId: null, authenticatedAt: null, oauthState: null });
  });
});
