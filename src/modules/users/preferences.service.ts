import { NotFoundError } from '../../utils/application-error';
import { defaultPreferences, type PreferencesRepository, type UpdatePreferencesInput, type UserPreferences } from './preferences.types';
import type { UserRepository } from './users.types';

export class PreferencesService {
  constructor(
    private readonly repository: PreferencesRepository,
    private readonly users?: Pick<UserRepository, 'findById'>,
  ) {}

  async get(userId: string): Promise<UserPreferences> {
    const stored = await this.repository.get(userId);
    if (stored) return stored;
    if (this.users && !await this.users.findById(userId)) throw new NotFoundError();
    return defaultPreferences();
  }

  async update(userId: string, input: UpdatePreferencesInput): Promise<UserPreferences> {
    const updated = await this.repository.patch(userId, input);
    if (!updated) throw new NotFoundError();
    return updated;
  }

  async reset(userId: string): Promise<UserPreferences> {
    await this.repository.reset(userId);
    return defaultPreferences();
  }
}
