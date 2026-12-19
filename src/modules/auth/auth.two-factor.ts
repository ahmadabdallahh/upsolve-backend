import { randomUUID } from 'node:crypto';
import { HttpError } from '../../utils/application-error';
import {
  createProtectedToken,
  createTwoFactorChallenge,
  generateVerificationCode,
  TWO_FACTOR_CHALLENGE_LIFETIME_MS,
  verifyTwoFactorChallenge,
} from './auth-crypto';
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
    private readonly now: () => Date,
    private readonly deliver: (send: () => Promise<void>, purpose: string) => Promise<void>,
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
    if (issued) await this.deliver(() => this.mailer.sendTwoFactorCode(email, code), purpose);
  }

  async issueLoginChallenge(account: { id: string; email: string }): Promise<{ challengeToken: string }> {
    const jti = randomUUID();
    const expiresAt = new Date(this.now().getTime() + TWO_FACTOR_CHALLENGE_LIFETIME_MS);
    await this.repository.createTwoFactorChallenge({
      jti,
      userId: account.id,
      email: account.email,
      expiresAt,
    });
    await this.issueCode(account.id, account.email, 'two_factor');
    return {
      challengeToken: createTwoFactorChallenge(
        this.hmacSecret,
        account.id,
        account.email,
        expiresAt,
        jti,
      ),
    };
  }

  async verifyLogin(
    input: { email: string; code: string; challengeToken: string },
    context?: AuditContext,
  ): Promise<UserAccount> {
    const challenge = this.assertChallenge(input.challengeToken);
    const account = await this.repository.findByIdentifier(input.email);
    if (!account || account.id !== challenge.userId || account.email !== challenge.email) {
      throw invalidChallenge();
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
    const consumed = await this.repository.consumeTwoFactorChallenge({
      jti: challenge.jti,
      userId: challenge.userId,
      email: challenge.email,
    });
    if (!consumed) throw invalidChallenge();
    await this.audit?.record(account.id, 'login', context);
    return publicUser(account);
  }

  async resend(input: { email: string; challengeToken: string }): Promise<void> {
    const challenge = this.assertChallenge(input.challengeToken);
    if (challenge.email !== input.email) throw invalidChallenge();
    const account = await this.repository.findByEmail(input.email);
    if (!account || account.id !== challenge.userId) throw invalidChallenge();
    if (!await this.repository.hasActiveTwoFactorChallenge({
      jti: challenge.jti,
      userId: challenge.userId,
      email: challenge.email,
    })) {
      throw invalidChallenge();
    }
    if (!account.twoFactorEnabled || !account.isVerified || account.deactivatedAt) return;
    await this.issueCode(account.id, input.email, 'two_factor');
  }

  private assertChallenge(token: string | undefined): {
    userId: string;
    email: string;
    jti: string;
  } {
    const challenge = verifyTwoFactorChallenge(this.hmacSecret, token, this.now());
    if (!challenge) throw invalidChallenge();
    return challenge;
  }
}

function invalidChallenge(): HttpError {
  return new HttpError(
    422,
    'INVALID_TWO_FACTOR_CHALLENGE',
    'The two-factor challenge is invalid or expired.',
  );
}
