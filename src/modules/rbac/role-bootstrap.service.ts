import type { RoleBootstrapRepository } from './rbac.types';

export class RoleBootstrapService {
  private promoted = false;

  constructor(
    private readonly repository: RoleBootstrapRepository,
    private readonly email?: string | null,
  ) {}

  async ensureInitialAdmin(): Promise<boolean> {
    if (this.promoted) return false;
    const normalizedEmail = this.email?.trim().toLowerCase();
    if (!normalizedEmail) return false;
    const promoted = await this.repository.bootstrapInitialAdmin(normalizedEmail);
    if (promoted) this.promoted = true;
    return promoted;
  }
}
