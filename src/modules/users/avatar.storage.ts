import { randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Pool } from 'pg';
import sharp from 'sharp';

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_AVATAR_DIMENSION = 512;
export const MAX_AVATAR_PIXELS = 16_777_216;

export class AvatarDecodeError extends Error {
  constructor() {
    super('Avatar could not be decoded.');
    this.name = 'AvatarDecodeError';
  }
}

export type AvatarExtension = 'jpg' | 'png' | 'webp';

export interface DetectedAvatar {
  extension: AvatarExtension;
  contentType: string;
}

export function detectAvatar(buffer: Buffer): DetectedAvatar | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  if (
    buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (
    buffer.length >= 12
    && buffer.subarray(0, 4).toString('ascii') === 'RIFF'
    && buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  return null;
}


export async function normalizeAvatar(buffer: Buffer, detected: DetectedAvatar): Promise<Buffer> {
  try {
    const pipeline = sharp(buffer, {
      limitInputPixels: MAX_AVATAR_PIXELS,
      failOn: 'error',
    })
      .rotate()
      .resize({
        width: MAX_AVATAR_DIMENSION,
        height: MAX_AVATAR_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
      });
    if (detected.extension === 'jpg') {
      return await pipeline.jpeg({ quality: 85 }).toBuffer();
    }
    if (detected.extension === 'png') {
      return await pipeline.png({ compressionLevel: 9 }).toBuffer();
    }
    return await pipeline.webp({ quality: 85 }).toBuffer();
  } catch {
    throw new AvatarDecodeError();
  }
}

export function avatarContentType(key: string): string {
  const extension = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  return 'image/jpeg';
}

export const PROCESSED_AVATAR_PREFIX = 'v2-';

export interface AvatarStorage {
  save(buffer: Buffer, extension: AvatarExtension): Promise<string>;
  read(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
  isProcessed?(key: string): Promise<boolean>;
  markProcessed?(key: string, buffer: Buffer, extension: AvatarExtension): Promise<string>;
}

export class LocalAvatarStorage implements AvatarStorage {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  async save(buffer: Buffer, extension: AvatarExtension): Promise<string> {
    await mkdir(this.directory, { recursive: true });
    const key = `${PROCESSED_AVATAR_PREFIX}${randomUUID()}.${extension}`;
    await writeFile(join(this.directory, key), buffer, { flag: 'wx' });
    return key;
  }

  async read(key: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.directory, basename(key)));
    } catch (error) {
      if (isEnoent(error)) return null;
      throw error;
    }
  }

  async remove(key: string): Promise<void> {
    try {
      await unlink(join(this.directory, basename(key)));
    } catch (error) {
      if (!isEnoent(error)) throw error;
    }
  }

  isProcessed(key: string): Promise<boolean> {
    return Promise.resolve(basename(key).startsWith(PROCESSED_AVATAR_PREFIX));
  }

  async markProcessed(key: string, buffer: Buffer, extension: AvatarExtension): Promise<string> {
    const newKey = await this.save(buffer, extension);
    await this.remove(key);
    return newKey;
  }
}

export class PostgresAvatarStorage implements AvatarStorage {
  constructor(private readonly pool: Pool) {}

  async save(buffer: Buffer, extension: AvatarExtension): Promise<string> {
    const key = `${PROCESSED_AVATAR_PREFIX}${randomUUID()}.${extension}`;
    await this.pool.query(
      `INSERT INTO avatar_files (key, bytes, content_type, processed)
       VALUES ($1, $2, $3, true)`,
      [key, buffer, avatarContentType(key)],
    );
    return key;
  }

  async read(key: string): Promise<Buffer | null> {
    const result = await this.pool.query<{ bytes: Buffer }>(
      'SELECT bytes FROM avatar_files WHERE key = $1',
      [basename(key)],
    );
    return result.rows[0]?.bytes ?? null;
  }

  async remove(key: string): Promise<void> {
    await this.pool.query('DELETE FROM avatar_files WHERE key = $1', [basename(key)]);
  }

  async isProcessed(key: string): Promise<boolean> {
    const result = await this.pool.query<{ processed: boolean }>(
      'SELECT processed FROM avatar_files WHERE key = $1',
      [basename(key)],
    );
    return result.rows[0]?.processed === true;
  }

  async markProcessed(key: string, buffer: Buffer, extension: AvatarExtension): Promise<string> {
    const name = basename(key);
    await this.pool.query(
      `UPDATE avatar_files
       SET bytes = $2, content_type = $3, processed = true
       WHERE key = $1`,
      [name, buffer, avatarContentType(`avatar.${extension}`)],
    );
    return name;
  }
}

function isEnoent(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
