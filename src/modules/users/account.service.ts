import { randomInt } from 'node:crypto';
import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import { createProtectedToken } from '../auth/auth-crypto';
import type { PasswordHasher } from '../auth/auth.types';
import type { AuditContext, AuthAuditRecorder } from '../audit/audit.types';
import type { MailDelivery } from '../mail/mail.types';
import type {
  AccountRepository,
  AccountServiceConfig,
  EmailChangeRepository,
  LinkedOAuthAccount,
  ReauthProof,
  UserAccount,
} from './account.types';
import {
  assertAccountReauth,
  assertCurrentPassword,
  assertMutationOutcome,
  deliverAccountMail,
} from './account.helpers';
import { AccountTwoFactorService } from './account-two-factor.service';

const DEFAULT_CHANGE_CODE_LIFETIME_MS = 15 * 60_000;

export class AccountService {
  private readonly now: () => Date;
  private readonly changeCodeLifetimeMs: number;
  private readonly twoFactor: AccountTwoFactorService;

  constructor(
    private readonly repository: AccountRepository,
    private readonly mailer: MailDelivery,
    private readonly passwords: PasswordHasher,
    private readonly emailChanges: EmailChangeRepository,
    private readonly config: AccountServiceConfig,
    private readonly audit?: AuthAuditRecorder,
  ) {
    this.now = config.now ?? (() => new Date());
    this.changeCodeLifetimeMs = config.changeCodeLifetimeMs ?? DEFAULT_CHANGE_CODE_LIFETIME_MS;
    this.twoFactor = new AccountTwoFactorService(
      repository,
      mailer,
      passwords,
      config.hmacSecret,
      () => new Date(this.now().getTime() + this.changeCodeLifetimeMs),
      audit,
    );
  }

  async requestEmailChange(
    userId: string,
    newEmail: string,
    proof: ReauthProof,
    context?: AuditContext,
  ): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (!account.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before changing it.');
    }
    if (account.email === newEmail) throw new ConflictError('EMAIL_UNCHANGED', 'That is already your email.');
    await assertAccountReauth(this.passwords, account.passwordHash, proof, 'Sign in again before changing email.');
    if (await this.repository.emailInUse(newEmail, userId)) {
      throw new ConflictError('EMAIL_IN_USE', 'That email is already in use.');
    }
    const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
    const issued = await this.emailChanges.issueEmailChange({
      userId,
      newEmail,
      codeHash: createProtectedToken(this.config.hmacSecret, 'email_change', userId, code),
      expiresAt: new Date(this.now().getTime() + this.changeCodeLifetimeMs),
    });
    await this.audit?.record(userId, 'email_change_requested', context);
    if (!issued) return;
    await deliverAccountMail(() => this.mailer.sendEmailChangeVerification(newEmail, code), 'email_change_verification');
  }

  async confirmEmailChange(userId: string, code: string, proof: ReauthProof, context?: AuditContext): Promise<UserAccount> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(this.passwords, account.passwordHash, proof, 'Sign in again before confirming email.');
    const codeHash = createProtectedToken(this.config.hmacSecret, 'email_change', userId, code);
    const changed = await this.emailChanges.confirmEmailChange(userId, codeHash);
    if (changed === 'email_in_use') {
      throw new ConflictError('EMAIL_IN_USE', 'That email is already in use.');
    }
    if (!changed) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
    const user = await this.repository.findUserAccount(userId);
    if (!user) throw new NotFoundError();
    await this.audit?.record(userId, 'email_changed', context);
    await deliverAccountMail(() => this.mailer.sendEmailChanged(changed.oldEmail, changed.newEmail), 'email_changed');
    return user;
  }

  async changePassword(
    userId: string,
    input: { currentPassword?: string; newPassword: string },
    proof: ReauthProof,
    context?: AuditContext,
    currentSessionId?: string,
  ): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(
      this.passwords,
      account.passwordHash,
      { password: input.currentPassword, recentReauth: proof.recentReauth },
      'Sign in with Google again before setting a password.',
    );
    const passwordHash = await this.passwords.hash(input.newPassword, this.config.bcryptRounds);
    if (!await this.repository.updatePassword(userId, passwordHash, currentSessionId)) throw new NotFoundError();
    await this.audit?.record(userId, 'password_changed', context);
  }

  async deactivateAccount(userId: string, proof: ReauthProof, context?: AuditContext): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(
      this.passwords,
      account.passwordHash,
      proof,
      'Sign in with Google again before deactivating the account.',
    );
    assertMutationOutcome(await this.repository.deactivateAccount(userId));
    await this.audit?.record(userId, 'account_deactivated', context);
  }

  async deleteAccount(userId: string, proof: ReauthProof, context?: AuditContext): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    await assertAccountReauth(
      this.passwords,
      account.passwordHash,
      proof,
      'Sign in with Google again before deleting the account.',
    );
    const avatarKey = this.config.avatarCleanup ? await this.config.avatarCleanup.findAvatarKey(userId) : null;
    assertMutationOutcome(await this.repository.deleteAccount(userId));
    // Why: account_deleted survives deletion; omit request IP/user-agent PII.
    await this.audit?.record(null, 'account_deleted');
    if (avatarKey && this.config.avatarCleanup) {
      await this.config.avatarCleanup.remove(avatarKey).catch((error: unknown) => {
        logger.error('account.avatar_cleanup_failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    }
  }

  enableTwoFactor(userId: string, proof: ReauthProof, context?: AuditContext): Promise<void> {
    return this.twoFactor.enableTwoFactor(userId, proof, context);
  }

  confirmTwoFactor(userId: string, code: string, context?: AuditContext): Promise<UserAccount> {
    return this.twoFactor.confirmTwoFactor(userId, code, context);
  }

  disableTwoFactor(userId: string, proof: ReauthProof, context?: AuditContext): Promise<UserAccount> {
    return this.twoFactor.disableTwoFactor(userId, proof, context);
  }

  listGoogleAccounts(userId: string): Promise<LinkedOAuthAccount[]> {
    return this.repository.listGoogleAccounts(userId);
  }

  async unlinkGoogle(userId: string, password?: string, context?: AuditContext): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.passwordHash === null) {
      throw new ConflictError('LOCAL_PASSWORD_REQUIRED', 'Set a password before unlinking Google.');
    }
    await assertCurrentPassword(this.passwords, password, account.passwordHash);
    const result = await this.repository.unlinkGoogleAccount(userId);
    if (result.status === 'not_linked' || result.status === 'user_not_found') throw new NotFoundError();
    if (result.status === 'no_password') {
      throw new ConflictError('LOCAL_PASSWORD_REQUIRED', 'Set a password before unlinking Google.');
    }
    await this.audit?.record(userId, 'google_unlinked', context);
  }
}
