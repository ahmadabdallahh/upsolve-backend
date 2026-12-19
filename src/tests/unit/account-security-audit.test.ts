import { AuthService } from '../../modules/auth/auth.service';
import type { AuthRepository, AuthAccount, PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import type { AuthAuditService } from '../../modules/audit/audit.service';
import { AccountService } from '../../modules/users/account.service';
import type { AccountRepository, EmailChangeRepository } from '../../modules/users/account.types';
import { mailDeliveryStub } from '../helpers/fakes';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const activeUser: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};
const deactivatedAccount: AuthAccount = {
  ...activeUser,
  passwordHash: 'stored-hash',
  deactivatedAt: '2026-01-04T10:15:00.000Z',
  displayName: null,
  bio: null,
  links: { website: null, github: null, linkedin: null, twitter: null, codeforces: null },
  avatarUrl: null,
};

describe('auth account lifecycle', () => {
  function setupAuth(account: AuthAccount = deactivatedAccount) {
    const repository: jest.Mocked<AuthRepository> = {
      createLocalAccount: jest.fn(),
      findByIdentifier: jest.fn().mockResolvedValue(account),
      findByEmail: jest.fn(),
      issueVerification: jest.fn(),
      verifyTwoFactor: jest.fn(),
      createTwoFactorChallenge: jest.fn(),
      consumeTwoFactorChallenge: jest.fn(),
      hasActiveTwoFactorChallenge: jest.fn(),
      confirmEmail: jest.fn(),
      resetPassword: jest.fn(),
      reactivateAccount: jest.fn().mockResolvedValue(true),
    };
    const passwords: PasswordHasher = {
      hash: jest.fn().mockResolvedValue('new-hash'),
      compare: jest.fn().mockResolvedValue(true),
    };
    const audit = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn(),
    } as unknown as jest.Mocked<AuthAuditService>;
    const service = new AuthService(repository, mailDeliveryStub(), passwords, {
      hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
      bcryptRounds: 12,
    }, audit);
    return { service, repository, audit };
  }

  it('blocks login for deactivated local accounts and logs the failed attempt', async () => {
    const { service, audit } = setupAuth();
    await expect(service.login({ identifier: 'coder@example.com', password: 'a password value' }))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DEACTIVATED' });
    expect(audit.record).toHaveBeenCalledWith(userId, 'login_failed', undefined);
  });

  it('reactivates a deactivated local account only with valid credentials', async () => {
    const { service, repository, audit } = setupAuth();
    const reactivated = await service.reactivate({ email: 'coder@example.com', password: 'a password value' });
    expect(reactivated.deactivatedAt).toBeNull();
    expect(repository.reactivateAccount).toHaveBeenCalledWith(userId);
    expect(audit.record).toHaveBeenCalledWith(userId, 'account_reactivated', undefined);

    const active = setupAuth({ ...deactivatedAccount, deactivatedAt: null });
    await expect(active.service.reactivate({ email: 'coder@example.com', password: 'a password value' }))
      .rejects.toMatchObject({ status: 409, code: 'ACCOUNT_NOT_DEACTIVATED' });
  });
  it('blocks local reactivation when an admin deactivated the account', async () => {
    const { service, repository, audit } = setupAuth({
      ...deactivatedAccount,
      deactivatedByAdmin: true,
    });
    repository.reactivateAccount.mockResolvedValueOnce(false);
    await expect(service.reactivate({ email: 'coder@example.com', password: 'a password value' }))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DEACTIVATED' });
    expect(audit.record).not.toHaveBeenCalled();
  });
  it('rejects unverified local accounts and logs password resets', async () => {
    const unverified = setupAuth({ ...deactivatedAccount, isVerified: false });
    await expect(unverified.service.reactivate({ email: 'coder@example.com', password: 'a password value' }))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });

    const reset = setupAuth();
    reset.repository.findByEmail.mockResolvedValue({ id: userId, isVerified: true });
    reset.repository.resetPassword.mockResolvedValue(true);
    await reset.service.resetPassword({
      email: 'coder@example.com',
      token: 'A'.repeat(43),
      newPassword: 'a new long password',
    });
    expect(reset.audit.record).toHaveBeenCalledWith(userId, 'password_reset', undefined);
  });
});

describe('account deactivation and deletion', () => {
  function setupAccount() {
    const repository: jest.Mocked<AccountRepository> = {
      findAccount: jest.fn().mockResolvedValue({
        id: userId,
        email: 'coder@example.com',
        isVerified: true,
        twoFactorEnabled: false,
        passwordHash: 'stored-hash',
      }),
      findUserAccount: jest.fn(),
      emailInUse: jest.fn(),
      updatePassword: jest.fn().mockResolvedValue(true),
      deactivateAccount: jest.fn().mockResolvedValue('ok'),
      deleteAccount: jest.fn().mockResolvedValue('ok'),
      listGoogleAccounts: jest.fn(),
      unlinkGoogleAccount: jest.fn(),
      issueTwoFactorSetup: jest.fn(),
      confirmTwoFactorSetup: jest.fn(),
      setTwoFactorEnabled: jest.fn(),
    };
    const emailChanges: EmailChangeRepository = {
      issueEmailChange: jest.fn(),
      confirmEmailChange: jest.fn(),
    };
    const audit = {
      record: jest.fn().mockResolvedValue(undefined),
      list: jest.fn(),
    } as unknown as jest.Mocked<AuthAuditService>;
    const cleanup = {
      findAvatarKey: jest.fn().mockResolvedValue('avatar-1.png'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const service = new AccountService(
      repository,
      mailDeliveryStub(),
      { hash: jest.fn().mockResolvedValue('new-hash'), compare: jest.fn().mockResolvedValue(true) },
      emailChanges,
      {
        hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
        bcryptRounds: 12,
        avatarCleanup: cleanup,
      },
      audit,
    );
    return { service, repository, audit, cleanup };
  }

  it('deactivates an account after re-auth and records the event', async () => {
    const { service, repository, audit } = setupAccount();
    await service.deactivateAccount(userId, { password: 'current password value', recentReauth: false });
    expect(repository.deactivateAccount).toHaveBeenCalledWith(userId);
    expect(audit.record).toHaveBeenCalledWith(userId, 'account_deactivated', undefined);
  });

  it('records deletion only after removing the account and cleans up its avatar file', async () => {
    const { service, repository, audit, cleanup } = setupAccount();
    await service.deleteAccount(userId, { password: 'current password value', recentReauth: false });
    expect(audit.record).toHaveBeenCalledWith(null, 'account_deleted', undefined);
    expect(audit.record.mock.invocationCallOrder[0]).toBeGreaterThan(
      repository.deleteAccount.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    expect(cleanup.remove).toHaveBeenCalledWith('avatar-1.png');
  });

  it('rejects deactivating or deleting the last active admin', async () => {
    const deactivation = setupAccount();
    deactivation.repository.deactivateAccount.mockResolvedValueOnce('last_admin');
    await expect(deactivation.service.deactivateAccount(userId, {
      password: 'current password value',
      recentReauth: false,
    })).rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN_REQUIRED' });
    expect(deactivation.audit.record).not.toHaveBeenCalled();

    const deletion = setupAccount();
    deletion.repository.deleteAccount.mockResolvedValueOnce('last_admin');
    await expect(deletion.service.deleteAccount(userId, {
      password: 'current password value',
      recentReauth: false,
    })).rejects.toMatchObject({ status: 409, code: 'LAST_ADMIN_REQUIRED' });
    expect(deletion.audit.record).not.toHaveBeenCalled();
    expect(deletion.cleanup.remove).not.toHaveBeenCalled();
  });

  it('maps a missing account mutation to not found', async () => {
    const { service, repository } = setupAccount();
    repository.deactivateAccount.mockResolvedValueOnce('not_found');
    await expect(service.deactivateAccount(userId, {
      password: 'current password value',
      recentReauth: false,
    })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});
