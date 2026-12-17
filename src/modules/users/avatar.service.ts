import { HttpError, NotFoundError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import { avatarContentType, detectAvatar, MAX_AVATAR_BYTES, type AvatarStorage } from './avatar.storage';
import type { AvatarRepository } from './users.types';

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
    const key = await this.storage.save(buffer, detected.extension);
    try {
      const updated = await this.repository.updateAvatarKey(userId, key);
      if (!updated.user) throw new NotFoundError();
      if (updated.previousKey) await this.storage.remove(updated.previousKey);
      return updated.user;
    } catch (error) {
      await this.storage.remove(key).catch(() => undefined);
      throw error;
    }
  }

  async remove(userId: string): Promise<UserAccount> {
    const updated = await this.repository.updateAvatarKey(userId, null);
    if (!updated.user) throw new NotFoundError();
    if (updated.previousKey) await this.storage.remove(updated.previousKey);
    return updated.user;
  }

  async get(userId: string): Promise<AvatarFile> {
    const key = await this.repository.findAvatarKey(userId);
    if (!key) throw new NotFoundError();
    const buffer = await this.storage.read(key);
    if (!buffer) throw new NotFoundError();
    return { buffer, contentType: avatarContentType(key) };
  }
}
