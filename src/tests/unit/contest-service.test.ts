import type { NormalizedProfile, NormalizedRatingChange, NormalizedSubmission } from '../../modules/codeforces/normalizer';
import { ContestCache } from '../../modules/contests/contest-cache';
import { ContestService } from '../../modules/contests/contest.service';
import type { ContestCodeforcesClient } from '../../modules/contests/contest.service';
import type { UserRepository } from '../../modules/users/users.types';

const userId = 'fc2ca7ec-42b7-4e31-b71d-76df5f5272ac';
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
};

function setup() {
  const codeforces = {
    getUserInfo: jest.fn().mockResolvedValue(profile),
    getUserRating: jest.fn().mockResolvedValue([]),
    getUserStatus: jest.fn().mockResolvedValue([]),
    getContestList: jest.fn().mockResolvedValue([]),
  } satisfies jest.Mocked<ContestCodeforcesClient>;
  const users = { findById: jest.fn().mockResolvedValue({ codeforcesHandle: 'tourist' }) };
  const cache = new ContestCache();
  const service = new ContestService(
    codeforces,
    users as unknown as Pick<UserRepository, 'findById'>,
    cache,
  );
  return { service, codeforces, users };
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

  it('falls back to the saved profile handle and rejects when none exists', async () => {
    const { service, codeforces, users } = setup();
    await service.list(userId, { limit: 20 });
    expect(codeforces.getUserInfo).toHaveBeenCalledWith('tourist', expect.anything());

    users.findById.mockResolvedValueOnce({ codeforcesHandle: null });
    await expect(service.list(userId, { limit: 20 }))
      .rejects.toMatchObject({ status: 422, code: 'CODEFORCES_HANDLE_REQUIRED' });
  });

  it('sorts rated contests newest first and paginates with an opaque cursor', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValueOnce([
      { ...ratingChange, contestId: 101, date: new Date(1_700_000_100 * 1000).toISOString() },
      { ...ratingChange, contestId: 102, date: new Date(1_700_000_300 * 1000).toISOString() },
      { ...ratingChange, contestId: 103, date: new Date(1_700_000_300 * 1000).toISOString() },
    ]);

    const first = await service.list(userId, { limit: 2 });
    expect(first.contests.map((contest) => contest.contestId)).toEqual([103, 102]);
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

  it('falls back to rating-update cutoff when contest metadata is unavailable', async () => {
    const { service, codeforces } = setup();
    codeforces.getUserRating.mockResolvedValue([ratingChange]);
    codeforces.getContestList.mockRejectedValue(new Error('metadata unavailable'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const result = await service.list(userId, { limit: 20 });
      expect(result.contests[0]).toMatchObject({ contestId: 1900 });
      const detail = await service.getDetail(userId, 1900, {});
      expect(detail.contest.windowSource).toBe('rating_update_cutoff');
    } finally {
      warn.mockRestore();
    }
  });
});
