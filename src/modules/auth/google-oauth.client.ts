import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { HttpError } from '../../utils/application-error';
import type {
  GoogleAuthorizationParameters,
  GoogleIdentity,
  GoogleIdentityProvider,
  GooglePkce,
} from './google-oauth.types';

export interface GoogleOAuthClientPort {
  generateCodeVerifierAsync(): Promise<{ codeVerifier: string; codeChallenge?: string }>;
  generateAuthUrl(options: {
    scope: string[];
    state: string;
    nonce: string;
    code_challenge: string;
    code_challenge_method: CodeChallengeMethod.S256;
    access_type: 'online';
  }): string;
  getToken(options: { code: string; codeVerifier: string }): Promise<{
    tokens: { id_token?: string | null };
  }>;
  verifyIdToken(options: { idToken: string; audience: string }): Promise<{
    getPayload(): GoogleIdTokenPayload | undefined;
  }>;
}

interface GoogleIdTokenPayload {
  iss?: string;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  nonce?: string;
}

export class GoogleOAuthClient implements GoogleIdentityProvider {
  constructor(
    private readonly client: GoogleOAuthClientPort,
    private readonly clientId: string,
  ) {}

  async createPkce(): Promise<GooglePkce> {
    const result = await this.client.generateCodeVerifierAsync();
    if (!result.codeChallenge) {
      throw new HttpError(500, 'OAUTH_CONFIGURATION_ERROR', 'Google sign-in is unavailable.');
    }
    return { verifier: result.codeVerifier, challenge: result.codeChallenge };
  }

  createAuthorizationUrl(parameters: GoogleAuthorizationParameters): string {
    return this.client.generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state: parameters.state,
      nonce: parameters.nonce,
      code_challenge: parameters.codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
      access_type: 'online',
    });
  }

  async verifyCode(code: string, codeVerifier: string): Promise<GoogleIdentity> {
    const { tokens } = await this.client.getToken({ code, codeVerifier });
    if (!tokens.id_token) throw new HttpError(502, 'OAUTH_FAILED', 'Google sign-in could not be completed.');
    const ticket = await this.client.verifyIdToken({ idToken: tokens.id_token, audience: this.clientId });
    const payload = ticket.getPayload();
    if (!payload || !isAllowedIssuer(payload.iss) || !payload.sub || !payload.email) {
      throw new HttpError(502, 'OAUTH_FAILED', 'Google sign-in could not be completed.');
    }
    return {
      subject: payload.sub,
      email: payload.email.trim().toLowerCase(),
      emailVerified: payload.email_verified === true,
      nonce: payload.nonce,
    };
  }
}

export function createGoogleOAuthClient(
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): GoogleOAuthClient {
  const client = new OAuth2Client(clientId, clientSecret, redirectUri);
  return new GoogleOAuthClient(client, clientId);
}

function isAllowedIssuer(issuer: string | undefined): boolean {
  return issuer === 'https://accounts.google.com' || issuer === 'accounts.google.com';
}
