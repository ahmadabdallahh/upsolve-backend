import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { env } from '../../config/env';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
// Why: separate derived key from other TOKEN_HMAC_SECRET uses (verification HMAC/unsubscribe links).
const KEY_DOMAIN = 'analysis-share-token-encryption:v1:';

function deriveKey(secret: string): Buffer {
  return createHash('sha256').update(KEY_DOMAIN).update(secret, 'utf8').digest();
}

function aad(): Buffer {
  return Buffer.from(KEY_DOMAIN, 'utf8');
}

export function encryptShareToken(token: string, secret: string = env.TOKEN_HMAC_SECRET): string {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, deriveKey(secret), iv);
  cipher.setAAD(aad());
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

export function decryptShareToken(encrypted: string, secret: string = env.TOKEN_HMAC_SECRET): string {
  const [version, ivPart, tagPart, ciphertextPart] = encrypted.split('.');
  if (version !== VERSION || !ivPart || !tagPart || ciphertextPart === undefined) {
    throw new Error('Invalid share token ciphertext format.');
  }
  const iv = Buffer.from(ivPart, 'base64url');
  const tag = Buffer.from(tagPart, 'base64url');
  if (iv.length !== IV_LENGTH || tag.length !== TAG_LENGTH) {
    throw new Error('Invalid share token ciphertext parameters.');
  }
  const decipher = createDecipheriv(ALGORITHM, deriveKey(secret), iv);
  decipher.setAAD(aad());
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
