import { ConflictError, HttpError, NotFoundError } from '../../utils/application-error';
import { logger } from '../../utils/logger';
import type { PasswordHasher } from '../auth/auth.types';
import type { AccountMutationOutcome, ReauthProof } from './account.types';

export async function assertAccountReauth(
  passwords: PasswordHasher,
  passwordHash: string | null,
  proof: ReauthProof,
  googleMessage: string,
): Promise<void> {
  if (passwordHash !== null) {
    await assertCurrentPassword(passwords, proof.password, passwordHash);
    return;
  }
  if (!proof.recentReauth) throw new HttpError(403, 'REAUTH_REQUIRED', googleMessage);
}

export async function assertCurrentPassword(
  passwords: PasswordHasher,
  password: string | undefined,
  passwordHash: string,
): Promise<void> {
  if (!password) throw new HttpError(403, 'REAUTH_REQUIRED', 'Current password is required.');
  if (!await passwords.compare(password, passwordHash)) {
    throw new HttpError(403, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect.');
  }
}

export function assertMutationOutcome(outcome: AccountMutationOutcome): void {
  if (outcome === 'last_admin') throw new ConflictError('LAST_ADMIN_REQUIRED');
  if (outcome === 'not_found') throw new NotFoundError();
}

export async function deliverAccountMail(send: () => Promise<void>, purpose: string): Promise<void> {
  try {
    await send();
  } catch (error: unknown) {
    logger.error(`account.${purpose}_email_delivery_failed`, {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }
}
