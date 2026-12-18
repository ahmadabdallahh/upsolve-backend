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
        subject: 'google-subject',
        email: user.email,
        emailVerified: true,
        nonce,
      })),
    };
    verifyCode = provider.verifyCode as jest.Mock;
    const oauthRepository: GoogleOAuthRepository = {
      findUserByGoogleSubject: jest.fn().mockResolvedValue(user),
      findUserByEmail: jest.fn().mockResolvedValue(user),
      findUserById: jest.fn().mockResolvedValue(user),
      hasGoogleAccount: jest.fn().mockResolvedValue(false),
      createGoogleAccount: jest.fn(),
      linkGoogleAccount: jest.fn(),
    };
    const oauthService = new GoogleOAuthService(oauthRepository, provider, { clientId: 'test-client-id' });
    const authRepository: AuthRepository = {
      createLocalAccount: jest.fn().mockResolvedValue(user),
      findByIdentifier: jest.fn(),
      findByEmail: jest.fn(),
      issueVerification: jest.fn(),
      verifyTwoFactor: jest.fn(),
      confirmEmail: jest.fn(),
      resetPassword: jest.fn(),
      reactivateAccount: jest.fn(),
    };
    const mailer: MailDelivery = {
      sendVerification: jest.fn(),
      sendPasswordReset: jest.fn(),
      sendEmailChangeVerification: jest.fn(),
      sendEmailChanged: jest.fn(),
      sendTwoFactorCode: jest.fn(),
      sendAnalysisCompleted: jest.fn(),
      sendAnalysisFailed: jest.fn(),
    };
    const passwords: PasswordHasher = {
      hash: jest.fn(),
      compare: jest.fn(),
    };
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

  it('persists OAuth state, regenerates the login session, and rejects callback replay', async () => {
    const client = request.agent(app);
    const start = await client.get('/auth/google').redirects(0);
    const cookie = start.headers['set-cookie']?.[0];
    const authorization = new URL(start.headers.location!);
    const state = authorization.searchParams.get('state')!;

    expect(start.status).toBe(302);
    expect(authorization.origin).toBe('https://accounts.google.com');

    const callback = await client
      .get('/auth/google/callback')
      .query({ code: 'oauth-code', state })
      .redirects(0);
    const authenticatedCookie = callback.headers['set-cookie']?.[0];

    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe(`${FRONTEND_ORIGIN}/auth/callback?status=success`);
    expect(authenticatedCookie).not.toBe(cookie);
    expect(verifyCode).toHaveBeenCalledWith('oauth-code', 'pkce-verifier');

    const replay = await client
      .get('/auth/google/callback')
      .query({ code: 'oauth-code', state })
      .redirects(0);
    expect(replay.status).toBe(400);
  });

  it('destroys an expired authenticated session and clears its cookie on link callback', async () => {
    const client = request.agent(app);
    const seeded = await client.get('/seed-session');
    const originalCookie = seeded.headers['set-cookie']?.[0]?.split(';')[0];
    expect(originalCookie).toBeDefined();

    const startLink = await client.post('/auth/google/link').redirects(0);
    expect(startLink.status).toBe(302);
    const authorization = new URL(startLink.headers.location!);
    const state = authorization.searchParams.get('state')!;

    await client.get('/expire-session');
    const callback = await client
      .get('/auth/google/callback')
      .query({ code: 'oauth-code', state })
      .redirects(0);

    expect(callback.status).toBe(401);
    expect(callback.body).toMatchObject({ error: { code: 'AUTH_REQUIRED' } });
    expect(callback.headers['set-cookie']?.[0]).toContain('cfai.sid=;');

    const oldSession = await request(app)
      .get('/session-state')
      .set('Cookie', originalCookie!);
    expect(oldSession.body).toEqual({ userId: null, authenticatedAt: null, oauthState: null });
  });
});
