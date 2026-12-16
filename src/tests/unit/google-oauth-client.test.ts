import { GoogleOAuthClient } from '../../modules/auth/google-oauth.client';
import type { GoogleOAuthClientPort } from '../../modules/auth/google-oauth.client';

describe('GoogleOAuthClient', () => {
  it('uses OIDC scopes, state, nonce, and an S256 PKCE challenge', async () => {
    const client = createClient();
    const provider = new GoogleOAuthClient(client, 'google-client-id');

    await expect(provider.createPkce()).resolves.toEqual({
      verifier: 'v'.repeat(43),
      challenge: 'c'.repeat(43),
    });
    expect(provider.createAuthorizationUrl({
      state: 'state',
      nonce: 'nonce',
      codeChallenge: 'challenge',
    })).toBe('https://accounts.google.com/authorize');
    expect(client.generateAuthUrl).toHaveBeenCalledWith(expect.objectContaining({
      scope: ['openid', 'email', 'profile'],
      state: 'state',
      nonce: 'nonce',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
    }));
  });

  it('exchanges with the PKCE verifier and verifies the ID-token audience and issuer', async () => {
    const client = createClient();
    const provider = new GoogleOAuthClient(client, 'google-client-id');

    await expect(provider.verifyCode('authorization-code', 'verifier'))
      .resolves.toEqual({
        subject: 'google-subject',
        email: 'coder@example.com',
        emailVerified: true,
        nonce: 'nonce',
      });
    expect(client.getToken).toHaveBeenCalledWith({
      code: 'authorization-code',
      codeVerifier: 'verifier',
    });
    expect(client.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'signed-id-token',
      audience: 'google-client-id',
    });
  });

  it('rejects ID tokens with an untrusted issuer', async () => {
    const client = createClient({ iss: 'https://attacker.example' });
    const provider = new GoogleOAuthClient(client, 'google-client-id');

    await expect(provider.verifyCode('authorization-code', 'verifier')).rejects.toThrow();
  });
});

function createClient(override: Record<string, unknown> = {}) {
  const payload = {
    iss: 'https://accounts.google.com',
    sub: 'google-subject',
    email: 'Coder@Example.com',
    email_verified: true,
    nonce: 'nonce',
    ...override,
  };
  const client: GoogleOAuthClientPort = {
    generateCodeVerifierAsync: jest.fn().mockResolvedValue({
      codeVerifier: 'v'.repeat(43),
      codeChallenge: 'c'.repeat(43),
    }),
    generateAuthUrl: jest.fn().mockReturnValue('https://accounts.google.com/authorize'),
    getToken: jest.fn().mockResolvedValue({ tokens: { id_token: 'signed-id-token' } }),
    verifyIdToken: jest.fn().mockResolvedValue({ getPayload: () => payload }),
  };
  return client;
}
