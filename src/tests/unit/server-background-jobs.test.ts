process.env.VERCEL = '1';

jest.mock('../../config/database', () => ({
  pool: {
    query: jest.fn(async () => ({ rows: [], rowCount: 0 })),
    end: jest.fn(async () => undefined),
  },
}));
jest.mock('../../modules/mail/outbox-mail.service', () => ({
  OutboxMailService: class OutboxMailService {},
  processMailOutbox: jest.fn(async () => 0),
}));
jest.mock('../../modules/ops/cleanup', () => ({
  cleanupIfDue: jest.fn(async () => undefined),
}));
jest.mock('../../modules/training/training.digest', () => ({
  enqueueWeeklyTrainingDigests: jest.fn(async () => 0),
  enqueueWeeklyTrainingDigestsIfDue: jest.fn(async () => 0),
}));

import { cleanupIfDue } from '../../modules/ops/cleanup';
import { enqueueWeeklyTrainingDigestsIfDue } from '../../modules/training/training.digest';
import {
  registerBackgroundJobs,
  resetBackgroundJobGuardsForTests,
} from '../../server';

const cleanupMock = cleanupIfDue as jest.Mock;
const digestMock = enqueueWeeklyTrainingDigestsIfDue as jest.Mock;

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

describe('server background job guards', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    resetBackgroundJobGuardsForTests();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('keeps a periodic loop single-flight while the previous run is still pending', async () => {
    let releaseCleanup!: () => void;
    let releaseDigest!: () => void;
    const pendingCleanup = new Promise<undefined>((resolve) => {
      releaseCleanup = () => resolve(undefined);
    });
    const pendingDigest = new Promise<undefined>((resolve) => {
      releaseDigest = () => resolve(undefined);
    });
    cleanupMock.mockReturnValueOnce(pendingCleanup);
    digestMock.mockReturnValueOnce(pendingDigest);
    registerBackgroundJobs();
    await flush();
    expect(cleanupMock).toHaveBeenCalledTimes(1);
    expect(digestMock).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60 * 60_000);
    await flush();
    expect(cleanupMock).toHaveBeenCalledTimes(1);
    expect(digestMock).toHaveBeenCalledTimes(1);

    releaseCleanup();
    releaseDigest();
    await flush();
    jest.advanceTimersByTime(60 * 60_000);
    await flush();
    expect(cleanupMock).toHaveBeenCalledTimes(2);
    expect(digestMock).toHaveBeenCalledTimes(2);
  });
});
