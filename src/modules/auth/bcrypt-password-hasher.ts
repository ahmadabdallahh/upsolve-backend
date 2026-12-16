import bcrypt from 'bcrypt';
import type { PasswordHasher } from './auth.types';

export const bcryptPasswordHasher: PasswordHasher = {
  hash: (password, rounds) => bcrypt.hash(password, rounds),
  compare: (password, passwordHash) => bcrypt.compare(password, passwordHash),
};
