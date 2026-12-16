import {
  codeforcesRatingChangeSchema,
  codeforcesSubmissionSchema,
} from '../../modules/codeforces/schemas';

describe('Codeforces response schemas', () => {
  it('rejects timestamps that cannot be represented by the report date format', () => {
    const extremeTimestamp = Number.MAX_SAFE_INTEGER;
    const ratingChange = codeforcesRatingChangeSchema.safeParse({
      contestId: 1,
      contestName: 'Round 1',
      oldRating: 0,
      newRating: 1,
      ratingUpdateTimeSeconds: extremeTimestamp,
    });
    const submission = codeforcesSubmissionSchema.safeParse({
      id: 1,
      creationTimeSeconds: extremeTimestamp,
      problem: { contestId: 1, index: 'A' },
    });

    expect(ratingChange.success).toBe(false);
    expect(submission.success).toBe(false);
  });
});
