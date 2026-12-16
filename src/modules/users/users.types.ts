import type { UserAccount } from '../auth/auth.types';

export interface UpdateProfileInput {
  username?: string;
  codeforcesHandle?: string | null;
}

export interface UserRepository {
  findById(userId: string): Promise<UserAccount | null>;
  updateProfile(userId: string, input: UpdateProfileInput): Promise<UserAccount | null>;
}
