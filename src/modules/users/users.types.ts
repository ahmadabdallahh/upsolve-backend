import type { UserAccount } from '../auth/auth.types';

export interface UserRepository {
  findById(userId: string): Promise<UserAccount | null>;
  updateUsername(userId: string, username: string): Promise<UserAccount | null>;
}
