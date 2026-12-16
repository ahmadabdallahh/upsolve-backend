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
  passwordHash: string | null;
}

export interface RequestEmailChangeCommand {
  userId: string;
  newEmail: string;
  codeHash: string;
  expiresAt: Date;
}

export interface UnlinkGoogleResult {
  status: 'unlinked' | 'not_linked' | 'no_password' | 'user_not_found';
}

export interface AccountRepository {
  findAccount(userId: string): Promise<AccountCredentials | null>;
  requestEmailChange(input: RequestEmailChangeCommand): Promise<boolean>;
  confirmEmailChange(userId: string, codeHash: string): Promise<{ oldEmail: string; newEmail: string; user: UserAccount } | null>;
  updatePassword(userId: string, passwordHash: string): Promise<boolean>;
  deleteAccount(userId: string): Promise<boolean>;
  listGoogleAccounts(userId: string): Promise<LinkedOAuthAccount[]>;
  unlinkGoogleAccount(userId: string): Promise<UnlinkGoogleResult>;
}

export interface AccountServiceConfig {
  hmacSecret: string;
  bcryptRounds: number;
  changeCodeLifetimeMs?: number;
  now?: () => Date;
}

export interface AccountServiceDependencies {
  repository: AccountRepository;
  mailer: MailDelivery;
  passwords: PasswordHasher;
  config: AccountServiceConfig;
}

export type { UserAccount };
