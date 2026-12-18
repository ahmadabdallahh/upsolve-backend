import { HttpError } from '../../utils/application-error';
import { createProtectedToken, generateVerificationCode } from './auth-crypto';
import { publicUser } from './auth.mapper';
import type { AuthRepository, UserAccount } from './auth.types';
import type { AuditContext, AuthAuditRecorder } from '../audit/audit.types';
import type { MailDelivery } from '../mail/mail.types';

export class AuthTwoFactorService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly mailer: MailDelivery,
    private readonly hmacSecret: string,
    private readonly expiresAt: () => Date,
    private readonly deliver: (send: () => Promise<void>, purpose: string) => void,
    private readonly audit?: AuthAuditRecorder,
  ) {}

  async issueCode(
    userId: string,
    email: string,
    purpose: 'two_factor' | 'two_factor_setup',
  ): Promise<void> {
    const code = generateVerificationCode();
    const issued = await this.repository.issueVerification({
      email,
      userId,
      purpose,
      codeHash: createProtectedToken(this.hmacSecret, purpose, userId, code),
      expiresAt: this.expiresAt(),
    });
    if (issued) this.deliver(() => this.mailer.sendTwoFactorCode(email, code), purpose);
  }

  async verifyLogin(
    input: { email: string; code: string },
    context?: AuditContext,
  ): Promise<UserAccount> {
    const account = await this.repository.findByIdentifier(input.email);
    if (!account) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
    if (account.deactivatedAt) {
      throw new HttpError(403, 'ACCOUNT_DEACTIVATED', 'This account is deactivated. Reactivate it to log in.');
    }
    if (!account.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before logging in.');
    }
    const codeHash = createProtectedToken(this.hmacSecret, 'two_factor', account.id, input.code);
    const verified = account.twoFactorEnabled && await this.repository.verifyTwoFactor({
      email: input.email,
      userId: account.id,
      codeHash,
    });
    if (!verified) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
    await this.audit?.record(account.id, 'login', context);
    return publicUser(account);
  }

  async resend(email: string): Promise<void> {
    const account = await this.repository.findByEmail(email);
    if (!account?.twoFactorEnabled || !account.isVerified || account.deactivatedAt) return;
    await this.issueCode(account.id, email, 'two_factor');
  }
}
