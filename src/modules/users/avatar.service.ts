import { HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { UserAccount } from '../auth/auth.types';
import { avatarContentType, detectAvatar, MAX_AVATAR_BYTES, normalizeAvatar, type AvatarStorage } from './avatar.storage';
import type { AvatarKeyUpdate, AvatarRepository } from './users.types';

export interface AvatarFile {
  buffer: Buffer;
  contentType: string;
}

export class AvatarService {
  constructor(
    private readonly repository: AvatarRepository,
    private readonly storage: AvatarStorage,
  ) {}

  async upload(userId: string, buffer: Buffer): Promise<UserAccount> {
    if (buffer.length === 0) throw new HttpError(422, 'AVATAR_INVALID_TYPE', 'Avatar must be a JPEG, PNG, or WebP image.');
    if (buffer.length > MAX_AVATAR_BYTES) throw new HttpError(413, 'AVATAR_TOO_LARGE', 'Avatar must be 2 MB or smaller.');
    const detected = detectAvatar(buffer);
    if (!detected) throw new HttpError(422, 'AVATAR_INVALID_TYPE', 'Avatar must be a JPEG, PNG, or WebP image.');
    let processed: Buffer;
    try {
      processed = await normalizeAvatar(buffer, detected);
    } catch {
      throw new HttpError(422, 'AVATAR_INVALID_TYPE', 'Avatar must be a valid JPEG, PNG, or WebP image.');
    }
    if (processed.length > MAX_AVATAR_BYTES) {
      throw new HttpError(413, 'AVATAR_TOO_LARGE', 'Avatar must be 2 MB or smaller.');
    }
    const key = await this.storage.save(processed, detected.extension);
    let updated: AvatarKeyUpdate;
    try {
      updated = await this.repository.updateAvatarKey(userId, key);
    } catch (error) {
      await this.storage.remove(key).catch(() => undefined);
      throw error;
    }
    if (!updated.user) {
      await this.storage.remove(key).catch(() => undefined);
      throw new NotFoundError();
    }
    if (updated.previousKey && updated.previousKey !== key) {
      await this.storage.remove(updated.previousKey).catch((error: unknown) => {
        logger.error('avatar.previous_remove_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }
    return updated.user;
  }

  async remove(userId: string): Promise<UserAccount> {
    const updated = await this.repository.updateAvatarKey(userId, null);
    if (!updated.user) throw new NotFoundError();
    if (updated.previousKey) {
      await this.storage.remove(updated.previousKey).catch((error: unknown) => {
        logger.error('avatar.remove_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }
    return updated.user;
  }

  async get(userId: string, version?: string): Promise<AvatarFile> {
    const key = await this.repository.findAvatarKey(userId);
    if (!key) throw new NotFoundError();
    if (version !== undefined && version !== key) throw new NotFoundError();
    let buffer = await this.storage.read(key);
    if (!buffer) throw new NotFoundError();
    if (this.storage.isProcessed && !await this.storage.isProcessed(key)) {
      const detected = detectAvatar(buffer);
      if (!detected) throw new NotFoundError();
      let processed: Buffer;
      try {
        processed = await normalizeAvatar(buffer, detected);
      } catch {
        throw new NotFoundError();
      }
      let newKey = key;
      if (this.storage.markProcessed) {
        newKey = await this.storage.markProcessed(key, processed, detected.extension);
      } else {
        newKey = await this.storage.save(processed, detected.extension);
        await this.storage.remove(key);
      }
      if (newKey !== key) await this.repository.updateAvatarKey(userId, newKey);
      buffer = processed;
      return { buffer, contentType: detected.contentType };
    }
    return { buffer, contentType: avatarContentType(key) };
  }
}
