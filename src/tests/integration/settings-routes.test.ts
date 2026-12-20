import express from 'express';
import sharp from 'sharp';
import session from 'express-session';
import request from 'supertest';
import { errorMiddleware } from '../../middlewares/error.middleware';
import { createCsrfProtection, createCsrfTokenHandler } from '../../middlewares/csrf.middleware';
import type { UserAccount } from '../../modules/auth/auth.types';
import { createUnsubscribeToken } from '../../modules/users/unsubscribe.token';
import { createPreferencesRouter } from '../../modules/users/preferences.routes';
import { AuthAuditService } from '../../modules/audit/audit.service';
import type { AuthAuditRepository } from '../../modules/audit/audit.types';
import { AvatarService } from '../../modules/users/avatar.service';
import type { AvatarStorage } from '../../modules/users/avatar.storage';
import { createAvatarRouter } from '../../modules/users/avatar.routes';
import { ExportService } from '../../modules/users/export.service';
import { PreferencesService } from '../../modules/users/preferences.service';
import type { PreferencesRepository } from '../../modules/users/preferences.types';
import { defaultPreferences } from '../../modules/users/preferences.types';
import { SessionsService } from '../../modules/users/sessions.service';
import type { SessionRepository } from '../../modules/users/sessions.types';
import type { AvatarRepository, UserRepository } from '../../modules/users/users.types';
import { UsersService } from '../../modules/users/users.service';
import { createUsersRouter } from '../../modules/users/users.routes';

const FRONTEND_ORIGIN = 'http://localhost:5173';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const rateLimitTestUserId = 'a82e26a7-632a-4627-b508-e1d508adcd53';
const HMAC_SECRET = 'integration-hmac-secret-long-enough-123456';
let png: Buffer;

const baseUser: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
};

describe('account settings routes', () => {
  let app: express.Express;
  let user: UserAccount;
  let userRepository: jest.Mocked<UserRepository & AvatarRepository>;
  let preferencesRepository: jest.Mocked<PreferencesRepository>;
  let sessionRepository: jest.Mocked<SessionRepository>;
  let auditRepository: jest.Mocked<AuthAuditRepository>;
  let avatarFiles: Map<string, Buffer>;
  let avatarCounter: number;
  let exportFindAccount: jest.Mock;

  beforeAll(async () => {
    png = await sharp({
      create: { width: 4, height: 4, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 1 } },
    }).png().toBuffer();
    user = { ...baseUser };
    let storedPreferences = defaultPreferences();
    userRepository = {
      findById: jest.fn().mockImplementation(async () => user),
      updateProfile: jest.fn().mockImplementation(async (_id, input) => {
        user = { ...user, ...input } as UserAccount;
        return user;
      }),
      isUsernameAvailable: jest.fn().mockResolvedValue(true),
      listActiveCoachesForStudent: jest.fn().mockResolvedValue([]),
      listActiveCoachIdsForStudent: jest.fn().mockResolvedValue([]),
      updateAvatarKey: jest.fn().mockImplementation(async (_id, key) => {
        const previousKey = user.avatarUrl ? user.avatarUrl.split('?v=')[1] ?? null : null;
        user = { ...user, avatarUrl: key ? `/api/v1/avatars/${userId}?v=${key}` : null };
        return { user, previousKey };
      }),
      findAvatarKey: jest.fn().mockImplementation(async () => (
        user.avatarUrl ? user.avatarUrl.split('?v=')[1] ?? null : null
      )),
    };
    preferencesRepository = {
      get: jest.fn().mockImplementation(async () => storedPreferences),
      patch: jest.fn().mockImplementation(async (_id, input) => {
        storedPreferences = {
          ...storedPreferences,
          ...input,
          notifications: { ...storedPreferences.notifications, ...(input.notifications ?? {}) },
        };
        return storedPreferences;
      }),
      reset: jest.fn().mockImplementation(async () => {
        storedPreferences = defaultPreferences();
      }),
    };
    sessionRepository = {
      touch: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([{
        id: 'current-session',
        current: true,
        ip: '127.0.0.1',
        userAgent: 'jest',
        createdAt: '2026-01-03T10:15:00.000Z',
        lastSeenAt: '2026-01-03T10:15:00.000Z',
      }]),
      revokeOthers: jest.fn().mockResolvedValue(2),
      revokeOne: jest.fn().mockResolvedValue(true),
    };
    auditRepository = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue({
        events: [{
          id: '8a1beb2f-4e45-48bc-8e51-698cf3401f92',
          event: 'login',
          ip: '127.0.0.1',
          userAgent: 'jest',
          createdAt: '2026-01-03T10:15:00.000Z',
        }],
        hasMore: false,
      }),
    };
    avatarFiles = new Map();
    avatarCounter = 0;
    const storage: AvatarStorage = {
      save: jest.fn(async (buffer, extension) => {
        const key = `avatar-${++avatarCounter}.${extension}`;
        avatarFiles.set(key, buffer);
        return key;
      }),
      read: jest.fn(async (key) => avatarFiles.get(key) ?? null),
      remove: jest.fn(async (key) => { avatarFiles.delete(key); }),
    };

    const preferencesService = new PreferencesService(preferencesRepository, userRepository, {
      hmacSecret: HMAC_SECRET,
    });
    const avatarService = new AvatarService(userRepository, storage);
    const sessionsService = new SessionsService(sessionRepository);
    const auditService = new AuthAuditService(auditRepository);
    exportFindAccount = jest.fn().mockResolvedValue({ passwordHash: 'stored-hash' });
    const exportService = new ExportService(
      userRepository,
      preferencesService,
      { listAnalyses: jest.fn().mockResolvedValue([]) },
      () => new Date('2026-01-04T00:00:00.000Z'),
      {
        findAccount: exportFindAccount,
        passwords: {
          hash: jest.fn().mockResolvedValue('new-hash'),
          compare: jest.fn(async (password, hash) => password === 'export-password' && hash === 'stored-hash'),
        },
        audit: auditService,
      },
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
    app.get('/authenticate-test-session', (req, res) => {
      req.session.userId = userId;
      req.session.authenticatedAt = Date.now();
      res.status(204).end();
    });
    app.get('/authenticate-rate-limit-session', (req, res) => {
      req.session.userId = rateLimitTestUserId;
      req.session.authenticatedAt = Date.now();
      res.status(204).end();
    });
    app.use(createCsrfProtection(FRONTEND_ORIGIN));
    app.use('/users', createUsersRouter(new UsersService(userRepository), undefined, {
      preferences: preferencesService,
      avatar: avatarService,
      sessions: sessionsService,
      audit: auditService,
      exports: exportService,
    }));
    app.use('/preferences', createPreferencesRouter(preferencesService));
    app.use('/avatars', createAvatarRouter(avatarService));
    app.use(errorMiddleware);
  });

  async function authedClient() {
    const client = request.agent(app);
    await client.get('/authenticate-test-session');
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    return { client, headers: { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf } };
  }

  it('checks username availability and updates profile fields', async () => {
    const { client, headers } = await authedClient();
    const available = await client.get('/users/username-available?username=free_name');
    expect(available.status).toBe(200);
    expect(available.body).toEqual({ data: { username: 'free_name', available: true } });

    const invalid = await client.get('/users/username-available?username=x');
    expect(invalid.status).toBe(422);

    const updated = await client
      .patch('/users/me')
      .set(headers)
      .send({
        displayName: ' New Name ',
        bio: ' Hello ',
        links: { github: 'https://github.com/coder' },
      });
    expect(updated.status).toBe(200);
    expect(updated.body.data.user.displayName).toBe('New Name');
    expect(updated.body.data.user.role).toBe('user');
    expect(userRepository.updateProfile).toHaveBeenCalledWith(userId, expect.objectContaining({
      displayName: 'New Name',
      bio: 'Hello',
      links: { github: 'https://github.com/coder' },
    }));
  });

  it('gets, updates, and resets preferences', async () => {
    const { client, headers } = await authedClient();
    const initial = await client.get('/users/me/preferences');
    expect(initial.status).toBe(200);
    expect(initial.body.data.preferences.theme).toBe('system');

    const updated = await client
      .patch('/users/me/preferences')
      .set(headers)
      .send({ theme: 'dark', timezone: 'Africa/Cairo', notifications: { analysisEmails: false } });
    expect(updated.status).toBe(200);
    expect(updated.body.data.preferences).toMatchObject({
      theme: 'dark',
      timezone: 'Africa/Cairo',
      notifications: { analysisEmails: false, securityAlerts: true },
    });

    const reset = await client.delete('/users/me/preferences').set(headers);
    expect(reset.status).toBe(200);
    expect(reset.body.data.preferences.theme).toBe('system');
    expect(preferencesRepository.reset).toHaveBeenCalledWith(userId);
  });

  it('uploads, serves, and removes an avatar', async () => {
    const { client, headers } = await authedClient();
    const uploaded = await client
      .post('/users/me/avatar')
      .set(headers)
      .attach('avatar', png, { filename: 'avatar.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.data.user.avatarUrl).toMatch(new RegExp(`/api/v1/avatars/${userId}`));

    const avatarKey = (user.avatarUrl ?? '').split('?v=')[1] ?? '';
    const served = await client.get(`/avatars/${userId}?v=${avatarKey}`);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toContain('image/png');
    expect(served.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(served.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.from(served.body).subarray(0, 8).equals(png.subarray(0, 8))).toBe(true);
    expect((await client.get(`/avatars/${userId}`)).status).toBe(422);
    expect((await client.get(`/avatars/${userId}?v=wrong-key.png`)).status).toBe(404);

    const removed = await client.delete('/users/me/avatar').set(headers);
    expect(removed.status).toBe(200);
    expect(removed.body.data.user.avatarUrl).toBeNull();
    expect((await client.get(`/avatars/${userId}?v=${avatarKey}`)).status).toBe(404);
  });

  it('lists sessions and revokes other sessions', async () => {
    const { client, headers } = await authedClient();
    const listed = await client.get('/users/me/sessions');
    expect(listed.status).toBe(200);
    expect(listed.body.data.sessions[0].current).toBe(true);

    const revoked = await client.delete('/users/me/sessions').set(headers);
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.revoked).toBe(2);

    const one = await client.delete('/users/me/sessions/other-session').set(headers);
    expect(one.status).toBe(204);
    expect(sessionRepository.revokeOne).toHaveBeenCalledWith(userId, 'other-session');
  });

  it('lists activity and downloads JSON/CSV exports', async () => {
    const { client, headers } = await authedClient();
    const activity = await client.get('/users/me/activity?limit=10');
    expect(activity.status).toBe(200);
    expect(activity.body.data.events[0].event).toBe('login');
    expect(auditRepository.list).toHaveBeenCalledWith(userId, 10, undefined);

    const json = await client
      .post('/users/me/export')
      .set(headers)
      .send({ password: 'export-password' });
    expect(json.status).toBe(200);
    expect(json.headers['content-disposition']).toContain('upsolve-export-2026-01-04.json');
    expect(json.headers['cache-control']).toContain('no-store');
    expect(JSON.parse(json.text).profile.username).toBe('coder_17');
    expect(JSON.parse(json.text).profile.role).toBe('user');
    expect(auditRepository.record).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      event: 'data_exported',
    }));
  });

  it('rejects passwords in GET export queries and allows recent-Google reauth without a password', async () => {
    const { client } = await authedClient();
    const passwordQuery = await client.get('/users/me/export?password=export-password');
    expect(passwordQuery.status).toBe(422);
    expect(passwordQuery.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const currentPasswordQuery = await client.get('/users/me/export?currentPassword=export-password');
    expect(currentPasswordQuery.status).toBe(422);

    exportFindAccount.mockResolvedValueOnce({ passwordHash: null });
    const googleOnly = await client.get('/users/me/export?format=json');
    expect(googleOnly.status).toBe(200);
    expect(JSON.parse(googleOnly.text).profile.username).toBe('coder_17');
  });

  it('downloads account exports via POST with the password in the JSON body', async () => {
    const { client, headers } = await authedClient();
    const json = await client
      .post('/users/me/export')
      .set(headers)
      .send({ password: 'export-password' });
    expect(json.status).toBe(200);
    expect(json.headers['content-disposition']).toContain('upsolve-export-2026-01-04.json');
    expect(json.headers['cache-control']).toContain('no-store');
    expect(JSON.parse(json.text).profile.username).toBe('coder_17');

    const csv = await client
      .post('/users/me/export?format=csv')
      .set(headers)
      .send({ currentPassword: 'export-password' });
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('upsolve-export-2026-01-04.csv');
    expect(csv.text).toContain('record_type,username,email');

  });

  it('requires step-up re-authentication before exporting account data', async () => {
    const { client, headers } = await authedClient();
    auditRepository.record.mockClear();

    const missing = await client.get('/users/me/export');
    expect(missing.status).toBe(403);
    expect(missing.body).toMatchObject({ error: { code: 'REAUTH_REQUIRED' } });

    const missingPost = await client.post('/users/me/export').set(headers).send({});
    expect(missingPost.status).toBe(403);
    expect(missingPost.body).toMatchObject({ error: { code: 'REAUTH_REQUIRED' } });

    const wrongPost = await client.post('/users/me/export').set(headers).send({ password: 'wrong-password' });
    expect(wrongPost.status).toBe(403);
    expect(wrongPost.body).toMatchObject({ error: { code: 'INVALID_CURRENT_PASSWORD' } });
    expect(auditRepository.record).not.toHaveBeenCalledWith(expect.objectContaining({
      event: 'data_exported',
    }));
  });

  it('rate limits account exports separately and stricter than profile reads', async () => {
    const client = request.agent(app);
    await client.get('/authenticate-rate-limit-session');
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await client
        .post('/users/me/export?format=csv')
        .set(headers)
        .send({ password: 'export-password' });
      expect(response.status).toBe(200);
    }
    const limited = await client
      .post('/users/me/export?format=csv')
      .set(headers)
      .send({ password: 'export-password' });
    expect(limited.status).toBe(429);
    expect(limited.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  });

  it('validates unsubscribe tokens read-only on GET and mutates only on POST', async () => {
    const token = createUnsubscribeToken(HMAC_SECRET, userId);
    const preview = await request(app).get(`/preferences/unsubscribe?token=${encodeURIComponent(token)}`);
    expect(preview.status).toBe(200);
    expect(preview.body).toEqual({ data: { valid: true } });
    expect(preferencesRepository.patch).not.toHaveBeenCalled();

    const client = request.agent(app);
    const csrf = (await client.get('/csrf').set('Origin', FRONTEND_ORIGIN)).body.data.csrfToken as string;
    const headers = { Origin: FRONTEND_ORIGIN, 'X-CSRF-Token': csrf };
    const first = await client.post('/preferences/unsubscribe').set(headers).send({ token });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ data: { weeklySummary: false } });
    expect(preferencesRepository.patch).toHaveBeenLastCalledWith(userId, {
      notifications: { weeklySummary: false },
    });

    const second = await client.post('/preferences/unsubscribe').set(headers).send({ token });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ data: { weeklySummary: false } });

    const invalidPreview = await request(app).get('/preferences/unsubscribe?token=not-a-token');
    expect(invalidPreview.status).toBe(422);
    expect(invalidPreview.body).toMatchObject({ error: { code: 'INVALID_UNSUBSCRIBE_TOKEN' } });

    const invalidPost = await client.post('/preferences/unsubscribe').set(headers).send({ token: 'not-a-token' });
    expect(invalidPost.status).toBe(422);
    expect(invalidPost.body).toMatchObject({ error: { code: 'INVALID_UNSUBSCRIBE_TOKEN' } });

    const missingPreview = await request(app).get('/preferences/unsubscribe');
    expect(missingPreview.status).toBe(422);

    const missingPost = await client.post('/preferences/unsubscribe').set(headers).send({});
    expect(missingPost.status).toBe(422);

    const extraBody = await client.post('/preferences/unsubscribe').set(headers).send({ token, extra: true });
    expect(extraBody.status).toBe(422);
  });

  it('supports one-click unsubscribe without a session, Origin, or CSRF token', async () => {
    const token = createUnsubscribeToken(HMAC_SECRET, userId);

    const viaQuery = await request(app)
      .post(`/preferences/unsubscribe/one-click?token=${encodeURIComponent(token)}`);
    expect(viaQuery.status).toBe(200);
    expect(viaQuery.body).toEqual({ data: { weeklySummary: false } });
    expect(preferencesRepository.patch).toHaveBeenLastCalledWith(userId, {
      notifications: { weeklySummary: false },
    });

    const viaBody = await request(app)
      .post('/preferences/unsubscribe/one-click')
      .send({ token });
    expect(viaBody.status).toBe(200);
    expect(viaBody.body).toEqual({ data: { weeklySummary: false } });

    const invalid = await request(app).post('/preferences/unsubscribe/one-click?token=not-a-token');
    expect(invalid.status).toBe(422);
    expect(invalid.body).toMatchObject({ error: { code: 'INVALID_UNSUBSCRIBE_TOKEN' } });

    const missing = await request(app).post('/preferences/unsubscribe/one-click');
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });

    const normalPostWithoutCsrf = await request(app)
      .post('/preferences/unsubscribe')
      .send({ token });
    expect(normalPostWithoutCsrf.status).toBe(403);
    expect(normalPostWithoutCsrf.body).toMatchObject({ error: { code: 'CSRF_INVALID' } });
  });
});
