import { GoogleOAuthService } from '../../modules/auth/google-oauth.service';
import type {
  GoogleIdentityProvider,
  GoogleOAuthRepository,
  GoogleSessionState,
} from '../../modules/auth/google-oauth.types';
import type { UserAccount } from '../../modules/auth/auth.types';

const user: UserAccount = {
  id: 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac',
  username: 'coder_17',
  email: 'coder@example.com',
  role: 'user',
  codeforcesHandle: null,
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-03T10:15:00.000Z',
};

function createOAuthService(repositoryOverrides: Partial<GoogleOAuthRepository> = {}) {
  const repository: GoogleOAuthRepository = {
    findUserByGoogleSubject: jest.fn().mockResolvedValue(null),
    findUserByEmail: jest.fn().mockResolvedValue(null),
    findUserById: jest.fn().mockResolvedValue(user),
    hasGoogleAccount: jest.fn().mockResolvedValue(false),
    createGoogleAccount: jest.fn().mockResolvedValue(user),
    linkGoogleAccount: jest.fn().mockResolvedValue(undefined),
    ...repositoryOverrides,
  };
  const provider: GoogleIdentityProvider = {
    createPkce: jest.fn().mockResolvedValue({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43) }),
    createAuthorizationUrl: jest.fn().mockReturnValue('https://accounts.google.com/o/oauth2/v2/auth'),
    verifyCode: jest.fn().mockResolvedValue({
      subject: 'google-subject-1',
      email: user.email,
      emailVerified: true,
      nonce: 'validated-nonce',
    }),
  };
  return {
    service: new GoogleOAuthService(repository, provider, {
      clientId: 'client-id',
      now: () => 1_800_000_000_000,
    }),
    repository,
    provider,
  };
}

describe('GoogleOAuthService', () => {
  it('creates one-time state and nonce with a PKCE challenge for login', async () => {
    const { service, provider } = createOAuthService();
    const result = await service.begin('login');

    expect(result.state.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.state.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.state.mode).toBe('login');
    expect(provider.createAuthorizationUrl).toHaveBeenCalledWith(expect.objectContaining({
      state: result.state.state,
      nonce: result.state.nonce,
      codeChallenge: 'c'.repeat(43),
    }));
  });

  it('rejects missing, mismatched, and expired state before exchanging a code', async () => {
    const { service, provider } = createOAuthService();
    const state: GoogleSessionState = {
      state: 'stored-state',
      nonce: 'stored-nonce',
      codeVerifier: 'v'.repeat(43),
      mode: 'login',
      createdAt: 1,
    };

    await expect(service.complete({ state: 'wrong', code: 'code' }, state))
      .rejects.toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    await expect(service.complete({ state: 'stored-state', code: 'code' }, state))
      .rejects.toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(provider.verifyCode).not.toHaveBeenCalled();
  });

  it('creates a verified account for a new Google identity without storing provider tokens', async () => {
    const { service, repository } = createOAuthService();
    const state: GoogleSessionState = {
      state: 'state',
      nonce: 'validated-nonce',
      codeVerifier: 'v'.repeat(43),
      mode: 'login',
      createdAt: 1_800_000_000_000,
    };
    const result = await service.complete({ state: 'state', code: 'authorization-code' }, state);

    expect(result).toEqual({ type: 'login', user });
    expect(repository.createGoogleAccount).toHaveBeenCalledWith(expect.objectContaining({
      email: user.email,
      providerSubject: 'google-subject-1',
    }));
    expect(repository.createGoogleAccount).not.toHaveBeenCalledWith(expect.objectContaining({
      accessToken: expect.anything(),
      refreshToken: expect.anything(),
    }));
  });

  it('does not silently link a Google identity to an existing email account', async () => {
    const { service } = createOAuthService({
      findUserByEmail: jest.fn().mockResolvedValue(user),
    });
    const state = validState('login');

    await expect(service.complete({ state: 'state', code: 'code' }, state))
      .resolves.toEqual({ type: 'account_link_required' });
  });

  it('links only the verified matching email to the authenticated user', async () => {
    const { service, repository, provider } = createOAuthService();
    const state = validState('link');
    provider.verifyCode = jest.fn().mockResolvedValue({
      subject: 'google-subject-1',
      email: user.email,
      emailVerified: true,
      nonce: state.nonce,
    });

    await expect(service.complete({ state: 'state', code: 'code' }, state, user.id))
      .resolves.toEqual({ type: 'linked', user });
    expect(repository.linkGoogleAccount).toHaveBeenCalledWith(user.id, 'google-subject-1', user.email);

    const mismatched = createOAuthService();
    mismatched.provider.verifyCode = jest.fn().mockResolvedValue({
      subject: 'google-subject-2',
      email: 'other@example.com',
      emailVerified: true,
      nonce: state.nonce,
    });
    await expect(mismatched.service.complete({ state: 'state', code: 'code' }, state, user.id))
      .rejects.toMatchObject({ status: 403, code: 'OAUTH_EMAIL_MISMATCH' });
  });

  it('rejects starting a link when the account already has Google connected', async () => {
    const { service, provider } = createOAuthService({
      hasGoogleAccount: jest.fn().mockResolvedValue(true),
    });

    await expect(service.begin('link', user.id))
      .rejects.toMatchObject({ status: 409, code: 'OAUTH_ACCOUNT_ALREADY_LINKED' });
    expect(provider.createPkce).not.toHaveBeenCalled();
  });

  it('reactivates only Google-only deactivated accounts on Google login', async () => {
    const deactivated = { ...user, deactivatedAt: '2026-01-04T10:15:00.000Z' };
    const localLinked = createOAuthService({
      findUserByGoogleSubject: jest.fn().mockResolvedValue({ ...deactivated, hasLocalPassword: true }),
      reactivateGoogleUser: jest.fn().mockResolvedValue(true),
    });
    await expect(localLinked.service.complete({ state: 'state', code: 'code' }, validState('login')))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DEACTIVATED' });
    expect(localLinked.repository.reactivateGoogleUser).not.toHaveBeenCalled();

    const googleOnly = createOAuthService({
      findUserByGoogleSubject: jest.fn().mockResolvedValue({ ...deactivated, hasLocalPassword: false }),
      reactivateGoogleUser: jest.fn().mockResolvedValue(true),
    });
    const result = await googleOnly.service.complete({ state: 'state', code: 'code' }, validState('login'));
    expect(result).toMatchObject({ type: 'login', reactivated: true });
    expect(googleOnly.repository.reactivateGoogleUser).toHaveBeenCalledWith(user.id);
  });

  it('keeps admin-deactivated Google-only accounts deactivated on Google login', async () => {
    const deactivated = { ...user, deactivatedAt: '2026-01-04T10:15:00.000Z' };
    const { service, repository } = createOAuthService({
      findUserByGoogleSubject: jest.fn().mockResolvedValue({ ...deactivated, hasLocalPassword: false }),
      reactivateGoogleUser: jest.fn().mockResolvedValue(false),
    });

    await expect(service.complete({ state: 'state', code: 'code' }, validState('login')))
      .rejects.toMatchObject({ status: 403, code: 'ACCOUNT_DEACTIVATED' });
    expect(repository.reactivateGoogleUser).toHaveBeenCalledWith(user.id);
  });
});

function validState(mode: 'login' | 'link'): GoogleSessionState {
  return {
    state: 'state',
    nonce: 'validated-nonce',
    codeVerifier: 'v'.repeat(43),
    mode,
    createdAt: 1_800_000_000_000,
  };
}
