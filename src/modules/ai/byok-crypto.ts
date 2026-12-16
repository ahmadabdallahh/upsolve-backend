import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { env } from '../../config/env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
export const CURRENT_KEY_VERSION = 1;

function encryptionKey(): Buffer {
  const key = Buffer.from(env.BYOK_ENCRYPTION_KEY, 'base64');
  if (key.length !== 32) throw new Error('BYOK_ENCRYPTION_KEY must decode to 32 bytes.');
  return key;
}

export function encryptApiKey(plaintext: string): { encryptedKey: string; keyVersion: number } {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encryptedKey: [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.'),
    keyVersion: CURRENT_KEY_VERSION,
  };
}

export function decryptApiKey(encryptedKey: string): string {
  const [ivPart, tagPart, ciphertextPart] = encryptedKey.split('.');
  if (!ivPart || !tagPart || !ciphertextPart) throw new Error('Encrypted API key is malformed.');
  const decipher = createDecipheriv(ALGORITHM, encryptionKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

export function maskKeyLast4(apiKey: string): string {
  return apiKey.slice(-4);
}
