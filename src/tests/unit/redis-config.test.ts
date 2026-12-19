import { createClient } from 'redis';
import {
  getSharedRedis,
  markSharedRedisFailure,
  REDIS_COMMAND_TIMEOUT_MS,
  REDIS_CONNECT_TIMEOUT_MS,
  REDIS_FAILURE_BACKOFF_MS,
  resetSharedRedisForTests,
  shutdownSharedRedis,
} from '../../config/redis';

jest.mock('redis', () => ({ createClient: jest.fn() }));

const mockedCreateClient = createClient as jest.Mock;

interface FakeRedisClient {
  on: jest.Mock;
  connect: jest.Mock;
  destroy: jest.Mock;
}

function fakeClient(): { client: FakeRedisClient; listeners: Map<string, () => void> } {
  const listeners = new Map<string, () => void>();
  const client: FakeRedisClient = {
    on: jest.fn((event: string, listener: () => void) => {
      listeners.set(event, listener);
      return client;
    }),
    connect: jest.fn(),
    destroy: jest.fn(),
  };
  return { client, listeners };
}

describe('shared Redis config', () => {
  const originalUrl = process.env.REDIS_URL;

  beforeEach(() => {
    resetSharedRedisForTests();
    mockedCreateClient.mockReset();
    delete process.env.REDIS_URL;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetSharedRedisForTests();
    jest.restoreAllMocks();
    jest.useRealTimers();
    if (originalUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalUrl;
    }
  });

  it('returns undefined without creating a client when REDIS_URL is unset', async () => {
    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(mockedCreateClient).not.toHaveBeenCalled();
  });

  it('caches connection failures for the backoff window', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6399';
    const { client, listeners } = fakeClient();
    client.connect.mockRejectedValue(new Error('connection refused'));
    mockedCreateClient.mockReturnValue(client);

    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(client.destroy).toHaveBeenCalledTimes(1);
    expect(mockedCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      url: 'redis://127.0.0.1:6399',
      disableOfflineQueue: true,
      commandOptions: {
        timeout: REDIS_COMMAND_TIMEOUT_MS,
        rejectInFlight: true,
      },
      socket: expect.objectContaining({
        connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        reconnectStrategy: false,
      }),
    }));

    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(mockedCreateClient).toHaveBeenCalledTimes(1);
  });

  it('times out a hanging connect, destroys the client, and retries after backoff', async () => {
    jest.useFakeTimers();
    process.env.REDIS_URL = 'redis://10.255.255.1:6379';
    const { client, listeners } = fakeClient();
    client.connect.mockReturnValue(new Promise(() => undefined));
    mockedCreateClient.mockReturnValue(client);

    const pending = getSharedRedis();
    jest.advanceTimersByTime(REDIS_CONNECT_TIMEOUT_MS);
    await expect(pending).resolves.toBeUndefined();
    expect(client.destroy).toHaveBeenCalledTimes(1);

    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(mockedCreateClient).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(REDIS_FAILURE_BACKOFF_MS);
    const { client: retry } = fakeClient();
    retry.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValue(retry);

    await expect(getSharedRedis()).resolves.toBe(retry);
    expect(mockedCreateClient).toHaveBeenCalledTimes(2);
  });

  it('returns the connected client and destroys it on shutdown', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    const { client } = fakeClient();
    client.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValue(client);

    await expect(getSharedRedis()).resolves.toBe(client);
    await shutdownSharedRedis();
    expect(client.destroy).toHaveBeenCalledTimes(1);
  });

  it('trips the circuit breaker after post-connect failure and handles end events', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    const first = fakeClient();
    first.client.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValueOnce(first.client);

    await expect(getSharedRedis()).resolves.toBe(first.client);
    markSharedRedisFailure();
    expect(first.client.destroy).toHaveBeenCalledTimes(1);
    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(mockedCreateClient).toHaveBeenCalledTimes(1);

    const second = fakeClient();
    second.client.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValueOnce(second.client);
    jest.useFakeTimers();
    jest.advanceTimersByTime(REDIS_FAILURE_BACKOFF_MS);
    await expect(getSharedRedis()).resolves.toBe(second.client);
    second.listeners.get('end')?.();
    expect(second.client.destroy).toHaveBeenCalledTimes(1);
    await expect(getSharedRedis()).resolves.toBeUndefined();
  });
});
