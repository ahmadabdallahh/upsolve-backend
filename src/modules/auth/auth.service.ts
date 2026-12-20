import { randomUUID } from 'node:crypto';
import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import {
  createProtectedToken,
  generateResetToken,
  generateVerificationCode,
  type VerificationPurpose,
} from './auth-crypto';
import type { AuthRepository, AuthServiceConfig, LoginOutcome, PasswordHasher, UserAccount } from './auth.types';
import type { AuditContext, AuthAuditRecorder } from '../audit/audit.types';
import type { LoginRequest, ReactivateInput, ResetPasswordRequest, SignupRequest } from './auth.types';
import { publicUser } from './auth.mapper';
import type { MailDelivery } from '../mail/mail.types';
import { AuthTwoFactorService } from './auth.two-factor';

const DEFAULT_VERIFICATION_LIFETIME_MS = 15 * 60_000;
const DEFAULT_RESET_LIFETIME_MS = 30 * 60_000;
const DEFAULT_UNKNOWN_ACCOUNT_DELAY_MS = 5;
const UNKNOWN_USER_ID = '00000000-0000-0000-0000-000000000000';

export class AuthService {
  private readonly now: () => Date;
  private readonly verificationLifetimeMs: number;
  private readonly resetLifetimeMs: number;
  private readonly unknownAccountDelayMs: number;
  private readonly twoFactor: AuthTwoFactorService;

  constructor(
    private readonly repository: AuthRepository,
    private readonly mailer: MailDelivery,
    private readonly passwords: PasswordHasher,
    private readonly config: AuthServiceConfig,
    private readonly audit?: AuthAuditRecorder,
  ) {
    this.now = config.now ?? (() => new Date());
    this.verificationLifetimeMs = config.verificationLifetimeMs ?? DEFAULT_VERIFICATION_LIFETIME_MS;
    this.resetLifetimeMs = config.resetLifetimeMs ?? DEFAULT_RESET_LIFETIME_MS;
    this.unknownAccountDelayMs = config.unknownAccountDelayMs ?? DEFAULT_UNKNOWN_ACCOUNT_DELAY_MS;
    this.twoFactor = new AuthTwoFactorService(
      repository,
      mailer,
      config.hmacSecret,
      () => this.expiresAt(this.verificationLifetimeMs),
      () => this.now(),
      (send, purpose) => this.deliver(send, purpose),
      audit,
    );
  }

  async signup(input: SignupRequest, context?: AuditContext): Promise<void> {
    const userId = randomUUID();
    const code = generateVerificationCode();
    const passwordHash = await this.passwords.hash(input.password, this.config.bcryptRounds);
    const account = await this.repository.createLocalAccount({
      id: userId,
      username: input.username,
      email: input.email,
      passwordHash,
      verificationHash: this.protectedToken('email_verification', userId, code),
      expiresAt: this.expiresAt(this.verificationLifetimeMs),
    });
    if (account) {
      await this.audit?.record(account.id, 'signup', context);
      await this.deliver(() => this.mailer.sendVerification(account.email, code), 'email_verification');
      return;
    }
    // Why: an unverified local account may be a squatter; on collision move the
    // pending password to the latest signup and issue a claim code after cooldown.
    const existing = await this.repository.findByEmail(input.email);
    if (!existing || existing.isVerified || !existing.passwordHash) return;
    const claimCode = generateVerificationCode();
    const issued = await this.repository.issueVerification({
      email: input.email,
      userId: existing.id,
      purpose: 'email_verification',
      codeHash: this.protectedToken('email_verification', existing.id, claimCode),
      expiresAt: this.expiresAt(this.verificationLifetimeMs),
      clearPasswordOnConfirm: true,
      forceNew: false,
      pendingPasswordHash: passwordHash,
    });
    if (issued) {
      await this.deliver(() => this.mailer.sendVerification(input.email, claimCode), 'email_verification');
    }
  }

  async confirmEmail(input: { email: string; code: string }): Promise<void> {
    const account = await this.repository.findByEmail(input.email);
    const codeHash = this.protectedToken('email_verification', account?.id ?? UNKNOWN_USER_ID, input.code);
    if (!await this.repository.confirmEmail({ email: input.email, userId: account?.id ?? UNKNOWN_USER_ID, codeHash })) {
      throw new HttpError(422, 'INVALID_VERIFICATION_CODE', 'The verification code is invalid or expired.');
    }
  }

  async resendVerification(email: string): Promise<void> {
    const account = await this.repository.findByEmail(email);
    if (!account) {
      await this.delayUnknownAccount();
      return;
    }
    if (account.isVerified) return;
    const code = generateVerificationCode();
    const issued = await this.repository.issueVerification({
      email,
      userId: account.id,
      purpose: 'email_verification',
      codeHash: this.protectedToken('email_verification', account.id, code),
      expiresAt: this.expiresAt(this.verificationLifetimeMs),
      clearPasswordOnConfirm: Boolean(account.passwordHash),
    });
    if (issued) {
      await this.deliver(() => this.mailer.sendVerification(email, code), 'email_verification');
    }
  }

  async login(input: LoginRequest, context?: AuditContext): Promise<LoginOutcome> {
    const now = this.now();
    const account = await this.repository.findByIdentifier(input.identifier);
    if (account?.lockedUntil && new Date(account.lockedUntil).getTime() > now.getTime()) {
      await this.audit?.record(account.id, 'login_failed', context);
      throw new HttpError(429, 'ACCOUNT_LOCKED', 'Too many failed login attempts. Try again later.');
    }
    if (!account?.passwordHash) {
      await this.passwords.hash(input.password, this.config.bcryptRounds);
      if (account) await this.audit?.record(account.id, 'login_failed', context);
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'The supplied credentials are invalid.');
    }
    if (!await this.passwords.compare(input.password, account.passwordHash)) {
      const failure = await this.repository.recordLoginFailure?.(account.id, now);
      await this.audit?.record(account.id, 'login_failed', context);
      if (failure?.lockoutTriggered) {
        await this.audit?.record(account.id, 'account_locked', context);
        if (this.mailer.sendAccountLocked) {
          await this.deliver(() => this.mailer.sendAccountLocked!(account.email), 'account_locked');
        }
      }
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'The supplied credentials are invalid.');
    }
    await this.repository.clearLoginFailures?.(account.id);
    if (account.deactivatedAt) {
      await this.audit?.record(account.id, 'login_failed', context);
      throw new HttpError(403, 'ACCOUNT_DEACTIVATED', 'This account is deactivated. Reactivate it to log in.');
    }
    if (!account.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before logging in.');
    }
    if (account.twoFactorEnabled) {
      const { challengeToken } = await this.twoFactor.issueLoginChallenge(account);
      return { twoFactorRequired: true, email: account.email, challengeToken };
    }
    await this.audit?.record(account.id, 'login', context);
    return { twoFactorRequired: false, user: publicUser(account) };
  }

  issueTwoFactorChallenge(user: { id: string; email: string }): Promise<{ challengeToken: string }> {
    return this.twoFactor.issueLoginChallenge(user);
  }

  verifyTwoFactorLogin(
    input: { email: string; code: string; challengeToken: string },
    context?: AuditContext,
  ): Promise<UserAccount> {
    return this.twoFactor.verifyLogin(input, context);
  }

  resendTwoFactorCode(input: { email: string; challengeToken: string }): Promise<void> {
    return this.twoFactor.resend(input);
  }

  async logout(userId: string, context?: AuditContext): Promise<void> {
    await this.audit?.record(userId, 'logout', context);
  }

  async reactivate(input: ReactivateInput, context?: AuditContext): Promise<UserAccount> {
    const account = await this.repository.findByIdentifier(input.email);
    if (!account?.passwordHash) {
      await this.passwords.hash(input.password, this.config.bcryptRounds);
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'The supplied credentials are invalid.');
    }
    if (!await this.passwords.compare(input.password, account.passwordHash)) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'The supplied credentials are invalid.');
    }
    if (!account.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before reactivating.');
    }
    if (!account.deactivatedAt) {
      throw new ConflictError('ACCOUNT_NOT_DEACTIVATED', 'This account is already active.');
    }
    if (!await this.repository.reactivateAccount(account.id) || account.deactivatedByAdmin) {
      if (account.deactivatedByAdmin) {
        throw new HttpError(
          403,
          'ACCOUNT_DEACTIVATED',
          'This account was deactivated by an admin and must be reactivated by an admin.',
        );
      }
      throw new NotFoundError();
    }
    await this.audit?.record(account.id, 'account_reactivated', context);
    return publicUser({ ...account, deactivatedAt: null });
  }

  async forgotPassword(email: string): Promise<void> {
    const account = await this.repository.findByEmail(email);
    const token = generateResetToken();
    if (!account) {
      // Decoy hash work + timing delay keep responses comparable without mailing a real
      // token to an address that has no account (avoiding backscatter/reset spam).
      this.protectedToken('password_reset', UNKNOWN_USER_ID, token);
      await this.delayUnknownAccount();
      return;
    }
    const issued = await this.repository.issueVerification({
      email,
      userId: account.id,
      purpose: 'password_reset',
      codeHash: this.protectedToken('password_reset', account.id, token),
      expiresAt: this.expiresAt(this.resetLifetimeMs),
    });
    if (issued) {
      await this.deliver(() => this.mailer.sendPasswordReset(email, token), 'password_reset');
    }
  }

  async resetPassword(input: ResetPasswordRequest, context?: AuditContext): Promise<void> {
    const account = await this.repository.findByEmail(input.email);
    const passwordHash = await this.passwords.hash(input.newPassword, this.config.bcryptRounds);
    const updated = await this.repository.resetPassword({
      email: input.email,
      userId: account?.id ?? UNKNOWN_USER_ID,
      passwordHash,
      codeHash: this.protectedToken('password_reset', account?.id ?? UNKNOWN_USER_ID, input.token),
    });
    if (!updated) throw new HttpError(422, 'INVALID_RESET_TOKEN', 'The reset token is invalid or expired.');
    if (account) await this.audit?.record(account.id, 'password_reset', context);
  }

  private protectedToken(
    purpose: VerificationPurpose,
    userId: string,
    token: string,
  ): string {
    return createProtectedToken(this.config.hmacSecret, purpose, userId, token);
  }

  private expiresAt(lifetimeMs: number): Date {
    return new Date(this.now().getTime() + lifetimeMs);
  }

  private async deliver(send: () => Promise<void>, purpose: string): Promise<void> {
    try {
      await send();
    } catch (error: unknown) {
      logger.error(`auth.${purpose}_email_delivery_failed`, {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }

  private async delayUnknownAccount(): Promise<void> {
    if (this.unknownAccountDelayMs <= 0) return;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, this.unknownAccountDelayMs);
    });
  }
}
