import { decryptShareToken, encryptShareToken } from '../../modules/analysis/analysis-share.crypto';

const SECRET = 'share-token-test-secret-at-least-32-chars';

describe('analysis share token encryption', () => {
  it('round-trips with AES-256-GCM and a random IV', () => {
    const first = encryptShareToken('share-token-value', SECRET);
    const second = encryptShareToken('share-token-value', SECRET);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^v1\./);
    expect(decryptShareToken(first, SECRET)).toBe('share-token-value');
    expect(decryptShareToken(second, SECRET)).toBe('share-token-value');
  });

  it('rejects tampered ciphertext or a different secret', () => {
    const encrypted = encryptShareToken('share-token-value', SECRET);
    expect(() => decryptShareToken(encrypted, 'another-secret-at-least-32-characters!!')).toThrow();
    const parts = encrypted.split('.');
    parts[3] = `${parts[3]!.startsWith('A') ? 'B' : 'A'}${parts[3]!.slice(1)}`;
    expect(() => decryptShareToken(parts.join('.'), SECRET)).toThrow();
    expect(() => decryptShareToken('bad', SECRET)).toThrow('Invalid share token ciphertext format');
  });
});
