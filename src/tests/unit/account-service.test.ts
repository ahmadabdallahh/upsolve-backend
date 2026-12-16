import { AccountService } from '../../modules/users/account.service';
import type { AccountCredentials, AccountRepository } from '../../modules/users/account.types';
import type { PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import type { MailDelivery } from '../../modules/mail/mail.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const user: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'new@example.com',
  codeforcesHandle: null,
  isVerified: true,
  createdAt: '2026-01-03T10:15:00.000Z',
};
const localAccount: AccountCredentials = {
  id: userId,
  email: 'old@example.com',
  isVerified: true,
  passwordHash: 'stored-hash',
};
const googleAccount: AccountCredentials = {
  id: userId,
  email: 'old@example.com',
  isVerified: true,
  passwordHash: null,
};

function createService(account: AccountCredentials = localAccount) {
  const repository: jest.Mocked<AccountRepository> = {
    findAccount: jest.fn().mockResolvedValue(account),
    requestEmailChange: jest.fn().mockResolvedValue(true),
    confirmEmailChange: jest.fn().mockResolvedValue({
      oldEmail: 'old@example.com',
      newEmail: 'new@example.com',
      user,
    }),
    updatePassword: jest.fn().mockResolvedValue(true),
    deleteAccount: jest.fn().mockResolvedValue(true),
    listGoogleAccounts: jest.fn().mockResolvedValue([]),
    unlinkGoogleAccount: jest.fn().mockResolvedValue({ status: 'unlinked' }),
  };
  const mailer: MailDelivery = {
    sendVerification: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
    sendEmailChangeVerification: jest.fn().mockResolvedValue(undefined),
    sendEmailChanged: jest.fn().mockResolvedValue(undefined),
  };
  const passwords: PasswordHasher = {
    hash: jest.fn().mockResolvedValue('new-hash'),
    compare: jest.fn().mockImplementation(async (password, hash) =>
      password === 'current password value' && hash === 'stored-hash'),
  };
  const service = new AccountService(repository, mailer, passwords, {
    hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
    bcryptRounds: 12,
    now: () => new Date('2026-01-03T10:15:00.000Z'),
  });
  return { service, repository, mailer, passwords };
}

describe('AccountService', () => {
  it('issues a pending email change code and keeps old email until confirmed', async () => {
    const { service, repository, mailer } = createService();

    await service.requestEmailChange(userId, 'new@example.com');

    expect(repository.requestEmailChange).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      newEmail: 'new@example.com',
      codeHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
    await Promise.resolve();
    expect(mailer.sendEmailChangeVerification).toHaveBeenCalledWith(
      'new@example.com',
      expect.stringMatching(/^\d{6}$/),
    );
    expect(repository.confirmEmailChange).not.toHaveBeenCalled();
  });

  it('confirms email change and notifies the old address', async () => {
    const { service, mailer } = createService();

    await expect(service.confirmEmailChange(userId, '123456')).resolves.toEqual(user);
    await Promise.resolve();
    expect(mailer.sendEmailChanged).toHaveBeenCalledWith('old@example.com', 'new@example.com');
  });

  it('requires current password for local password changes and rejects wrong password', async () => {
    const { service, repository } = createService();

    await expect(service.changePassword(userId, { newPassword: 'a new long password' }))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(service.changePassword(userId, {
      currentPassword: 'wrong password value',
      newPassword: 'a new long password',
    })).rejects.toMatchObject({ status: 403, code: 'INVALID_CURRENT_PASSWORD' });

    await service.changePassword(userId, {
      currentPassword: 'current password value',
      newPassword: 'a new long password',
    });
    expect(repository.updatePassword).toHaveBeenCalledWith(userId, 'new-hash');
  });

  it('allows Google-only accounts to set a password only after recent re-auth', async () => {
    const { service, repository } = createService(googleAccount);

    await expect(service.changePassword(userId, { newPassword: 'a new long password' }))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await service.changePassword(userId, { newPassword: 'a new long password' }, true);
    expect(repository.updatePassword).toHaveBeenCalledWith(userId, 'new-hash');
  });

  it('blocks unlinking Google for Google-only accounts and requires local password otherwise', async () => {
    const googleOnly = createService(googleAccount);
    await expect(googleOnly.service.unlinkGoogle(userId, 'current password value'))
      .rejects.toMatchObject({ status: 409, code: 'LOCAL_PASSWORD_REQUIRED' });

    const local = createService();
    await expect(local.service.unlinkGoogle(userId))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await local.service.unlinkGoogle(userId, 'current password value');
    expect(local.repository.unlinkGoogleAccount).toHaveBeenCalledWith(userId);
  });
});
