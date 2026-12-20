import type {
  LoginInput,
  ReactivateInput as ReactivateInputSchema,
  ResetPasswordInput as ResetPasswordRequestSchema,
  SignupInput,
} from './auth.validation';
import type { VerificationPurpose } from './auth-crypto';
import type { MailDelivery } from '../mail/mail.types';

import type { UserLinks } from '../users/profile.types';
import type { UserRole } from '../rbac/rbac.types';

export interface UserAccount {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  codeforcesHandle: string | null;
  isVerified: boolean;
  createdAt: string;
  displayName?: string | null;
  bio?: string | null;
  links?: UserLinks;
  avatarUrl?: string | null;
  deactivatedAt?: string | null;
  twoFactorEnabled: boolean;
  hasLocalPassword?: boolean;
}

export interface LoginFailureState {
  failedAttempts: number;
  lockedUntil: string | null;
  lockoutTriggered: boolean;
}

export interface AuthAccount extends UserAccount {
  passwordHash: string | null;
  deactivatedByAdmin?: boolean;
  failedLoginAttempts?: number;
  lockedUntil?: string | null;
}

export interface CreateLocalAccountInput {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  verificationHash: string;
  expiresAt: Date;
}

export interface IssueVerificationInput {
  email: string;
  userId: string;
  purpose: VerificationPurpose;
  codeHash: string;
  expiresAt: Date;
  clearPasswordOnConfirm?: boolean;
  forceNew?: boolean;
  /** Pending signup password bound to the account only after email verification. */
  pendingPasswordHash?: string;
}

export interface VerifyCodeInput {
  email: string;
  userId: string;
  codeHash: string;
}

export interface ConfirmEmailInput {
  email: string;
  userId: string;
  codeHash: string;
}

export interface ResetPasswordCommand {
  email: string;
  userId: string;
  codeHash: string;
  passwordHash: string;
}

export interface TwoFactorChallengeInput {
  jti: string;
  userId: string;
  email: string;
  expiresAt: Date;
}

export interface TwoFactorChallengeRef {
  jti: string;
  userId: string;
  email: string;
}

export interface AuthRepository {
  createLocalAccount(input: CreateLocalAccountInput): Promise<UserAccount | null>;
  findByIdentifier(identifier: string): Promise<AuthAccount | null>;
  findByEmail(email: string): Promise<{
    id: string;
    isVerified: boolean;
    passwordHash?: string | null;
    deactivatedAt?: string | null;
    twoFactorEnabled?: boolean;
  } | null>;
  issueVerification(input: IssueVerificationInput): Promise<boolean>;
  verifyTwoFactor(input: VerifyCodeInput): Promise<boolean>;
  createTwoFactorChallenge(input: TwoFactorChallengeInput): Promise<void>;
  consumeTwoFactorChallenge(input: TwoFactorChallengeRef): Promise<boolean>;
  hasActiveTwoFactorChallenge(input: TwoFactorChallengeRef): Promise<boolean>;
  confirmEmail(input: ConfirmEmailInput): Promise<boolean>;
  resetPassword(input: ResetPasswordCommand): Promise<boolean>;
  reactivateAccount(userId: string): Promise<boolean>;
  recordLoginFailure?(userId: string, now: Date): Promise<LoginFailureState>;
  clearLoginFailures?(userId: string): Promise<void>;
}

export interface PasswordHasher {
  hash(password: string, rounds: number): Promise<string>;
  compare(password: string, passwordHash: string): Promise<boolean>;
}

export interface AuthServiceConfig {
  hmacSecret: string;
  bcryptRounds: number;
  verificationLifetimeMs?: number;
  resetLifetimeMs?: number;
  unknownAccountDelayMs?: number;
  now?: () => Date;
}

export type LoginOutcome =
  | { twoFactorRequired: true; email: string; challengeToken: string }
  | { twoFactorRequired: false; user: UserAccount };

export type SignupRequest = SignupInput;
export type LoginRequest = LoginInput;
export type ResetPasswordRequest = ResetPasswordRequestSchema;
export type ReactivateInput = ReactivateInputSchema;
