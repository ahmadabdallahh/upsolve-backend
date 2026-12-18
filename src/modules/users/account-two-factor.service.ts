import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { createProtectedToken, generateVerificationCode } from '../auth/auth-crypto';
import type { PasswordHasher } from '../auth/auth.types';
import type { AuditContext, AuthAuditRecorder } from '../audit/audit.types';
import type { MailDelivery } from '../mail/mail.types';
import { assertAccountReauth, deliverAccountMail } from './account.helpers';
import type { AccountRepository, ReauthProof, UserAccount } from './account.types';

export class AccountTwoFactorService {
  constructor(
    private readonly repository: AccountRepository,
    private readonly mailer: MailDelivery,
    private readonly passwords: PasswordHasher,
    private readonly hmacSecret: string,
    private readonly expiresAt: () => Date,
    private readonly audit?: AuthAuditRecorder,
  ) {}

  async enableTwoFactor(userId: string, proof: ReauthProof, context?: AuditContext): Promise<void> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.deactivatedAt) {
      throw new HttpError(403, 'ACCOUNT_DEACTIVATED', 'This account is deactivated.');
    }
    if (!account.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before enabling two-factor authentication.');
    }
    if (account.twoFactorEnabled) {
      throw new ConflictError('TWO_FACTOR_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    }
    await assertAccountReauth(
      this.passwords,
      account.passwordHash,
      proof,
      'Sign in with Google again before enabling two-factor authentication.',
    );
    const code = generateVerificationCode();
    const issued = await this.repository.issueTwoFactorSetup({
      userId,
      email: account.email,
      codeHash: createProtectedToken(this.hmacSecret, 'two_factor_setup', userId, code),
      expiresAt: this.expiresAt(),
    });
    if (!issued) return;
    await deliverAccountMail(() => this.mailer.sendTwoFactorCode(account.email, code), 'two_factor_setup');
  }

  async confirmTwoFactor(userId: string, code: string, context?: AuditContext): Promise<UserAccount> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (account.twoFactorEnabled) {
      throw new ConflictError('TWO_FACTOR_ALREADY_ENABLED', 'Two-factor authentication is already enabled.');
    }
    const confirmed = await this.repository.confirmTwoFactorSetup({
      userId,
      email: account.email,
      codeHash: createProtectedToken(this.hmacSecret, 'two_factor_setup', userId, code),
    });
    if (!confirmed) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
    const user = await this.repository.findUserAccount(userId);
    if (!user) throw new NotFoundError();
    await this.audit?.record(userId, 'two_factor_enabled', context);
    return user;
  }

  async disableTwoFactor(userId: string, proof: ReauthProof, context?: AuditContext): Promise<UserAccount> {
    const account = await this.repository.findAccount(userId);
    if (!account) throw new NotFoundError();
    if (!account.twoFactorEnabled) {
      const user = await this.repository.findUserAccount(userId);
      if (!user) throw new NotFoundError();
      return user;
    }
    await assertAccountReauth(
      this.passwords,
      account.passwordHash,
      proof,
      'Sign in with Google again before disabling two-factor authentication.',
    );
    const user = await this.repository.setTwoFactorEnabled(userId, false);
    if (!user) throw new NotFoundError();
    await this.audit?.record(userId, 'two_factor_disabled', context);
    return user;
  }
}
