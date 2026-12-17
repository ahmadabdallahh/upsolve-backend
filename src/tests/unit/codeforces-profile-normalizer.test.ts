import { normalizeContestMetadata, normalizeProfile, normalizeRatingChange } from '../../modules/codeforces/normalizer';

describe('normalizeProfile', () => {
  it('represents fields unavailable for an unrated account as null', () => {
    expect(normalizeProfile({ handle: 'newbie' })).toEqual({
      handle: 'newbie',
      rank: null,
      maxRank: null,
      rating: null,
      maxRating: null,
      contribution: null,
      friendOfCount: null,
      registrationTimeSeconds: null,
    });
  });
});

describe('normalizeRatingChange', () => {
  it('derives an ISO date and signed rating change from the Codeforces response', () => {
    expect(normalizeRatingChange({
      contestId: 1234,
      contestName: 'Round #1234',
      rank: 42,
      oldRating: 1500,
      newRating: 1580,
      ratingUpdateTimeSeconds: 1_767_225_600,
    })).toEqual({
      contestId: 1234,
      contestName: 'Round #1234',
      date: new Date(1_767_225_600 * 1000).toISOString(),
      ratingUpdateTimeSeconds: 1_767_225_600,
      ratingBefore: 1500,
      ratingAfter: 1580,
      change: 80,
      rank: 42,
    });
  });

  it('normalizes contest metadata with optional start time', () => {
    expect(normalizeContestMetadata({
      id: 1234,
      name: 'Round #1234',
      durationSeconds: 7200,
      startTimeSeconds: 1_767_225_600,
      type: 'CF',
    })).toEqual({
      contestId: 1234,
      startTimeSeconds: 1_767_225_600,
      durationSeconds: 7200,
    });
    expect(normalizeContestMetadata({
      id: 1235,
      name: 'Round #1235',
      durationSeconds: 7200,
    })).toEqual({
      contestId: 1235,
      startTimeSeconds: null,
      durationSeconds: 7200,
    });
  });
});
