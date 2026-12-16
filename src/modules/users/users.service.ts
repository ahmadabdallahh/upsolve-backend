import { NotFoundError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import type { UserRepository } from './users.types';

export class UsersService {
  constructor(private readonly repository: UserRepository) {}

  async getProfile(userId: string): Promise<UserAccount> {
    const user = await this.repository.findById(userId);
    if (!user) throw new NotFoundError();
    return user;
  }

  async updateUsername(userId: string, username: string): Promise<UserAccount> {
    const user = await this.repository.updateUsername(userId, username);
    if (!user) throw new NotFoundError();
    return user;
  }
}
