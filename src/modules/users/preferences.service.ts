import { HttpError, NotFoundError } from '../../utils/application-error';
import { defaultPreferences, type PreferencesRepository, type UpdatePreferencesInput, type UserPreferences } from './preferences.types';
import type { UserRepository } from './users.types';
import { verifyUnsubscribeToken } from './unsubscribe.token';

export interface PreferencesServiceConfig {
  hmacSecret?: string;
  now?: () => Date;
}

export class PreferencesService {
  private readonly now: () => Date;

  constructor(
    private readonly repository: PreferencesRepository,
    private readonly users?: Pick<UserRepository, 'findById'>,
    private readonly config: PreferencesServiceConfig = {},
  ) {
    this.now = config.now ?? (() => new Date());
  }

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

  validateUnsubscribe(token: string | undefined): { valid: true } {
    const userId = this.config.hmacSecret
      ? verifyUnsubscribeToken(this.config.hmacSecret, token, this.now())
      : null;
    if (!userId) throw invalidUnsubscribeToken();
    return { valid: true };
  }

  async unsubscribe(token: string | undefined): Promise<{ weeklySummary: false }> {
    const userId = this.config.hmacSecret
      ? verifyUnsubscribeToken(this.config.hmacSecret, token, this.now())
      : null;
    if (!userId) throw invalidUnsubscribeToken();
    const updated = await this.repository.patch(userId, { notifications: { weeklySummary: false } });
    if (!updated) throw invalidUnsubscribeToken();
    return { weeklySummary: false };
  }
}

function invalidUnsubscribeToken(): HttpError {
  return new HttpError(422, 'INVALID_UNSUBSCRIBE_TOKEN', 'The unsubscribe link is invalid or expired.');
}
