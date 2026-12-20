import { CodeforcesError } from '../../utils/application-error';
import type {
  NormalizedIcpcContest,
  NormalizedProfile,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';
import { ContestCache, ICPC_CONTEST_CACHE_TTL_MS } from '../../modules/contests/contest-cache';
import {
  CONTEST_MAX_SUBMISSION_PAGES,
  ContestService,
  ICPC_CONTESTS_MAX,
} from '../../modules/contests/contest.service';
import type { ContestCodeforcesClient } from '../../modules/contests/contest.service';
import type { UserRepository } from '../../modules/users/users.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
const user = {
  id: userId,
  username: 'tourist',
  email: 'tourist@example.com',
  role: 'user' as const,
  codeforcesHandle: 'tourist',
  isVerified: true,
  twoFactorEnabled: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const profile: NormalizedProfile = {
  handle: 'tourist',
  rank: 'legendary grandmaster',
  maxRank: 'legendary grandmaster',
  rating: 3500,
  maxRating: 4000,
  contribution: 10,
  friendOfCount: 0,
  registrationTimeSeconds: 1_600_000_000,
};
const ratingChange: NormalizedRatingChange = {
  contestId: 1900,
  contestName: 'Round 1900',
  date: new Date(1_700_010_800 * 1000).toISOString(),
  ratingUpdateTimeSeconds: 1_700_010_800,
  ratingBefore: 1600,
  ratingAfter: 1550,
  change: -50,
  rank: 120,
};
const submission: NormalizedSubmission = {
  id: 1,
  creationTimeSeconds: 1_700_000_100,
  contestId: 1900,
  problemIndex: 'A',
  problemIdentity: '1900:A',
  rating: 1500,
  tags: ['dp'],
  verdict: 'failed',
  language: 'GNU C++20',
  participantType: null,
};

function setup(cache = new ContestCache()) {
  const codeforces = {
    getUserInfo: jest.fn().mockResolvedValue(profile),
    getUserRating: jest.fn().mockResolvedValue([]),
    getUserStatus: jest.fn().mockResolvedValue([]),
    getContestList: jest.fn().mockResolvedValue([]),
    getIcpcContestList: jest.fn().mockResolvedValue([]),
  } satisfies jest.Mocked<ContestCodeforcesClient>;
  const users: jest.Mocked<Pick<UserRepository, 'findById'>> = {
    findById: jest.fn().mockResolvedValue(user),
  };
  const service = new ContestService(codeforces, users, cache);
  return { service, codeforces, users, cache };
}

describe('ContestService', () => {
  it('uses an optional handle override without reading the profile', async () => {
    const { service, codeforces, users } = setup();
    codeforces.getUserInfo.mockResolvedValue({ ...profile, handle: 'Other' });

    const result = await service.list(userId, { handle: 'other', limit: 20 });

    expect(result.handle).toBe('Other');
    expect(users.findById).not.toHaveBeenCalled();
    expect(codeforces.getUserInfo).toHaveBeenCalledWith('other', expect.anything());
  });

  it('caps submission pagination when loading a handle for contests', async () => {
    const { service, codeforces } = setup();
    await service.list(userId, { handle: 'other', limit: 20 });
    expect(codeforces.getUserStatus).toHaveBeenCalledWith('other', expect.anything(), {
      maxPages: CONTEST_MAX_SUBMISSION_PAGES,
    });
  });

  it('falls back to the saved profile handle and rejects when none exists', async () => {
    const { service, codeforces, users } = setup();
    await service.list(userId, { limit: 20 });
    expect(codeforces.getUserInfo).toHaveBeenCalledWith('tourist', expect.anything());

    users.findById.mockResolvedValueOnce({ ...user, codeforcesHandle: null });
    await expect(service.list(userId, { limit: 20 }))
      .rejects.toMatchObject({ status: 422, code: 'CODEFORCES_HANDLE_REQUIRED' });
  });

  it('sorts rated contests newest first and paginates with an opaque cursor', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValueOnce([
      { ...ratingChange, contestId: 101, date: new Date(1_700_000_100 * 1000).toISOString(), ratingUpdateTimeSeconds: 1_700_000_100 },
      { ...ratingChange, contestId: 102, date: new Date(1_700_000_300 * 1000).toISOString(), ratingUpdateTimeSeconds: 1_700_000_300 },
      { ...ratingChange, contestId: 103, date: new Date(1_700_000_300 * 1000).toISOString(), ratingUpdateTimeSeconds: 1_700_000_300 },
    ]);

    const first = await service.list(userId, { limit: 2 });
    expect(first.contests.map((contest) => contest.contestId)).toEqual([103, 102]);
    expect(first.contests[0]).toMatchObject({ windowSource: 'rating_update_cutoff' });
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await service.list(userId, { limit: 2, cursor: first.nextCursor ?? undefined });
    expect(second.contests.map((contest) => contest.contestId)).toEqual([101]);
    expect(second.nextCursor).toBeNull();
    expect(codeforces.getUserRating).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed cursors before loading Codeforces data', async () => {
    const { service, codeforces, users } = setup();

    await expect(service.list(userId, { limit: 20, cursor: 'not-a-cursor' }))
      .rejects.toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
    expect(users.findById).not.toHaveBeenCalled();
    expect(codeforces.getUserInfo).not.toHaveBeenCalled();
  });

  it('returns contest detail and maps unknown contest ids to 404', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    codeforces.getUserStatus.mockResolvedValue([submission]);
    codeforces.getContestList.mockResolvedValue([{
      contestId: 1900,
      startTimeSeconds: 1_700_000_000,
      durationSeconds: 7200,
    }]);

    const result = await service.getDetail(userId, 1900, {});
    expect(result).toMatchObject({
      handle: 'tourist',
      contest: {
        contestId: 1900,
        windowSource: 'contest_metadata',
        summary: { attemptedProblems: 1, missedOpportunityCount: 1, highPriorityMissedCount: 1 },
      },
    });
    await expect(service.getDetail(userId, 9999, {}))
      .rejects.toMatchObject({ status: 404, code: 'CONTEST_NOT_FOUND' });
  });

  it('accepts exact duplicate submission ids across the history', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    codeforces.getUserStatus.mockResolvedValue([submission, { ...submission }]);

    const result = await service.list(userId, { limit: 20 });

    expect(result.contests[0]).toMatchObject({ contestId: 1900, submissionCount: 1 });
  });

  it('rejects same-contest conflicting submission ids with 502', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserStatus.mockResolvedValue([
      submission,
      { ...submission, verdict: 'accepted', creationTimeSeconds: 1_700_000_200 },
    ]);

    await expect(service.list(userId, { limit: 20 })).rejects.toMatchObject({
      status: 502,
      code: 'CONFLICTING_SUBMISSION_ID',
      message: 'Codeforces returned conflicting submission ids.',
    });
  });

  it('rejects cross-contest conflicting submission ids before grouping', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserStatus.mockResolvedValue([
      submission,
      { ...submission, contestId: 1901, problemIdentity: '1901:A' },
    ]);

    await expect(service.list(userId, { limit: 20 })).rejects.toMatchObject({
      status: 502,
      code: 'CONFLICTING_SUBMISSION_ID',
      message: 'Codeforces returned conflicting submission ids.',
    });
  });

  it('falls back to rating-update cutoff when contest metadata is unavailable', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    codeforces.getContestList.mockRejectedValue(new CodeforcesError('CODEFORCES_UNAVAILABLE'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const result = await service.list(userId, { limit: 20 });
      expect(result.contests[0]).toMatchObject({
        contestId: 1900,
        windowSource: 'rating_update_cutoff',
      });
      const detail = await service.getDetail(userId, 1900, {});
      expect(detail.contest.windowSource).toBe('rating_update_cutoff');
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('reuses expired last-known-good metadata when Codeforces metadata fails', async () => {
    let now = 0;
    const cache = new ContestCache({ ttlMs: 100, now: () => now });
    const { service, codeforces } = setup(cache);
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    codeforces.getContestList.mockResolvedValueOnce([{
      contestId: 1900,
      startTimeSeconds: 1_700_000_000,
      durationSeconds: 7200,
    }]);

    const first = await service.getDetail(userId, 1900, {});
    expect(first.contest.windowSource).toBe('contest_metadata');

    now = 100;
    codeforces.getContestList.mockRejectedValueOnce(new CodeforcesError('CODEFORCES_UNAVAILABLE'));
    const second = await service.getDetail(userId, 1900, {});

    expect(second.contest.windowSource).toBe('contest_metadata');
    expect(codeforces.getContestList).toHaveBeenCalledTimes(2);
  });

  it('rethrows malformed metadata responses and non-Codeforces errors', async () => {
    const cache = new ContestCache({ failureBackoffMs: 0 });
    const { service, codeforces } = setup(cache);
    codeforces.getContestList.mockRejectedValueOnce(new CodeforcesError('CODEFORCES_INVALID_RESPONSE'));

    await expect(service.list(userId, { limit: 20 })).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_INVALID_RESPONSE',
    });

    codeforces.getContestList.mockRejectedValueOnce(new Error('metadata bug'));

    await expect(service.list(userId, { limit: 20 })).rejects.toThrow('metadata bug');
  });

  it('maps internal handle history timeout to 504', async () => {
    const timeout = new AbortController();
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal);
    const { service, codeforces } = setup();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    codeforces.getUserInfo.mockImplementationOnce((_handle, signal) => new Promise((_resolve, reject) => {
      started();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));

    try {
      const pending = service.list(userId, { handle: 'tourist', limit: 20 });
      await startedPromise;
      timeout.abort(new Error('Timed out.'));

      await expect(pending).rejects.toMatchObject({
        status: 504,
        code: 'CODEFORCES_TIMEOUT',
        message: 'Codeforces history load timed out.',
      });
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('treats metadata timeout as unavailable and falls back to rating cutoff', async () => {
    const handleTimeout = new AbortController();
    const metadataTimeout = new AbortController();
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(handleTimeout.signal)
      .mockReturnValueOnce(metadataTimeout.signal);
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    codeforces.getContestList.mockImplementationOnce((signal) => new Promise((_resolve, reject) => {
      started();
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const pending = service.list(userId, { handle: 'tourist', limit: 20 });
      await startedPromise;
      metadataTimeout.abort(new Error('Metadata timed out.'));

      const result = await pending;
      expect(result.contests[0]).toMatchObject({
        contestId: 1900,
        windowSource: 'rating_update_cutoff',
      });
    } finally {
      timeoutSpy.mockRestore();
      warn.mockRestore();
    }
  });

  it('propagates caller abort without aborting the shared loader for other waiters', async () => {
    const { service, codeforces } = setup();
    let resolveProfile!: (value: NormalizedProfile) => void;
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const signals: AbortSignal[] = [];
    codeforces.getUserInfo.mockImplementationOnce((_handle, signal) => {
      signals.push(signal);
      started();
      return new Promise<NormalizedProfile>((resolve) => { resolveProfile = resolve; });
    });
    const firstController = new AbortController();
    const reason = new Error('Client disconnected.');

    const first = service.list(userId, { handle: 'tourist', limit: 20 }, firstController.signal);
    await startedPromise;
    firstController.abort(reason);
    await expect(first).rejects.toBe(reason);
    expect(signals[0]?.aborted).toBe(false);

    const second = service.list(userId, { handle: 'tourist', limit: 20 });
    resolveProfile(profile);

    await expect(second).resolves.toMatchObject({ handle: 'tourist' });
    expect(codeforces.getUserInfo).toHaveBeenCalledTimes(1);
  });

  it('sorts and caps ICPC contests, caches single-flight, and expires after one hour', async () => {
    let now = 0;
    const cache = new ContestCache({ now: () => now });
    const { service, codeforces } = setup(cache);
    const contests = Array.from({ length: 55 }, (_, index) => icpcContest(
      100 + index,
      index === 0 ? null : 1_000 + index,
    ));
    let resolveLoader!: (value: NormalizedIcpcContest[]) => void;
    codeforces.getIcpcContestList?.mockImplementationOnce(() => new Promise((resolve) => {
      resolveLoader = resolve;
    }));

    const first = service.listIcpcContests();
    const second = service.listIcpcContests();
    resolveLoader(contests);
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(codeforces.getIcpcContestList).toHaveBeenCalledTimes(1);
    expect(firstResult).toBe(secondResult);
    expect(firstResult).toHaveLength(ICPC_CONTESTS_MAX);
    expect(firstResult[0]?.contestId).toBe(154);
    expect(firstResult.at(-1)?.contestId).toBe(105);

    now = ICPC_CONTEST_CACHE_TTL_MS - 1;
    await service.listIcpcContests();
    expect(codeforces.getIcpcContestList).toHaveBeenCalledTimes(1);

    now = ICPC_CONTEST_CACHE_TTL_MS;
    codeforces.getIcpcContestList?.mockResolvedValueOnce([icpcContest(200, 2_000)]);
    await expect(service.listIcpcContests()).resolves.toEqual([icpcContest(200, 2_000)]);
    expect(codeforces.getIcpcContestList).toHaveBeenCalledTimes(2);
  });

  it('backs off ICPC contest failures and retries after the backoff window', async () => {
    let now = 0;
    const cache = new ContestCache({ failureBackoffMs: 50, now: () => now });
    const { service, codeforces } = setup(cache);
    codeforces.getIcpcContestList?.mockRejectedValueOnce(new CodeforcesError('CODEFORCES_UNAVAILABLE'));

    await expect(service.listIcpcContests()).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_UNAVAILABLE',
    });
    await expect(service.listIcpcContests()).rejects.toMatchObject({
      status: 502,
      code: 'CODEFORCES_UNAVAILABLE',
    });
    expect(codeforces.getIcpcContestList).toHaveBeenCalledTimes(1);

    now = 50;
    codeforces.getIcpcContestList?.mockResolvedValueOnce([icpcContest(300, 3_000)]);
    await expect(service.listIcpcContests()).resolves.toEqual([icpcContest(300, 3_000)]);
    expect(codeforces.getIcpcContestList).toHaveBeenCalledTimes(2);
  });
});

function icpcContest(contestId: number, startTimeSeconds: number | null): NormalizedIcpcContest {
  return {
    contestId,
    name: `ICPC Gym ${contestId}`,
    phase: 'FINISHED',
    startTimeSeconds,
    durationSeconds: 18_000,
    url: `https://codeforces.com/gym/${contestId}`,
  };
}
