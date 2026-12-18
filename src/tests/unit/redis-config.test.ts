import { createClient } from 'redis';
import {
  getSharedRedis,
  REDIS_CONNECT_TIMEOUT_MS,
  REDIS_FAILURE_BACKOFF_MS,
  resetSharedRedisForTests,
  shutdownSharedRedis,
} from '../../config/redis';

jest.mock('redis', () => ({ createClient: jest.fn() }));

const mockedCreateClient = createClient as jest.Mock;

function fakeClient() {
  const client = {
    on: jest.fn(),
    connect: jest.fn(),
    destroy: jest.fn(),
  };
  client.on.mockReturnValue(client);
  return client;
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
    const client = fakeClient();
    client.connect.mockRejectedValue(new Error('connection refused'));
    mockedCreateClient.mockReturnValue(client);

    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(client.destroy).toHaveBeenCalledTimes(1);
    expect(mockedCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      url: 'redis://127.0.0.1:6399',
      disableOfflineQueue: true,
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
    const client = fakeClient();
    client.connect.mockReturnValue(new Promise(() => undefined));
    mockedCreateClient.mockReturnValue(client);

    const pending = getSharedRedis();
    jest.advanceTimersByTime(REDIS_CONNECT_TIMEOUT_MS);
    await expect(pending).resolves.toBeUndefined();
    expect(client.destroy).toHaveBeenCalledTimes(1);

    await expect(getSharedRedis()).resolves.toBeUndefined();
    expect(mockedCreateClient).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(REDIS_FAILURE_BACKOFF_MS);
    const retry = fakeClient();
    retry.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValue(retry);

    await expect(getSharedRedis()).resolves.toBe(retry);
    expect(mockedCreateClient).toHaveBeenCalledTimes(2);
  });

  it('returns the connected client and destroys it on shutdown', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    const client = fakeClient();
    client.connect.mockResolvedValue(undefined);
    mockedCreateClient.mockReturnValue(client);

    await expect(getSharedRedis()).resolves.toBe(client);
    await shutdownSharedRedis();
    expect(client.destroy).toHaveBeenCalledTimes(1);
  });
});
