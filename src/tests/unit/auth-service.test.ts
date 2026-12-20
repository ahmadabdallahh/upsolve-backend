import { randomUUID } from 'node:crypto';
import { AuthService } from '../../modules/auth/auth.service';
import type { AuthRepository, PasswordHasher, UserAccount } from '../../modules/auth/auth.types';
import type { MailDelivery } from '../../modules/mail/mail.types';
import { createProtectedToken, createTwoFactorChallenge, verifyTwoFactorChallenge } from '../../modules/auth/auth-crypto';
const SECRET = 'a-test-hmac-secret-that-is-long-enough-123';
const user: UserAccount = {
  id: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac', username: 'coder_17', email: 'coder@example.com',
  role: 'user', codeforcesHandle: null, isVerified: true, twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};
function createService(
  repositoryOverrides: Partial<AuthRepository> = {},
  mailerOverrides: Partial<MailDelivery> = {},
  configOverrides: { unknownAccountDelayMs?: number } = {},
) {
  const repository: AuthRepository = {
    createLocalAccount: jest.fn().mockResolvedValue(user),
    findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: 'stored-hash' }),
    findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: user.isVerified }),
    issueVerification: jest.fn().mockResolvedValue(true),
    verifyTwoFactor: jest.fn().mockResolvedValue(true),
    createTwoFactorChallenge: jest.fn().mockResolvedValue(undefined),
    consumeTwoFactorChallenge: jest.fn().mockResolvedValue(true),
    hasActiveTwoFactorChallenge: jest.fn().mockResolvedValue(true),
    confirmEmail: jest.fn().mockResolvedValue(true),
    resetPassword: jest.fn().mockResolvedValue(true),
    reactivateAccount: jest.fn().mockResolvedValue(true),
    recordLoginFailure: jest.fn().mockResolvedValue({
      failedAttempts: 1,
      lockedUntil: null,
      lockoutTriggered: false,
    }),
    clearLoginFailures: jest.fn().mockResolvedValue(undefined),
    ...repositoryOverrides,
  };
  const mailer: MailDelivery = {
    sendVerification: jest.fn().mockResolvedValue(undefined),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
    sendEmailChangeVerification: jest.fn().mockResolvedValue(undefined),
    sendEmailChanged: jest.fn().mockResolvedValue(undefined),
    sendTwoFactorCode: jest.fn().mockResolvedValue(undefined),
    sendAnalysisCompleted: jest.fn().mockResolvedValue(undefined),
    sendAnalysisFailed: jest.fn().mockResolvedValue(undefined),
    ...mailerOverrides,
  };
  const passwords: PasswordHasher = {
    hash: jest.fn().mockResolvedValue('new-hash'),
    compare: jest.fn().mockResolvedValue(true),
  };
  return {
    service: new AuthService(repository, mailer, passwords, {
      hmacSecret: SECRET,
      bcryptRounds: 12,
      ...configOverrides,
    }),
    repository,
    mailer,
    passwords,
  };
}
describe('AuthService', () => {
  it('creates an account and emails only a HMAC-protected verification code', async () => {
    const { service, repository, mailer } = createService();
    await service.signup({ username: 'coder_17', email: 'coder@example.com', password: 'a secure passphrase' });
    const createInput = (repository.createLocalAccount as jest.Mock).mock.calls[0]![0];
    const sentCode = (mailer.sendVerification as jest.Mock).mock.calls[0]![1] as string;
    expect(createInput.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(createInput.verificationHash).toBe(
      createProtectedToken(SECRET, 'email_verification', createInput.id, sentCode),
    );
    expect(createInput.verificationHash).not.toBe(sentCode);
  });
  it('flags email verification resend to clear a pre-existing local password but not Google-only accounts', async () => {
    const local = createService({
      findByEmail: jest.fn().mockResolvedValue({
        id: user.id,
        isVerified: false,
        passwordHash: 'squatter-password-hash',
      }),
    });
    await local.service.resendVerification(user.email);
    expect(local.repository.issueVerification).toHaveBeenCalledWith(expect.objectContaining({
      purpose: 'email_verification',
      clearPasswordOnConfirm: true,
    }));

    const googleOnly = createService({
      findByEmail: jest.fn().mockResolvedValue({
        id: user.id,
        isVerified: false,
        passwordHash: null,
      }),
    });
    await googleOnly.service.resendVerification(user.email);
    expect(googleOnly.repository.issueVerification).toHaveBeenCalledWith(expect.objectContaining({
      purpose: 'email_verification',
      clearPasswordOnConfirm: false,
    }));
  });
  it('rejects local-password login after a claim clears the password', async () => {
    const { service, passwords } = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: null }),
    });
    await expect(service.login({ identifier: user.email, password: 'squatter password' }))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(passwords.compare).not.toHaveBeenCalled();
    expect(passwords.hash).toHaveBeenCalledWith('squatter password', 12);
  });
  it('returns the same successful signup outcome for an existing account without sending mail', async () => {
    const { service, mailer } = createService({
      createLocalAccount: jest.fn().mockResolvedValue(null),
      findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: true, passwordHash: 'stored-hash' }),
    });
    await expect(service.signup({
      username: 'coder_17', email: 'coder@example.com', password: 'a secure passphrase',
    })).resolves.toBeUndefined();
    expect(mailer.sendVerification).not.toHaveBeenCalled();
  });
  it('issues a claim code on signup collision with an unverified local account', async () => {
    const existingId = '11111111-2222-4333-8444-555555555555';
    const { service, repository, mailer } = createService({
      createLocalAccount: jest.fn().mockResolvedValue(null),
      findByEmail: jest.fn().mockResolvedValue({
        id: existingId,
        isVerified: false,
        passwordHash: 'squatter-password-hash',
      }),
    });
    await service.signup({
      username: 'coder_17', email: 'coder@example.com', password: 'a secure passphrase',
    });
    const sentCode = (mailer.sendVerification as jest.Mock).mock.calls[0]![1] as string;
    expect(repository.issueVerification).toHaveBeenCalledWith({
      email: 'coder@example.com',
      userId: existingId,
      purpose: 'email_verification',
      codeHash: createProtectedToken(SECRET, 'email_verification', existingId, sentCode),
      expiresAt: expect.any(Date),
      clearPasswordOnConfirm: true,
      forceNew: false,
      pendingPasswordHash: 'new-hash',
    });
    expect(mailer.sendVerification).toHaveBeenCalledWith('coder@example.com', sentCode);
  });
  it('keeps the chosen password for a legitimate first signup', async () => {
    const { service, repository, mailer } = createService();
    await service.signup({
      username: 'coder_17', email: 'coder@example.com', password: 'a secure passphrase',
    });
    expect(repository.createLocalAccount).toHaveBeenCalledTimes(1);
    expect(repository.issueVerification).not.toHaveBeenCalled();
    expect(mailer.sendVerification).toHaveBeenCalledWith('coder@example.com', expect.stringMatching(/^\d{6}$/));
  });
  it('awaits mail delivery and keeps success when delivery fails', async () => {
    let finishDelivery!: () => void;
    const pendingDelivery = new Promise<void>((resolve) => { finishDelivery = resolve; });
    const { service, mailer } = createService({}, {
      sendVerification: jest.fn().mockReturnValue(pendingDelivery),
      sendPasswordReset: jest.fn().mockReturnValue(pendingDelivery),
    });
    const signup = service.signup({
      username: 'coder_17',
      email: 'coder@example.com',
      password: 'a secure passphrase',
    });
    const forgot = service.forgotPassword('coder@example.com');
    let signupSettled = false;
    let forgotSettled = false;
    void signup.then(() => { signupSettled = true; });
    void forgot.then(() => { forgotSettled = true; });
    for (let index = 0; index < 5; index += 1) await Promise.resolve();
    expect(mailer.sendVerification).toHaveBeenCalled();
    expect(mailer.sendPasswordReset).toHaveBeenCalled();
    expect(signupSettled).toBe(false);
    expect(forgotSettled).toBe(false);
    finishDelivery();
    await Promise.all([signup, forgot]);

    const failing = createService({}, {
      sendVerification: jest.fn().mockRejectedValue(new Error('smtp down')),
    });
    await expect(failing.service.signup({
      username: 'coder_17',
      email: 'coder@example.com',
      password: 'a secure passphrase',
    })).resolves.toBeUndefined();
  });
  it('performs a configurable timing delay for unknown accounts on recovery and resend', async () => {
    jest.useFakeTimers();
    try {
      const { service, mailer } = createService(
        { findByEmail: jest.fn().mockResolvedValue(null) },
        {},
        { unknownAccountDelayMs: 5 },
      );
      let settled = false;
      const forgot = service.forgotPassword('missing@example.com');
      const resend = service.resendVerification('missing@example.com');
      void forgot.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(5);
      await expect(forgot).resolves.toBeUndefined();
      await expect(resend).resolves.toBeUndefined();
      expect(mailer.sendPasswordReset).not.toHaveBeenCalled();
      expect(mailer.sendVerification).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('requires valid credentials and verified email before returning the public user', async () => {
    const { service, passwords } = createService();
    await expect(service.login({ identifier: 'coder_17', password: 'correct password' }))
      .resolves.toEqual({ twoFactorRequired: false, user });
    expect(passwords.compare).toHaveBeenCalledWith('correct password', 'stored-hash');
    const unverifiedService = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, isVerified: false, passwordHash: 'stored-hash' }),
    }).service;
    await expect(unverifiedService.login({ identifier: 'coder_17', password: 'correct password' }))
      .rejects.toMatchObject({ status: 403, code: 'EMAIL_VERIFICATION_REQUIRED' });
  });
  it('uses the same credential error for missing accounts and performs comparable password work', async () => {
    const { service, passwords } = createService({
      findByIdentifier: jest.fn().mockResolvedValue(null),
    });
    await expect(service.login({ identifier: 'missing_user', password: 'correct password' }))
      .rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
    expect(passwords.hash).toHaveBeenCalledWith('correct password', 12);
  });
  it('protects reset tokens and uses a bounded bcrypt work factor', async () => {
    const { service, repository, mailer, passwords } = createService();
    await service.forgotPassword('coder@example.com');
    const resetInput = (repository.issueVerification as jest.Mock).mock.calls[0]![0];
    const sentToken = (mailer.sendPasswordReset as jest.Mock).mock.calls[0]![1] as string;
    expect(resetInput.codeHash).toBe(
      createProtectedToken(SECRET, 'password_reset', user.id, sentToken),
    );
    await service.resetPassword({
      email: user.email,
      token: sentToken,
      newPassword: 'a different secure passphrase',
    });
    expect(passwords.hash).toHaveBeenCalledWith('a different secure passphrase', 12);
  });
  it('issues password reset tokens for existing unverified accounts', async () => {
    const { service, repository, mailer } = createService({
      findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: false }),
    });
    await service.forgotPassword('coder@example.com');
    expect(repository.issueVerification).toHaveBeenCalled();
    expect(mailer.sendPasswordReset).toHaveBeenCalled();
  });
  it('preserves the account role in public login responses', async () => {
    const admin = { ...user, role: 'admin' as const };
    const { service } = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...admin, passwordHash: 'stored-hash' }),
    });
    await expect(service.login({ identifier: 'coder_17', password: 'correct password' }))
      .resolves.toMatchObject({ twoFactorRequired: false, user: { role: 'admin' } });
  });
  it('challenges two-factor login with an HMAC code and persisted single-use jti challenge, without login audit yet', async () => {
    const enabled = { ...user, twoFactorEnabled: true };
    const { service, repository, mailer } = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...enabled, passwordHash: 'stored-hash' }),
    });
    const outcome = await service.login({ identifier: 'coder_17', password: 'correct password' });
    expect(outcome).toMatchObject({ twoFactorRequired: true, email: enabled.email });
    if (!outcome.twoFactorRequired) throw new Error('Expected two-factor challenge');
    expect(outcome.challengeToken).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const stored = (repository.createTwoFactorChallenge as jest.Mock).mock.calls[0]![0];
    expect(stored).toMatchObject({ userId: enabled.id, email: enabled.email });
    expect(stored.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(stored.expiresAt).toBeInstanceOf(Date);
    expect(verifyTwoFactorChallenge(SECRET, outcome.challengeToken, new Date()))
      .toMatchObject({ userId: enabled.id, email: enabled.email, jti: stored.jti });
    const issue = (repository.issueVerification as jest.Mock).mock.calls[0]![0];
    const code = (mailer.sendTwoFactorCode as jest.Mock).mock.calls[0]![1] as string;
    expect(issue.purpose).toBe('two_factor');
    expect(issue.codeHash).toBe(createProtectedToken(SECRET, 'two_factor', enabled.id, code));
  });
  it('verifies and atomically consumes a two-factor challenge, rejecting replay or bad input', async () => {
    const enabled = { ...user, twoFactorEnabled: true };
    const { service, repository } = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...enabled, passwordHash: 'stored-hash' }),
    });
    const outcome = await service.login({ identifier: 'coder_17', password: 'correct password' });
    if (!outcome.twoFactorRequired) throw new Error('Expected two-factor challenge');
    const { challengeToken } = outcome;
    const stored = (repository.createTwoFactorChallenge as jest.Mock).mock.calls[0]![0];
    await expect(service.verifyTwoFactorLogin({ email: enabled.email, code: '123456', challengeToken }))
      .resolves.toEqual(enabled);
    expect(repository.verifyTwoFactor).toHaveBeenCalledWith({
      email: enabled.email, userId: enabled.id,
      codeHash: createProtectedToken(SECRET, 'two_factor', enabled.id, '123456'),
    });
    expect(repository.consumeTwoFactorChallenge).toHaveBeenCalledWith({
      jti: stored.jti, userId: enabled.id, email: enabled.email,
    });
    for (const token of [`${challengeToken}x`, createTwoFactorChallenge(
      SECRET, enabled.id, enabled.email, new Date(Date.now() - 1_000), randomUUID(),
    )]) {
      await expect(service.verifyTwoFactorLogin({ email: enabled.email, code: '123456', challengeToken: token }))
        .rejects.toMatchObject({ status: 422, code: 'INVALID_TWO_FACTOR_CHALLENGE' });
    }
    repository.consumeTwoFactorChallenge = jest.fn().mockResolvedValue(false);
    await expect(service.verifyTwoFactorLogin({ email: enabled.email, code: '123456', challengeToken }))
      .rejects.toMatchObject({ status: 422, code: 'INVALID_TWO_FACTOR_CHALLENGE' });
    repository.verifyTwoFactor = jest.fn().mockResolvedValue(false);
    await expect(service.verifyTwoFactorLogin({ email: enabled.email, code: '123456', challengeToken }))
      .rejects.toMatchObject({ status: 422, code: 'INVALID_VERIFICATION_CODE' });
  });
  it('resends two-factor codes only with an active unconsumed challenge for active verified enabled accounts', async () => {
    const { service, repository, mailer } = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, twoFactorEnabled: true, passwordHash: 'stored-hash' }),
      findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: true, twoFactorEnabled: true }),
    });
    const outcome = await service.login({ identifier: 'coder_17', password: 'correct password' });
    if (!outcome.twoFactorRequired) throw new Error('Expected two-factor challenge');
    const { challengeToken } = outcome;
    (mailer.sendTwoFactorCode as jest.Mock).mockClear();
    (repository.issueVerification as jest.Mock).mockClear();
    await service.resendTwoFactorCode({ email: user.email, challengeToken });
    expect(repository.hasActiveTwoFactorChallenge).toHaveBeenCalledWith({
      jti: expect.any(String), userId: user.id, email: user.email,
    });
    expect(repository.issueVerification).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'two_factor' }));
    expect(mailer.sendTwoFactorCode).toHaveBeenCalledWith(user.email, expect.stringMatching(/^\d{6}$/));
    for (const input of [
      { email: user.email, challengeToken: undefined as unknown as string },
      { email: user.email, challengeToken: 'tampered.token' },
    ]) {
      await expect(service.resendTwoFactorCode(input))
        .rejects.toMatchObject({ status: 422, code: 'INVALID_TWO_FACTOR_CHALLENGE' });
    }
    repository.hasActiveTwoFactorChallenge = jest.fn().mockResolvedValue(false);
    await expect(service.resendTwoFactorCode({ email: user.email, challengeToken }))
      .rejects.toMatchObject({ status: 422, code: 'INVALID_TWO_FACTOR_CHALLENGE' });
    const disabled = createService({
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: 'stored-hash' }),
      findByEmail: jest.fn().mockResolvedValue({ id: user.id, isVerified: true, twoFactorEnabled: false }),
    });
    expect((await disabled.service.login({ identifier: 'coder_17', password: 'correct password' })).twoFactorRequired)
      .toBe(false);
    await disabled.service.resendTwoFactorCode({
      email: user.email,
      challengeToken: createTwoFactorChallenge(
        SECRET, user.id, user.email, new Date(Date.now() + 60_000), randomUUID(),
      ),
    });
    expect(disabled.mailer.sendTwoFactorCode).not.toHaveBeenCalled();
  });

  it('progressively locks accounts after repeated failed logins, audits lockout, emails once, and clears on success', async () => {
    const recordLoginFailure = jest.fn()
      .mockResolvedValueOnce({ failedAttempts: 4, lockedUntil: null, lockoutTriggered: false })
      .mockResolvedValueOnce({ failedAttempts: 5, lockedUntil: '2026-01-03T10:01:00.000Z', lockoutTriggered: false });
    const clearLoginFailures = jest.fn().mockResolvedValue(undefined);
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const sendAccountLocked = jest.fn().mockResolvedValue(undefined);
    const passwords: PasswordHasher = {
      hash: jest.fn().mockResolvedValue('hash'),
      compare: jest.fn().mockResolvedValue(false),
    };
    const repository = {
      createLocalAccount: jest.fn(),
      findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: 'stored-hash' }),
      findByEmail: jest.fn(),
      issueVerification: jest.fn(),
      verifyTwoFactor: jest.fn(),
      createTwoFactorChallenge: jest.fn(),
      consumeTwoFactorChallenge: jest.fn(),
      hasActiveTwoFactorChallenge: jest.fn(),
      confirmEmail: jest.fn(),
      resetPassword: jest.fn(),
      reactivateAccount: jest.fn(),
      recordLoginFailure,
      clearLoginFailures,
    } as unknown as AuthRepository;
    const mailer: MailDelivery = {
      sendVerification: jest.fn(),
      sendPasswordReset: jest.fn(),
      sendEmailChangeVerification: jest.fn(),
      sendEmailChanged: jest.fn(),
      sendTwoFactorCode: jest.fn(),
      sendAnalysisCompleted: jest.fn(),
      sendAnalysisFailed: jest.fn(),
      sendAccountLocked,
    };
    const now = new Date('2026-01-03T10:00:00.000Z');
    const service = new AuthService(repository, mailer, passwords, {
      hmacSecret: SECRET,
      bcryptRounds: 12,
      now: () => now,
    }, audit as never);
    await expect(service.login({ identifier: user.email, password: 'bad' }))
      .rejects.toMatchObject({ status: 401 });
    await expect(service.login({ identifier: user.email, password: 'bad' }))
      .rejects.toMatchObject({ status: 401 });
    expect(recordLoginFailure).toHaveBeenNthCalledWith(1, user.id, now);
    expect(recordLoginFailure).toHaveBeenNthCalledWith(2, user.id, now);

    (repository.findByIdentifier as jest.Mock).mockResolvedValueOnce({
      ...user,
      passwordHash: 'stored-hash',
      lockedUntil: '2026-01-03T10:01:00.000Z',
    });
    await expect(service.login({ identifier: user.email, password: 'good' }))
      .rejects.toMatchObject({ status: 429, code: 'ACCOUNT_LOCKED' });
    expect(passwords.compare).toHaveBeenCalledTimes(2);

    const lockoutService = new AuthService(
      {
        ...repository,
        findByIdentifier: jest.fn().mockResolvedValue({ ...user, passwordHash: 'stored-hash' }),
        recordLoginFailure: jest.fn().mockResolvedValue({
          failedAttempts: 25,
          lockedUntil: '2026-01-04T10:00:00.000Z',
          lockoutTriggered: true,
        }),
      } as unknown as AuthRepository,
      mailer,
      passwords,
      { hmacSecret: SECRET, bcryptRounds: 12, now: () => now },
      audit as never,
    );
    await expect(lockoutService.login({ identifier: user.email, password: 'bad' }))
      .rejects.toMatchObject({ status: 401 });
    expect(audit.record).toHaveBeenCalledWith(user.id, 'account_locked', undefined);
    expect(sendAccountLocked).toHaveBeenCalledWith(user.email);

    (repository.findByIdentifier as jest.Mock).mockResolvedValueOnce({ ...user, passwordHash: 'stored-hash' });
    (passwords.compare as jest.Mock).mockResolvedValueOnce(true);
    await expect(service.login({ identifier: user.email, password: 'good' }))
      .resolves.toMatchObject({ twoFactorRequired: false });
    expect(clearLoginFailures).toHaveBeenCalledWith(user.id);
  });

  it('sends at most one claim mail within the cooldown when collisions repeat', async () => {
    const { service, repository, mailer } = createService({
      createLocalAccount: jest.fn().mockResolvedValue(null),
      findByEmail: jest.fn().mockResolvedValue({
        id: user.id,
        isVerified: false,
        passwordHash: 'squatter-hash',
      }),
      issueVerification: jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
    });
    const input = { username: 'coder_17', email: 'coder@example.com', password: 'a secure passphrase' };
    await service.signup(input);
    await service.signup(input);
    expect(repository.issueVerification).toHaveBeenCalledTimes(2);
    expect(repository.issueVerification).toHaveBeenLastCalledWith(expect.objectContaining({
      forceNew: false,
      pendingPasswordHash: 'new-hash',
      clearPasswordOnConfirm: true,
    }));
    expect(mailer.sendVerification).toHaveBeenCalledTimes(1);
  });
});
