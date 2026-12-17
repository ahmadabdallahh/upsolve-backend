import type { UserAccount } from '../auth/auth.types';
import type { UserLinks } from './profile.types';

export interface UpdateProfileInput {
  username?: string;
  codeforcesHandle?: string | null;
  displayName?: string | null;
  bio?: string | null;
  links?: Partial<UserLinks>;
}

export interface UserRepository {
  findById(userId: string): Promise<UserAccount | null>;
  updateProfile(userId: string, input: UpdateProfileInput): Promise<UserAccount | null>;
  isUsernameAvailable(username: string, excludeUserId: string): Promise<boolean>;
}

export interface AvatarKeyUpdate {
  user: UserAccount | null;
  previousKey: string | null;
}

export interface AvatarRepository {
  updateAvatarKey(userId: string, avatarKey: string | null): Promise<AvatarKeyUpdate>;
  findAvatarKey(userId: string): Promise<string | null>;
}
