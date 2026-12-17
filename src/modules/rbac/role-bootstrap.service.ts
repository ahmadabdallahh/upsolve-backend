import type { RoleBootstrapRepository } from './rbac.types';
import { logger } from '../../utils/logger';

export interface RoleBootstrapOptions {
  retryMs?: number;
  now?: () => number;
}

export class RoleBootstrapService {
  private settled = false;
  private nextAttemptAt = 0;
  private readonly retryMs: number;
  private readonly now: () => number;

  constructor(
    private readonly repository: RoleBootstrapRepository,
    private readonly email?: string | null,
    options: RoleBootstrapOptions = {},
  ) {
    this.retryMs = options.retryMs ?? 30_000;
    this.now = options.now ?? Date.now;
  }

  async ensureInitialAdmin(): Promise<boolean> {
    if (this.settled) return false;
    const normalizedEmail = this.email?.trim().toLowerCase();
    if (!normalizedEmail) return false;
    const now = this.now();
    if (now < this.nextAttemptAt) return false;
    const outcome = await this.repository.bootstrapInitialAdmin(normalizedEmail);
    if (outcome === 'promoted') {
      this.settled = true;
      return true;
    }
    if (outcome === 'admin_exists') {
      this.settled = true;
      return false;
    }
    this.nextAttemptAt = now + this.retryMs;
    logger.warn('rbac.bootstrap_no_candidate');
    return false;
  }
}
