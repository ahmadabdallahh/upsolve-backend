import sharp from 'sharp';
import { HttpError, NotFoundError } from '../../utils/application-error';
import { AuthAuditService } from '../../modules/audit/audit.service';
import type { AuthAuditRepository } from '../../modules/audit/audit.types';
import { AvatarService } from '../../modules/users/avatar.service';
import { detectAvatar, MAX_AVATAR_BYTES, MAX_AVATAR_DIMENSION, type AvatarStorage } from '../../modules/users/avatar.storage';
import { ExportService } from '../../modules/users/export.service';
import { PreferencesService } from '../../modules/users/preferences.service';
import { updatePreferencesSchema } from '../../modules/users/preferences.validation';
import { defaultPreferences, type PreferencesRepository } from '../../modules/users/preferences.types';
import {
  createUnsubscribeToken,
  UNSUBSCRIBE_TOKEN_LIFETIME_MS,
  verifyUnsubscribeToken,
} from '../../modules/users/unsubscribe.token';
import { SessionsService } from '../../modules/users/sessions.service';
import type { SessionRepository } from '../../modules/users/sessions.types';
import { normalizeUserLinks } from '../../modules/users/profile.types';
import type { AvatarRepository, UserRepository } from '../../modules/users/users.types';
import type { UserAccount } from '../../modules/auth/auth.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const user: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
  displayName: 'Coder',
  bio: 'Competitive programmer',
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
  deactivatedAt: null,
};

let png: Buffer;

beforeAll(async () => {
  png = await sharp({
    create: { width: 4, height: 4, channels: 4, background: { r: 200, g: 20, b: 20, alpha: 1 } },
  }).png().toBuffer();
});

describe('preferences', () => {
  function setup(stored: ReturnType<typeof defaultPreferences> | null = null) {
    const repository: jest.Mocked<PreferencesRepository> = {
      get: jest.fn().mockResolvedValue(stored),
      patch: jest.fn().mockImplementation(async (_id, input) => ({
        ...defaultPreferences(),
        ...input,
        notifications: {
          ...defaultPreferences().notifications,
          ...(input.notifications ?? {}),
        },
      })),
      reset: jest.fn().mockResolvedValue(undefined),
    };
    const users = { findById: jest.fn().mockResolvedValue(user) } as unknown as Pick<UserRepository, 'findById'>;
    return { service: new PreferencesService(repository, users), repository };
  }

  it('returns defaults, merges partial patches, and resets stored preferences', async () => {
    const { service, repository } = setup();
    const input = {
      theme: 'dark' as const,
      notifications: { analysisEmails: false },
    };
    await expect(service.get(userId)).resolves.toEqual(defaultPreferences());

    const updated = await service.update(userId, input);
    expect(updated.theme).toBe('dark');
    expect(updated.notifications.analysisEmails).toBe(false);
    expect(updated.notifications.securityAlerts).toBe(true);
    expect(repository.patch).toHaveBeenCalledWith(userId, input);

    await expect(service.reset(userId)).resolves.toEqual(defaultPreferences());
    expect(repository.reset).toHaveBeenCalledWith(userId);
  });

  it('validates signed unsubscribe tokens with expiry and secret binding', () => {
    const secret = 'test-hmac-secret-with-32-characters-minimum';
    const now = new Date('2026-01-05T00:00:00.000Z');
    const token = createUnsubscribeToken(secret, userId, now);
    expect(verifyUnsubscribeToken(secret, token, now)).toBe(userId);
    expect(verifyUnsubscribeToken('other-secret-with-32-characters-minimum', token, now)).toBeNull();
    expect(verifyUnsubscribeToken(secret, `${token}x`, now)).toBeNull();
    expect(verifyUnsubscribeToken(secret, 'not-a-token', now)).toBeNull();
    expect(verifyUnsubscribeToken(secret, token, new Date(now.getTime() + UNSUBSCRIBE_TOKEN_LIFETIME_MS + 1)))
      .toBeNull();
  });

  it('validates unsubscribe tokens without mutating preferences in the read-only check', () => {
    const secret = 'test-hmac-secret-with-32-characters-minimum';
    const now = new Date('2026-01-05T00:00:00.000Z');
    const token = createUnsubscribeToken(secret, userId, now);
    const repository: jest.Mocked<PreferencesRepository> = {
      get: jest.fn(),
      patch: jest.fn(),
      reset: jest.fn(),
    };
    const service = new PreferencesService(repository, undefined, {
      hmacSecret: secret,
      now: () => now,
    });
    expect(service.validateUnsubscribe(token)).toEqual({ valid: true });
    expect(repository.patch).not.toHaveBeenCalled();
    expect(() => service.validateUnsubscribe('not-a-token'))
      .toThrowError(expect.objectContaining({ status: 422, code: 'INVALID_UNSUBSCRIBE_TOKEN' }));
  });

  it('rejects invalid timezone values and accepts IANA timezones', () => {
    expect(updatePreferencesSchema.safeParse({ timezone: 'Africa/Cairo' }).success).toBe(true);
    expect(updatePreferencesSchema.safeParse({ timezone: 'Mars/Olympus' }).success).toBe(false);
    expect(updatePreferencesSchema.safeParse({ unknown: true }).success).toBe(false);
  });

  it('throws not found when a user is missing and has no saved preferences', async () => {
    const { service } = setup();
    const users = { findById: jest.fn().mockResolvedValue(null) } as unknown as Pick<UserRepository, 'findById'>;
    const repository: jest.Mocked<PreferencesRepository> = {
      get: jest.fn().mockResolvedValue(null),
      patch: jest.fn(),
      reset: jest.fn(),
    };
    await expect(new PreferencesService(repository, users).get(userId)).rejects.toBeInstanceOf(NotFoundError);
    void service;
  });
});

describe('avatar service', () => {
  function setup() {
    const files = new Map<string, Buffer>();
    const storage: AvatarStorage = {
      save: jest.fn(async (buffer, extension) => {
        const key = `avatar-${files.size + 1}.${extension}`;
        files.set(key, buffer);
        return key;
      }),
      read: jest.fn(async (key) => files.get(key) ?? null),
      remove: jest.fn(async (key) => { files.delete(key); }),
    };
    const repository: jest.Mocked<AvatarRepository> = {
      updateAvatarKey: jest.fn().mockImplementation(async (_id, key) => ({
        user: { ...user, avatarUrl: key ? `/api/v1/avatars/${userId}?v=${key}` : null },
        previousKey: null,
      })),
      findAvatarKey: jest.fn().mockResolvedValue(null),
    };
    return { service: new AvatarService(repository, storage), repository, storage, files };
  }

  it('detects supported image formats and rejects unknown bytes', () => {
    expect(detectAvatar(png)?.contentType).toBe('image/png');
    expect(detectAvatar(Buffer.from([0xff, 0xd8, 0xff, 0, 0]))?.contentType).toBe('image/jpeg');
    expect(detectAvatar(Buffer.from('RIFFxxxxWEBP', 'ascii'))?.contentType).toBe('image/webp');
    expect(detectAvatar(Buffer.from('GIF89a'))).toBeNull();
  });

  it('saves a valid avatar, removes the previous file, and serves it', async () => {
    const { service, repository, storage } = setup();
    repository.updateAvatarKey.mockResolvedValueOnce({
      user: { ...user, avatarUrl: `/api/v1/avatars/${userId}?v=avatar-1.png` },
      previousKey: 'old.jpg',
    });

    const updated = await service.upload(userId, png);
    expect(updated.avatarUrl).toContain('/api/v1/avatars/');
    expect(storage.remove).toHaveBeenCalledWith('old.jpg');
    expect(repository.updateAvatarKey).toHaveBeenCalledWith(userId, 'avatar-1.png');

    repository.findAvatarKey.mockResolvedValue('avatar-1.png');
    const file = await service.get(userId);
    expect(file.contentType).toBe('image/png');
    expect(file.buffer.subarray(0, 8).equals(png.subarray(0, 8))).toBe(true);
  });

  it('re-encodes avatars to strip metadata and cap dimensions while rejecting corrupt input', async () => {
    const { service, repository } = setup();
    const wide = await sharp({
      create: { width: 1200, height: 600, channels: 3, background: { r: 10, g: 120, b: 200 } },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    repository.updateAvatarKey.mockResolvedValueOnce({
      user: { ...user, avatarUrl: `/api/v1/avatars/${userId}?v=avatar-1.jpg` },
      previousKey: null,
    });

    await service.upload(userId, wide);
    const stored = (service as unknown as { storage: AvatarStorage }).storage;
    const savedKey = (repository.updateAvatarKey as jest.Mock).mock.calls[0]?.[1] as string;
    const savedBuffer = (await stored.read(savedKey))!;
    const metadata = await sharp(savedBuffer).metadata();
    expect(metadata.format).toBe('jpeg');
    expect(metadata.width).toBeLessThanOrEqual(MAX_AVATAR_DIMENSION);
    expect(metadata.height).toBeLessThanOrEqual(MAX_AVATAR_DIMENSION);
    expect(metadata.exif).toBeUndefined();

    const corrupt = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    await expect(service.upload(userId, corrupt)).rejects.toMatchObject({
      status: 422,
      code: 'AVATAR_INVALID_TYPE',
    });
  });

  it('lazily re-encodes legacy avatars on serve so EXIF metadata is stripped', async () => {
    const legacy = await sharp({
      create: { width: 1200, height: 600, channels: 3, background: { r: 10, g: 120, b: 200 } },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const files = new Map<string, Buffer>([['legacy.jpg', legacy]]);
    let processed = false;
    const storage: AvatarStorage = {
      save: jest.fn(),
      read: jest.fn(async (key) => files.get(key) ?? null),
      remove: jest.fn(async (key) => { files.delete(key); }),
      isProcessed: jest.fn(async () => processed),
      markProcessed: jest.fn(async (key, buffer) => {
        files.set(key, buffer);
        processed = true;
        return key;
      }),
    };
    const repository: jest.Mocked<AvatarRepository> = {
      updateAvatarKey: jest.fn(),
      findAvatarKey: jest.fn().mockResolvedValue('legacy.jpg'),
    };
    const service = new AvatarService(repository, storage);

    const file = await service.get(userId);

    expect(storage.markProcessed).toHaveBeenCalledWith('legacy.jpg', expect.any(Buffer), 'jpg');
    expect(repository.updateAvatarKey).not.toHaveBeenCalled();
    const metadata = await sharp(file.buffer).metadata();
    expect(metadata.width).toBeLessThanOrEqual(MAX_AVATAR_DIMENSION);
    expect(metadata.exif).toBeUndefined();

    await service.get(userId, 'legacy.jpg');
    expect(storage.markProcessed).toHaveBeenCalledTimes(1);
  });

  it('rejects empty, oversized, and unsupported uploads', async () => {
    const { service } = setup();
    await expect(service.upload(userId, Buffer.alloc(0))).rejects.toMatchObject({ code: 'AVATAR_INVALID_TYPE' });
    await expect(service.upload(userId, Buffer.from('GIF89a'))).rejects.toMatchObject({ code: 'AVATAR_INVALID_TYPE' });
    const oversized = Buffer.alloc(MAX_AVATAR_BYTES + 1);
    oversized.set(png);
    await expect(service.upload(userId, oversized)).rejects.toMatchObject({ status: 413, code: 'AVATAR_TOO_LARGE' });
  });

  it('removes the avatar and returns 404 when missing', async () => {
    const { service, repository, storage } = setup();
    repository.updateAvatarKey.mockResolvedValueOnce({
      user: { ...user, avatarUrl: null },
      previousKey: 'avatar-1.png',
    });
    await service.remove(userId);
    expect(storage.remove).toHaveBeenCalledWith('avatar-1.png');
    repository.findAvatarKey.mockResolvedValue(null);
    await expect(service.get(userId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('keeps the new avatar when deleting the old file fails', async () => {
    const { service, repository, storage, files } = setup();
    repository.updateAvatarKey.mockResolvedValueOnce({
      user: { ...user, avatarUrl: `/api/v1/avatars/${userId}?v=avatar-1.png` },
      previousKey: 'old.jpg',
    });
    (storage.remove as jest.Mock).mockRejectedValueOnce(new Error('unlink failed'));

    await expect(service.upload(userId, png)).resolves.toMatchObject({ avatarUrl: expect.stringContaining('avatar-1.png') });
    expect(storage.remove).toHaveBeenCalledTimes(1);
    expect(storage.remove).toHaveBeenCalledWith('old.jpg');
    expect(files.has('avatar-1.png')).toBe(true);
  });
});

describe('sessions service', () => {
  it('delegates touch/list/revoke and rejects unknown session ids', async () => {
    const repository: jest.Mocked<SessionRepository> = {
      touch: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([]),
      revokeOthers: jest.fn().mockResolvedValue(2),
      revokeOne: jest.fn().mockResolvedValue(false),
    };
    const service = new SessionsService(repository);
    await service.touch('sid-1', userId, { ip: '127.0.0.1', userAgent: 'jest' });
    expect(repository.touch).toHaveBeenCalledWith('sid-1', userId, { ip: '127.0.0.1', userAgent: 'jest' });
    await expect(service.revokeOne(userId, 'sid-missing')).rejects.toBeInstanceOf(NotFoundError);
    expect(await service.revokeOthers(userId, 'sid-1')).toBe(2);
  });
});

describe('audit service', () => {
  it('paginates events with an opaque cursor and rejects malformed cursors', async () => {
    const repository: jest.Mocked<AuthAuditRepository> = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue({
        events: [{
          id: userId,
          event: 'login',
          ip: '127.0.0.1',
          userAgent: 'jest',
          createdAt: '2026-01-03T10:15:00.000Z',
        }],
        hasMore: true,
      }),
    };
    const service = new AuthAuditService(repository);
    const first = await service.list(userId, 20);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(repository.list).toHaveBeenCalledWith(userId, 20, undefined);

    await service.list(userId, 20, first.nextCursor ?? undefined);
    expect(repository.list).toHaveBeenLastCalledWith(userId, 20, {
      createdAt: '2026-01-03T10:15:00.000Z',
      id: userId,
    });
    await expect(service.list(userId, 20, 'bad-cursor')).rejects.toBeInstanceOf(HttpError);
  });
});

describe('export service', () => {
  it('exports JSON and CSV without private credentials', async () => {
    const users = { findById: jest.fn().mockResolvedValue(user) } as unknown as Pick<UserRepository, 'findById'>;
    const preferences = {
      get: jest.fn().mockResolvedValue(defaultPreferences()),
    } as unknown as PreferencesService;
    const analyses = {
      listAnalyses: jest.fn().mockResolvedValue([{
        id: '8a1beb2f-4e45-48bc-8e51-698cf3401f92',
        userId,
        codeforcesUsername: 'AmShZ',
        selection: null,
        status: 'completed',
        fullContent: { schemaVersion: '1.0.0' },
        errorCode: null,
        startedAt: '2026-01-03T10:15:00.000Z',
        completedAt: '2026-01-03T10:16:00.000Z',
        createdAt: '2026-01-03T10:15:00.000Z',
      }]),
    } as unknown as ConstructorParameters<typeof ExportService>[2];
    const service = new ExportService(users, preferences, analyses, () => new Date('2026-01-04T00:00:00.000Z'));

    const json = await service.json(userId);
    expect(json.filename).toBe('upsolve-export-2026-01-04.json');
    expect(json.data.profile.username).toBe('coder_17');
    expect(json.data.profile.role).toBe('user');
    expect(json.data.analyses[0]?.fullContent).toEqual({ schemaVersion: '1.0.0' });
    expect(JSON.stringify(json.data)).not.toContain('passwordHash');

    const csv = await service.csv(userId);
    expect(csv.filename).toBe('upsolve-export-2026-01-04.csv');
    expect(csv.data).toContain('profile,coder_17,coder@example.com,user,Coder,Competitive programmer');
    expect(csv.data).toContain('analysis,coder_17,coder@example.com,user,,,');
    expect(csv.data).toContain('AmShZ,completed');
  });

  it('prefixes spreadsheet formula cells in CSV exports', async () => {
    const users = {
      findById: jest.fn().mockResolvedValue({
        ...user,
        displayName: '=CMD()',
        bio: '@SUM(1,2)',
      }),
    } as unknown as Pick<UserRepository, 'findById'>;
    const preferences = {
      get: jest.fn().mockResolvedValue(defaultPreferences()),
    } as unknown as PreferencesService;
    const analyses = { listAnalyses: jest.fn().mockResolvedValue([]) } as unknown as ConstructorParameters<typeof ExportService>[2];
    const service = new ExportService(users, preferences, analyses, () => new Date('2026-01-04T00:00:00.000Z'));
    const csv = await service.csv(userId);
    expect(csv.data).toContain("'=CMD()");
    expect(csv.data).toContain("\"'@SUM(1,2)\"");
  });

  it('normalizes partial link objects', () => {
    expect(normalizeUserLinks({ github: ' https://github.com/coder ', unknown: 'x' })).toEqual({
      website: null,
      github: 'https://github.com/coder',
      linkedin: null,
      twitter: null,
      codeforces: null,
    });
  });
});
