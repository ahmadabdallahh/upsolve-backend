import { Agent } from 'undici';
import { isProduction } from '../../utils/safe-fetch';
import {
  createPinnedDispatcher,
  createPinnedLookup,
  isPrivateIp,
  safeFetch,
  SafeFetchValidationError,
} from '../../utils/safe-fetch';

const PUBLIC_V4 = { address: '93.184.216.34', family: 4 };
const PUBLIC_V6 = { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 };

describe('pinned safe fetch', () => {
  it('pins lookup results to the validated addresses and respects family selection', () => {
    const lookup = createPinnedLookup([PUBLIC_V4, PUBLIC_V6]);
    const all = jest.fn();
    lookup('custom.example', { all: true }, all);
    expect(all).toHaveBeenCalledWith(null, [PUBLIC_V4, PUBLIC_V6]);

    const v6 = jest.fn();
    lookup('custom.example', { all: false, family: 6 }, v6);
    expect(v6).toHaveBeenCalledWith(null, PUBLIC_V6.address, 6);

    const v4 = jest.fn();
    lookup('custom.example', { all: false, family: 4 }, v4);
    expect(v4).toHaveBeenCalledWith(null, PUBLIC_V4.address, 4);
  });

  it('creates a pinned undici dispatcher for the validated addresses', () => {
    expect(createPinnedDispatcher([PUBLIC_V4])).toBeInstanceOf(Agent);
    expect(() => createPinnedDispatcher([])).toThrow(SafeFetchValidationError);
  });

  it('validates public HTTPS and passes the pinned dispatcher in production', async () => {
    const fetchImpl = jest.fn(async () => new Response('ok', { status: 200 }));
    const resolveHost = jest.fn(async () => [PUBLIC_V4]);

    const response = await safeFetch(
      'https://custom.example/v1/models',
      { method: 'GET', redirect: 'manual' },
      { production: true, fetchImpl: fetchImpl as unknown as typeof fetch, resolveHost },
    );

    expect(response.status).toBe(200);
    expect(resolveHost).toHaveBeenCalledWith('custom.example');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = (fetchImpl.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(init.dispatcher).toBeInstanceOf(Agent);
    expect(init.redirect).toBe('manual');
  });

  it('rejects private IPv4 and IPv6 addresses before connecting in production', async () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '::1', 'fe80::1', 'fc00::1', '::ffff:10.0.0.1', '64:ff9b::127.0.0.1']) {
      expect(isPrivateIp(address)).toBe(true);
      const fetchImpl = jest.fn();
      await expect(safeFetch(
        'https://custom.example/v1',
        {},
        {
          production: true,
          fetchImpl: fetchImpl as unknown as typeof fetch,
          resolveHost: async () => [{ address, family: address.includes(':') ? 6 : 4 }],
        },
      )).rejects.toBeInstanceOf(SafeFetchValidationError);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it('rejects non-HTTPS URLs in production', async () => {
    const fetchImpl = jest.fn();
    await expect(safeFetch(
      'http://custom.example/v1',
      {},
      { production: true, fetchImpl: fetchImpl as unknown as typeof fetch, resolveHost: async () => [PUBLIC_V4] },
    )).rejects.toBeInstanceOf(SafeFetchValidationError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps resolution failures to a validation error in production', async () => {
    await expect(safeFetch(
      'https://custom.example/v1',
      {},
      {
        production: true,
        fetchImpl: jest.fn() as unknown as typeof fetch,
        resolveHost: async () => { throw new Error('dns down'); },
      },
    )).rejects.toBeInstanceOf(SafeFetchValidationError);
  });

  it('uses the injected fetcher without DNS pinning outside production', async () => {
    const fetchImpl = jest.fn(async () => new Response('ok', { status: 200 }));
    const resolveHost = jest.fn();
    await safeFetch('http://localhost:9000/v1', {}, {
      production: false,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      resolveHost,
    });
    expect(resolveHost).not.toHaveBeenCalled();
    const init = (fetchImpl.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(init.dispatcher).toBeUndefined();
  });

  it('treats Vercel production as production even under NODE_ENV=development', () => {
    const originalNodeEnv = process.env.NODE_ENV;
    const originalVercelEnv = process.env.VERCEL_ENV;
    process.env.NODE_ENV = 'development';
    process.env.VERCEL_ENV = 'production';
    try {
      expect(isProduction()).toBe(true);
    } finally {
      if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnv;
      if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = originalVercelEnv;
    }
  });
});
