import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AuthenticationError, ConflictError, HttpError } from '../../utils/application-error';
import { safeEqual } from '../../utils/safe-equal';
import type {
  GoogleAuthorizationParameters,
  GoogleOAuthRepository,
  GoogleOAuthResult,
  GoogleOAuthServiceConfig,
  GoogleSessionState,
} from './google-oauth.types';
import type { GoogleIdentityProvider } from './google-oauth.types';
import type { UserAccount } from './auth.types';

const STATE_LIFETIME_MS = 10 * 60_000;

export class GoogleOAuthService {
  private readonly now: () => number;

  constructor(
    private readonly repository: GoogleOAuthRepository,
    private readonly provider: GoogleIdentityProvider,
    private readonly config: GoogleOAuthServiceConfig,
  ) {
    this.now = config.now ?? Date.now;
  }

  async begin(
    mode: 'login' | 'link',
    userId?: string,
  ): Promise<{ authorizationUrl: string; state: GoogleSessionState }> {
    if (mode === 'link') await this.assertLinkOwner(userId);
    const pkce = await this.provider.createPkce();
    const state: GoogleSessionState = {
      state: randomBytes(32).toString('base64url'),
      nonce: randomBytes(32).toString('base64url'),
      codeVerifier: pkce.verifier,
      mode,
      createdAt: this.now(),
    };
    const parameters: GoogleAuthorizationParameters = {
      state: state.state,
      nonce: state.nonce,
      codeChallenge: pkce.challenge,
    };
    return { authorizationUrl: this.provider.createAuthorizationUrl(parameters), state };
  }

  async complete(
    callback: { state: string; code?: string; error?: string },
    storedState: GoogleSessionState | undefined,
    userId?: string,
  ): Promise<GoogleOAuthResult> {
    this.assertState(callback.state, storedState);
    if (callback.error) return { type: 'oauth_failed' };
    if (!callback.code) throw new HttpError(400, 'BAD_REQUEST', 'The OAuth callback is invalid.');

    let identity;
    try {
      identity = await this.provider.verifyCode(callback.code, storedState.codeVerifier);
    } catch {
      return { type: 'oauth_failed' };
    }
    if (!identity.emailVerified || !identity.subject || !safeEqual(identity.nonce, storedState.nonce)) {
      return { type: 'oauth_failed' };
    }

    const email = identity.email.trim().toLowerCase();
    if (storedState.mode === 'link') return this.linkIdentity(email, identity.subject, userId);
    return this.loginIdentity(email, identity.subject);
  }

  private async loginIdentity(email: string, subject: string): Promise<GoogleOAuthResult> {
    const linked = await this.repository.findUserByGoogleSubject(subject);
    if (linked) return this.loginLinkedUser(linked);
    const existing = await this.repository.findUserByEmail(email);
    if (existing) {
      if (!existing.isVerified && this.repository.claimUnverifiedAccount) {
        const claimed = await this.repository.claimUnverifiedAccount(existing.id, subject, email);
        if (claimed) return { type: 'login', user: claimed };
      }
      return { type: 'account_link_required' };
    }

    const created = await this.repository.createGoogleAccount({
      id: randomUUID(),
      username: googleUsername(subject),
      email,
      providerSubject: subject,
    });
    if (created) return { type: 'login', user: created };

    const racedLink = await this.repository.findUserByGoogleSubject(subject);
    if (racedLink) return this.loginLinkedUser(racedLink);
    if (await this.repository.findUserByEmail(email)) return { type: 'account_link_required' };
    throw new HttpError(500, 'OAUTH_ACCOUNT_CREATE_FAILED', 'Google sign-in could not be completed.');
  }

  private async loginLinkedUser(linked: UserAccount): Promise<GoogleOAuthResult> {
    if (!linked.deactivatedAt) return { type: 'login', user: linked };
    if (linked.hasLocalPassword === true) {
      throw new HttpError(403, 'ACCOUNT_DEACTIVATED', 'This account is deactivated. Reactivate it with your password.');
    }
    if (!this.repository.reactivateGoogleUser || !await this.repository.reactivateGoogleUser(linked.id)) {
      throw new HttpError(403, 'ACCOUNT_DEACTIVATED', 'This account is deactivated. Reactivate it to log in.');
    }
    return { type: 'login', user: { ...linked, deactivatedAt: null }, reactivated: true };
  }

  private async linkIdentity(email: string, subject: string, userId?: string): Promise<GoogleOAuthResult> {
    if (!userId) throw new AuthenticationError();
    const user = await this.repository.findUserById(userId);
    if (!user?.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before linking Google.');
    }
    if (user.email !== email) {
      throw new HttpError(403, 'OAUTH_EMAIL_MISMATCH', 'The Google account must use your verified email.');
    }
    await this.repository.linkGoogleAccount(userId, subject, email);
    return { type: 'linked', user };
  }

  private async assertLinkOwner(userId?: string): Promise<void> {
    if (!userId) throw new AuthenticationError();
    const user = await this.repository.findUserById(userId);
    if (!user?.isVerified) {
      throw new HttpError(403, 'EMAIL_VERIFICATION_REQUIRED', 'Verify your email before linking Google.');
    }
    if (await this.repository.hasGoogleAccount(userId)) {
      throw new ConflictError('OAUTH_ACCOUNT_ALREADY_LINKED');
    }
  }

  private assertState(received: string, stored: GoogleSessionState | undefined): asserts stored is GoogleSessionState {
    const age = this.now() - (stored?.createdAt ?? 0);
    if (!stored || age < 0 || age > STATE_LIFETIME_MS || !safeEqual(received, stored.state)) {
      throw new HttpError(400, 'BAD_REQUEST', 'The OAuth callback is invalid.');
    }
  }
}

function googleUsername(subject: string): string {
  const suffix = createHash('sha256').update(subject).digest('hex').slice(0, 24);
  return `google_${suffix}`;
}
