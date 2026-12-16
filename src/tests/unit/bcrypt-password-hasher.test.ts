import { bcryptPasswordHasher } from '../../modules/auth/bcrypt-password-hasher';

describe('bcrypt password hasher', () => {
  it('hashes passwords and compares the stored hash using real bcrypt', async () => {
    const password = 'a secure passphrase with unicode é';
    const hash = await bcryptPasswordHasher.hash(password, 10);

    expect(hash).not.toBe(password);
    expect(hash).toMatch(/^\$2[aby]\$10\$/);
    expect(await bcryptPasswordHasher.compare(password, hash)).toBe(true);
    expect(await bcryptPasswordHasher.compare('a different passphrase', hash)).toBe(false);
  });
});
