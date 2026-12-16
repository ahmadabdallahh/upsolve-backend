import { normalizeProfile, normalizeRatingChange } from '../../modules/codeforces/normalizer';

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
      oldRating: 1500,
      newRating: 1580,
      ratingUpdateTimeSeconds: 1_767_225_600,
    })).toEqual({
      contestId: 1234,
      contestName: 'Round #1234',
      date: new Date(1_767_225_600 * 1000).toISOString(),
      ratingBefore: 1500,
      ratingAfter: 1580,
      change: 80,
    });
  });
});
