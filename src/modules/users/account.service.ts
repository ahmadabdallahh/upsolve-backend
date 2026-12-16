import { randomInt } from 'node:crypto';
import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import { createProtectedToken } from '../auth/auth-crypto';
import type { PasswordHasher } from '../auth/auth.types';
import type { MailDelivery } from '../mail/mail.types';
import type {
  AccountRepository,
  AccountServiceConfig,
  LinkedOAuthAccount,
  UserAccount,
} from './account.types';

const DEFAULT_CHANGE_CODE_LIFETIME_MS = 15 * 60_000;

export class AccountService {
  private readonly now: () => Date;
  private readonly changeCodeLifetimeMs: number;

  constructor(
    private readonly repository: AccountRepository,
    private readonly mailer: MailDelivery,
    private readonly passwords: PasswordHasher,
    private readonly config: AccountServiceConfig,
  ) {
    this.now = config.now ?? (() => new Date());
    this.changeCodeLifetimeMs = config.changeCodeLifetimeMs ?? DEFAULT_CHANGE_CODE_LIFETIME_MS;
  }

  async requestEmailChange(userId: string, newEmail: string): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.email === newEmail) throw new ConflictError('EMAIL_UNCHANGED', 'That is already your email.');
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const updated = await this.repository.requestEmailChange({
      userId,
      newEmail,
      codeHash: createProtectedToken(this.config.hmacSecret, 'email_change', userId, code),
      expiresAt: new Date(this.now().getTime() + this.changeCodeLifetimeMs),
    });
    if (!updated) throw new NotFoundError();
    this.deliver(() => this.mailer.sendEmailChangeVerification?.(newEmail, code), 'email_change_verification');
  }

  async confirmEmailChange(userId: string, code: string): Promise<UserAccount> {
    const codeHash = createProtectedToken(this.config.hmacSecret, 'email_change', userId, code);
    const changed = await this.repository.confirmEmailChange(userId, codeHash);
    if (!changed) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
    this.deliver(() => this.mailer.sendEmailChanged?.(changed.oldEmail, changed.newEmail), 'email_changed');
    return changed.user;
  }

  async changePassword(
    userId: string,
    input: { currentPassword?: string; newPassword: string },
    recentReauth = false,
  ): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.passwordHash !== null) {
      await this.assertCurrentPassword(input.currentPassword, account.passwordHash);
    } else if (!recentReauth) {
      throw new HttpError(403, 'REAUTH_REQUIRED', 'Sign in with Google again before setting a password.');
    }
    const passwordHash = await this.passwords.hash(input.newPassword, this.config.bcryptRounds);
    if (!await this.repository.updatePassword(userId, passwordHash)) throw new NotFoundError();
  }

  async deleteAccount(userId: string, password?: string, recentReauth = false): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.passwordHash !== null) {
      await this.assertCurrentPassword(password, account.passwordHash);
    } else if (!recentReauth) {
      throw new HttpError(403, 'REAUTH_REQUIRED', 'Sign in with Google again before deleting the account.');
    }
    if (!await this.repository.deleteAccount(userId)) throw new NotFoundError();
  }

  listGoogleAccounts(userId: string): Promise<LinkedOAuthAccount[]> {
    return this.repository.listGoogleAccounts(userId);
  }

  async unlinkGoogle(userId: string, password?: string): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.passwordHash === null) {
      throw new ConflictError('LOCAL_PASSWORD_REQUIRED', 'Set a password before unlinking Google.');
    }
    await this.assertCurrentPassword(password, account.passwordHash);
    const result = await this.repository.unlinkGoogleAccount(userId);
    if (result.status === 'not_linked' || result.status === 'user_not_found') throw new NotFoundError();
    if (result.status === 'no_password') {
      throw new ConflictError('LOCAL_PASSWORD_REQUIRED', 'Set a password before unlinking Google.');
    }
  }

  private async assertCurrentPassword(password: string | undefined, passwordHash: string): Promise<void> {
    if (!password) throw new HttpError(403, 'REAUTH_REQUIRED', 'Current password is required.');
    if (!await this.passwords.compare(password, passwordHash)) {
      throw new HttpError(403, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
    }
  }

  private deliver(send: () => Promise<void> | undefined, purpose: string): void {
    void Promise.resolve().then(send).catch((error: unknown) => {
      logger.error(`account.${purpose}_email_delivery_failed`, {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }
}
