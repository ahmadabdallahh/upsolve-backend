import { NotFoundError } from '../../utils/application-error';
import type { UserAccount } from '../auth/auth.types';
import type { CoachSummary, UpdateProfileInput, UserRepository } from './users.types';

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

  listCoaches(userId: string): Promise<CoachSummary[]> {
    return this.repository.listActiveCoachesForStudent(userId);
  }

  findCoachSummaries(userId: string): Promise<CoachSummary[]> {
    return this.listCoaches(userId);
  }

  listCoachIds(userId: string): Promise<string[]> {
    return this.repository.listActiveCoachIdsForStudent(userId);
  }
}
