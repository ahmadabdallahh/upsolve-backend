import type { UserAccount } from './auth.types';

export interface GoogleSessionState {
  state: string;
  nonce: string;
  codeVerifier: string;
  mode: 'login' | 'link';
  createdAt: number;
}

export interface GoogleIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  nonce: string | undefined;
}

export interface GooglePkce {
  verifier: string;
  challenge: string;
}

export interface GoogleAuthorizationParameters {
  state: string;
  nonce: string;
  codeChallenge: string;
}

export interface GoogleIdentityProvider {
  createPkce(): Promise<GooglePkce>;
  createAuthorizationUrl(parameters: GoogleAuthorizationParameters): string;
  verifyCode(code: string, codeVerifier: string): Promise<GoogleIdentity>;
}

export interface CreateGoogleAccountInput {
  id: string;
  username: string;
  email: string;
  providerSubject: string;
}

export interface GoogleOAuthRepository {
  findUserByGoogleSubject(subject: string): Promise<UserAccount | null>;
  findUserByEmail(email: string): Promise<UserAccount | null>;
  findUserById(id: string): Promise<UserAccount | null>;
  hasGoogleAccount(userId: string): Promise<boolean>;
  createGoogleAccount(input: CreateGoogleAccountInput): Promise<UserAccount | null>;
  linkGoogleAccount(userId: string, subject: string, verifiedEmail: string): Promise<void>;
  claimUnverifiedAccount?(userId: string, subject: string, verifiedEmail: string): Promise<UserAccount | null>;
  reactivateGoogleUser?(userId: string): Promise<boolean>;
}

export interface GoogleOAuthServiceConfig {
  clientId: string;
  now?: () => number;
}

export type GoogleOAuthResult =
  | { type: 'login'; user: UserAccount; reactivated?: true }
  | { type: 'linked'; user: UserAccount }
  | { type: 'account_link_required' }
  | { type: 'oauth_failed' };
