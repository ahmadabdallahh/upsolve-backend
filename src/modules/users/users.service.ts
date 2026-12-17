import { NotFoundError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import type { UpdateProfileInput, UserRepository } from './users.types';

export class UsersService {
  constructor(private readonly repository: UserRepository) {}

  async getProfile(userId: string): Promise<UserAccount> {
    const user = await this.repository.findById(userId);
    if (!user) throw new NotFoundError();
    return user;
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserAccount> {
    const user = await this.repository.updateProfile(userId, input);
    if (!user) throw new NotFoundError();
    return user;
  }

  isUsernameAvailable(username: string, excludeUserId: string): Promise<boolean> {
    return this.repository.isUsernameAvailable(username, excludeUserId);
  }
}
