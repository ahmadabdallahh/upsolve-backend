import { AccountService } from '../../modules/users/account.service';
import type {
  AccountCredentials,
  AccountRepository,
  EmailChangeRepository,
} from '../../modules/users/account.types';
import type { PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import { mailDeliveryStub } from '../helpers/fakes';
const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const localProof = { password: 'current password value', recentReauth: false };
const googleRecentProof = { recentReauth: true };
const googleStaleProof = { recentReauth: false };
const user: UserAccount = {
  id: userId,
  username: 'coder_17',
  email: 'new@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};
const localAccount: AccountCredentials = {
  id: userId,
  email: 'old@example.com',
  isVerified: true,
  twoFactorEnabled: false,
  passwordHash: 'stored-hash',
};
const googleAccount: AccountCredentials = {
  id: userId,
  email: 'old@example.com',
  isVerified: true,
  twoFactorEnabled: false,
  passwordHash: null,
};
function createService(account: AccountCredentials = localAccount) {
  const repository: jest.Mocked<AccountRepository> = {
    findAccount: jest.fn().mockResolvedValue(account),
    findUserAccount: jest.fn().mockResolvedValue(user),
    emailInUse: jest.fn().mockResolvedValue(false),
    updatePassword: jest.fn().mockResolvedValue(true),
    deactivateAccount: jest.fn().mockResolvedValue('ok'),
    deleteAccount: jest.fn().mockResolvedValue('ok'),
    listGoogleAccounts: jest.fn().mockResolvedValue([]),
    unlinkGoogleAccount: jest.fn().mockResolvedValue({ status: 'unlinked' }),
    issueTwoFactorSetup: jest.fn().mockResolvedValue(true),
    confirmTwoFactorSetup: jest.fn().mockResolvedValue(true),
    setTwoFactorEnabled: jest.fn(),
  };
  const emailChanges: jest.Mocked<EmailChangeRepository> = {
    issueEmailChange: jest.fn().mockResolvedValue(true),
    confirmEmailChange: jest.fn().mockResolvedValue({
      oldEmail: 'old@example.com',
      newEmail: 'new@example.com',
    }),
  };
  const mailer = mailDeliveryStub();
  const passwords: PasswordHasher = {
    hash: jest.fn().mockResolvedValue('new-hash'),
    compare: jest.fn().mockImplementation(async (password, hash) =>
      password === 'current password value' && hash === 'stored-hash'),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined), list: jest.fn() };
  const service = new AccountService(repository, mailer, passwords, emailChanges, {
    hmacSecret: 'test-hmac-secret-with-32-characters-minimum',
    bcryptRounds: 12,
    now: () => new Date('2026-01-03T10:15:00.000Z'),
  }, audit as never);
  return { service, repository, emailChanges, mailer, passwords, audit };
}
describe('AccountService', () => {
  it('issues a pending email change code after re-auth and keeps old email until confirmed', async () => {
    const { service, repository, emailChanges, mailer } = createService();
    await service.requestEmailChange(userId, 'new@example.com', localProof);
    expect(emailChanges.issueEmailChange).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      newEmail: 'new@example.com',
      codeHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
    expect(mailer.sendEmailChangeVerification).toHaveBeenCalledWith(
      'new@example.com',
      expect.stringMatching(/^\d{6}$/),
    );
    expect(repository.emailInUse).toHaveBeenCalledWith('new@example.com', userId);
    expect(emailChanges.confirmEmailChange).not.toHaveBeenCalled();
  });
  it('respects the email-change cooldown without sending duplicate mail', async () => {
    const { service, emailChanges, mailer } = createService();
    emailChanges.issueEmailChange.mockResolvedValue(false);
    await service.requestEmailChange(userId, 'new@example.com', localProof);
    expect(mailer.sendEmailChangeVerification).not.toHaveBeenCalled();
  });
  it('requires re-auth before requesting email change for local accounts', async () => {
    const { service } = createService();
    await expect(service.requestEmailChange(userId, 'new@example.com', googleStaleProof))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
  });
  it('rejects an email already owned by another account', async () => {
    const { service, repository } = createService();
    repository.emailInUse.mockResolvedValue(true);
    await expect(service.requestEmailChange(userId, 'new@example.com', localProof))
      .rejects.toMatchObject({ status: 409, code: 'EMAIL_IN_USE' });
  });
  it('confirms email change after re-auth and notifies the old address', async () => {
    const { service, mailer } = createService();
    await expect(service.confirmEmailChange(userId, '123456', localProof))
      .resolves.toEqual(user);
    expect(mailer.sendEmailChanged).toHaveBeenCalledWith('old@example.com', 'new@example.com');
  });
  it('requires current password for local password changes and rejects wrong password', async () => {
    const { service, repository } = createService();
    await expect(service.changePassword(userId, { newPassword: 'a new long password' }, googleStaleProof))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await expect(service.changePassword(userId, {
      currentPassword: 'wrong password value',
      newPassword: 'a new long password',
    }, googleStaleProof)).rejects.toMatchObject({ status: 403, code: 'INVALID_CURRENT_PASSWORD' });
    await service.changePassword(userId, {
      currentPassword: 'current password value',
      newPassword: 'a new long password',
    }, googleStaleProof);
    expect(repository.updatePassword).toHaveBeenCalledWith(userId, 'new-hash', undefined);
  });
  it('forwards the current session ID when changing the password so other sessions are revoked', async () => {
    const { service, repository } = createService();
    await service.changePassword(userId, {
      currentPassword: 'current password value',
      newPassword: 'a new long password',
    }, localProof, undefined, 'sid-current');
    expect(repository.updatePassword).toHaveBeenCalledWith(userId, 'new-hash', 'sid-current');
  });
  it('allows Google-only accounts to set a password only after recent re-auth', async () => {
    const { service, repository } = createService(googleAccount);
    await expect(service.changePassword(userId, { newPassword: 'a new long password' }, googleStaleProof))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    await service.changePassword(userId, { newPassword: 'a new long password' }, googleRecentProof);
    expect(repository.updatePassword).toHaveBeenCalledWith(userId, 'new-hash', undefined);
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
  it('issues a protected two-factor setup code after re-auth and sends it once', async () => {
    const { service, repository, mailer } = createService();
    await service.enableTwoFactor(userId, localProof);
    const issue = repository.issueTwoFactorSetup.mock.calls[0]![0];
    const code = (mailer.sendTwoFactorCode as jest.Mock).mock.calls[0]![1] as string;
    expect(issue).toMatchObject({ userId, email: 'old@example.com' });
    expect(issue.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(mailer.sendTwoFactorCode).toHaveBeenCalledWith('old@example.com', code);
  });
  it('rejects enabling two-factor when already enabled, unverified, deactivated, or re-auth is missing', async () => {
    const enabled = createService({ ...localAccount, twoFactorEnabled: true });
    await expect(enabled.service.enableTwoFactor(userId, localProof))
      .rejects.toMatchObject({ status: 409, code: 'TWO_FACTOR_ALREADY_ENABLED' });
    const unverified = createService({ ...localAccount, isVerified: false });
    await expect(unverified.service.enableTwoFactor(userId, localProof))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });
    const deactivated = createService({ ...localAccount, deactivatedAt: '2026-01-04T10:15:00.000Z' });
    await expect(deactivated.service.enableTwoFactor(userId, localProof))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DEACTIVATED' });
    const { service } = createService();
    await expect(service.enableTwoFactor(userId, googleStaleProof))
      .rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
  });
  it('confirms two-factor setup only with a valid code and rejects already enabled accounts', async () => {
    const { service, repository } = createService();
    const enabledUser = { ...user, twoFactorEnabled: true };
    repository.findUserAccount.mockResolvedValue(enabledUser);
    await expect(service.confirmTwoFactor(userId, '123456')).resolves.toEqual(enabledUser);
    expect(repository.confirmTwoFactorSetup).toHaveBeenCalledWith(expect.objectContaining({
      userId,
      email: 'old@example.com',
    }));
    const alreadyEnabled = createService({ ...localAccount, twoFactorEnabled: true });
    await expect(alreadyEnabled.service.confirmTwoFactor(userId, '123456'))
      .rejects.toMatchObject({ status: 409, code: 'TWO_FACTOR_ALREADY_ENABLED' });
    repository.confirmTwoFactorSetup.mockResolvedValueOnce(false);
    await expect(service.confirmTwoFactor(userId, '123456'))
      .rejects.toMatchObject({ status: 422, code: 'INVALID_VERIFICATION_CODE' });
  });
  it('disables two-factor after re-auth, returns the updated user, and audits only real changes', async () => {
    const { service, repository, audit } = createService({ ...localAccount, twoFactorEnabled: true });
    repository.setTwoFactorEnabled.mockResolvedValue(user);
    await expect(service.disableTwoFactor(userId, localProof)).resolves.toEqual(user);
    expect(repository.setTwoFactorEnabled).toHaveBeenCalledWith(userId, false);
    expect(audit.record).toHaveBeenCalledWith(userId, 'two_factor_disabled', undefined);
    const alreadyDisabled = createService();
    await expect(alreadyDisabled.service.disableTwoFactor(userId, googleStaleProof)).resolves.toEqual(user);
    expect(alreadyDisabled.repository.setTwoFactorEnabled).not.toHaveBeenCalled();
    expect(alreadyDisabled.audit.record).not.toHaveBeenCalled();
  });
});
