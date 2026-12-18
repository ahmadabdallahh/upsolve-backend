import type { PasswordHasher, UserAccount } from '../auth/auth.types';
import type { MailDelivery } from '../mail/mail.types';

export interface LinkedOAuthAccount {
  provider: 'google';
  linkedAt: string;
}

export interface AccountCredentials {
  id: string;
  email: string;
  isVerified: boolean;
  twoFactorEnabled?: boolean;
  deactivatedAt?: string | null;
  passwordHash: string | null;
}

export interface IssueTwoFactorSetupInput {
  userId: string;
  email: string;
  codeHash: string;
  expiresAt: Date;
}

export interface ConfirmTwoFactorSetupInput {
  userId: string;
  email: string;
  codeHash: string;
}

export interface IssueEmailChangeInput {
  userId: string;
  newEmail: string;
  codeHash: string;
  expiresAt: Date;
}

export interface ConfirmedEmailChange {
  oldEmail: string;
  newEmail: string;
}

export interface ReauthProof {
  password?: string;
  recentReauth: boolean;
}

export interface EmailChangeRepository {
  issueEmailChange(input: IssueEmailChangeInput): Promise<boolean>;
  confirmEmailChange(userId: string, codeHash: string): Promise<ConfirmedEmailChange | 'email_in_use' | null>;
}

export interface UnlinkGoogleResult {
  status: 'unlinked' | 'not_linked' | 'no_password' | 'user_not_found';
}

export type AccountMutationOutcome = 'ok' | 'not_found' | 'last_admin';

export interface AccountRepository {
  findAccount(userId: string): Promise<AccountCredentials | null>;
  findUserAccount(userId: string): Promise<UserAccount | null>;
  emailInUse(email: string, excludeUserId: string): Promise<boolean>;
  updatePassword(userId: string, passwordHash: string, currentSessionId?: string): Promise<boolean>;
  deactivateAccount(userId: string): Promise<AccountMutationOutcome>;
  deleteAccount(userId: string): Promise<AccountMutationOutcome>;
  listGoogleAccounts(userId: string): Promise<LinkedOAuthAccount[]>;
  unlinkGoogleAccount(userId: string): Promise<UnlinkGoogleResult>;
  issueTwoFactorSetup(input: IssueTwoFactorSetupInput): Promise<boolean>;
  confirmTwoFactorSetup(input: ConfirmTwoFactorSetupInput): Promise<boolean>;
  setTwoFactorEnabled(userId: string, enabled: boolean): Promise<UserAccount | null>;
}

export interface AvatarCleanup {
  findAvatarKey(userId: string): Promise<string | null>;
  remove(key: string): Promise<void>;
}

export interface AccountServiceConfig {
  hmacSecret: string;
  bcryptRounds: number;
  changeCodeLifetimeMs?: number;
  now?: () => Date;
  avatarCleanup?: AvatarCleanup;
}

export type { UserAccount };
