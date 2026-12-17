import type {
  NormalizedContestMetadata,
  NormalizedRatingChange,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';
import { analyzeContest, toContestListItem } from '../../modules/contests/contest.analysis';

const contestId = 1900;
const start = 1_700_000_000;
const duration = 7_200;
const end = start + duration;
const update = end + 3_600;
const ratingChange: NormalizedRatingChange = {
  contestId,
  contestName: 'Codeforces Round 1900',
  date: new Date(update * 1000).toISOString(),
  ratingUpdateTimeSeconds: update,
  ratingBefore: 1600,
  ratingAfter: 1550,
  change: -50,
  rank: 120,
};
const metadata: NormalizedContestMetadata = {
  contestId,
  startTimeSeconds: start,
  durationSeconds: duration,
};

function submission(
  id: number,
  problemIndex: string,
  creationTimeSeconds: number,
  verdict: NormalizedSubmission['verdict'],
  options: {
    contestId?: number;
    rating?: number | null;
    tags?: string[];
    participantType?: string | null;
  } = {},
): NormalizedSubmission {
  const submissionContestId = options.contestId ?? contestId;
  return {
    id,
    creationTimeSeconds,
    contestId: submissionContestId,
    problemIndex,
    problemIdentity: `${submissionContestId}:${problemIndex}`,
    rating: options.rating ?? null,
    tags: options.tags ?? [],
    verdict,
    language: 'GNU C++20',
    participantType: options.participantType ?? null,
  };
}

describe('analyzeContest', () => {
  it('classifies in-contest solves, upsolves, and missed opportunities with priorities', () => {
    const submissions = [
      submission(1, 'A', start + 100, 'failed', { rating: 1200, tags: ['dp'] }),
      submission(2, 'A', start + 500, 'accepted', { rating: 1200, tags: ['dp'] }),
      submission(3, 'B', start + 600, 'failed', { rating: 1500, tags: ['graphs'] }),
      submission(4, 'B', end + 1_000, 'accepted', { rating: 1500, tags: ['graphs'] }),
      submission(5, 'C', start + 700, 'failed', { rating: 1800 }),
      submission(6, 'C', start + 900, 'failed', { rating: 1800 }),
      submission(7, 'D', end + 2_000, 'accepted', { rating: 1300 }),
      submission(8, 'A', start + 200, 'failed', { contestId: 1901 }),
    ];

    const analysis = analyzeContest({ ratingChange, submissions, metadata });

    expect(analysis).toMatchObject({
      contestId,
      contestName: 'Codeforces Round 1900',
      ratingChange: -50,
      rank: 120,
      startAt: new Date(start * 1000).toISOString(),
      durationSeconds: duration,
      windowSource: 'contest_metadata',
      summary: {
        attemptedProblems: 3,
        solvedProblems: 1,
        missedOpportunityCount: 2,
        highPriorityMissedCount: 1,
        mediumPriorityMissedCount: 1,
        upsolvedProblems: 1,
        stillUnsolvedProblems: 1,
        submissionCount: 5,
        failedSubmissionCount: 4,
        acceptanceRate: 1 / 5,
        solveRate: 1 / 3,
        averageSolveDurationSeconds: 400,
        medianSolveDurationSeconds: 400,
      },
    });
    expect(analysis.problems.map((problem) => problem.problemIndex)).toEqual(['A', 'B', 'C']);
    expect(analysis.problems[0]).toMatchObject({
      problemIndex: 'A',
      status: 'solved_in_contest',
      solvedInContest: true,
      missedOpportunity: false,
      priority: null,
      wrongAttempts: 1,
      verdictCounts: { accepted: 1, failed: 1, unjudged: 0 },
      solveDurationSeconds: 400,
    });
    expect(analysis.problems[1]).toMatchObject({
      problemIndex: 'B',
      status: 'upsolved',
      solvedInContest: false,
      missedOpportunity: true,
      priority: 'high',
      wrongAttempts: 1,
      verdictCounts: { accepted: 1, failed: 1, unjudged: 0 },
      solveDurationSeconds: null,
    });
    expect(analysis.problems[1]?.lastAttemptAt).toBe(new Date((end + 1_000) * 1000).toISOString());
    expect(analysis.problems[2]).toMatchObject({
      problemIndex: 'C',
      status: 'unsolved',
      missedOpportunity: true,
      priority: 'medium',
      wrongAttempts: 2,
      firstAcceptedAt: null,
    });
    expect(analysis.missedOpportunities).toEqual([
      expect.objectContaining({ problemIndex: 'B', priority: 'high', upsolved: true }),
      expect.objectContaining({ problemIndex: 'C', priority: 'medium', upsolved: false }),
    ]);
    expect(toContestListItem(analysis)).toMatchObject({
      contestId,
      ratingChange: -50,
      windowSource: 'contest_metadata',
      attemptedProblems: 3,
      solvedProblems: 1,
      upsolvedProblems: 1,
      missedOpportunityCount: 2,
      highPriorityMissedCount: 1,
      mediumPriorityMissedCount: 1,
      submissionCount: 5,
      failedSubmissionCount: 4,
    });
  });

  it('falls back to the rating update cutoff when contest metadata is missing', () => {
    const submissions = [
      submission(1, 'A', update - 100, 'failed', { rating: 1500 }),
      submission(2, 'A', update + 100, 'accepted', { rating: 1500 }),
    ];

    const analysis = analyzeContest({
      ratingChange,
      submissions,
      metadata: { contestId, startTimeSeconds: null, durationSeconds: duration },
    });

    expect(analysis).toMatchObject({
      startAt: null,
      durationSeconds: null,
      windowSource: 'rating_update_cutoff',
      summary: {
        attemptedProblems: 1,
        solvedProblems: 0,
        missedOpportunityCount: 1,
        upsolvedProblems: 1,
      },
    });
    expect(analysis.problems[0]).toMatchObject({
      status: 'upsolved',
      priority: 'high',
      firstAcceptedAt: new Date((update + 100) * 1000).toISOString(),
    });
  });

  it('keeps pre-window acceptance as lifetime firstAccepted but leaves the problem unsolved without later acceptance', () => {
    const submissions = [
      submission(1, 'A', start - 100, 'accepted', { rating: 1200 }),
      submission(2, 'A', start + 100, 'failed', { rating: 1200 }),
    ];

    const analysis = analyzeContest({ ratingChange, submissions, metadata });

    expect(analysis.summary).toMatchObject({
      attemptedProblems: 1,
      solvedProblems: 0,
      upsolvedProblems: 0,
      stillUnsolvedProblems: 1,
      submissionCount: 1,
    });
    expect(analysis.problems[0]).toMatchObject({
      problemIndex: 'A',
      status: 'unsolved',
      solvedInContest: false,
      firstAcceptedAt: new Date((start - 100) * 1000).toISOString(),
    });
  });

  it('marks a pre-window accepted problem as upsolved when a later accepted submission exists', () => {
    const submissions = [
      submission(1, 'A', start - 100, 'accepted', { rating: 1200 }),
      submission(2, 'A', start + 100, 'failed', { rating: 1200 }),
      submission(3, 'A', end + 100, 'accepted', { rating: 1200 }),
    ];

    const analysis = analyzeContest({ ratingChange, submissions, metadata });

    expect(analysis.summary).toMatchObject({
      solvedProblems: 0,
      upsolvedProblems: 1,
      stillUnsolvedProblems: 0,
      submissionCount: 1,
    });
    expect(analysis.problems[0]).toMatchObject({
      status: 'upsolved',
      firstAcceptedAt: new Date((start - 100) * 1000).toISOString(),
      lastAttemptAt: new Date((end + 100) * 1000).toISOString(),
    });
  });

  it('treats practice and virtual accepted submissions as upsolves instead of in-contest solves', () => {
    const submissions = [
      submission(1, 'A', start + 100, 'failed', { rating: 1200 }),
      submission(2, 'A', start + 200, 'accepted', { rating: 1200, participantType: 'PRACTICE' }),
      submission(3, 'B', start + 300, 'failed', { rating: 1300 }),
      submission(4, 'B', start + 400, 'accepted', { rating: 1300, participantType: 'VIRTUAL' }),
    ];

    const analysis = analyzeContest({ ratingChange, submissions, metadata });

    expect(analysis.summary).toMatchObject({
      attemptedProblems: 2,
      solvedProblems: 0,
      upsolvedProblems: 2,
      stillUnsolvedProblems: 0,
      submissionCount: 2,
      failedSubmissionCount: 2,
    });
    expect(analysis.problems).toEqual([
      expect.objectContaining({
        problemIndex: 'A',
        status: 'upsolved',
        solvedInContest: false,
        firstAcceptedAt: new Date((start + 200) * 1000).toISOString(),
      }),
      expect.objectContaining({
        problemIndex: 'B',
        status: 'upsolved',
        solvedInContest: false,
        firstAcceptedAt: new Date((start + 400) * 1000).toISOString(),
      }),
    ]);
  });

  it('counts exact post-contest practice before the rating update as an upsolve', () => {
    const submissions = [
      submission(1, 'A', start + 100, 'failed', { rating: 1200 }),
      submission(2, 'A', end + 100, 'accepted', { rating: 1200, participantType: 'PRACTICE' }),
    ];

    const analysis = analyzeContest({ ratingChange, submissions, metadata });

    expect(analysis.summary).toMatchObject({
      solvedProblems: 0,
      upsolvedProblems: 1,
      submissionCount: 1,
      failedSubmissionCount: 1,
    });
    expect(analysis.problems[0]).toMatchObject({ status: 'upsolved', solvedInContest: false });
  });

  it('does not count post-contest practice as in-contest under the rating-update fallback cutoff', () => {
    const submissions = [
      submission(1, 'A', update - 500, 'failed', { rating: 1200 }),
      submission(2, 'A', update - 100, 'accepted', { rating: 1200, participantType: 'PRACTICE' }),
    ];

    const analysis = analyzeContest({
      ratingChange,
      submissions,
      metadata: { contestId, startTimeSeconds: null, durationSeconds: duration },
    });

    expect(analysis.summary).toMatchObject({
      solvedProblems: 0,
      upsolvedProblems: 1,
      submissionCount: 1,
      failedSubmissionCount: 1,
    });
    expect(analysis.problems[0]).toMatchObject({
      status: 'upsolved',
      solvedInContest: false,
      firstAcceptedAt: new Date((update - 100) * 1000).toISOString(),
    });
  });

  it('returns null rates and empty arrays for a contest with no submissions', () => {
    const analysis = analyzeContest({ ratingChange, submissions: [], metadata });

    expect(analysis.summary).toEqual({
      attemptedProblems: 0,
      solvedProblems: 0,
      missedOpportunityCount: 0,
      highPriorityMissedCount: 0,
      mediumPriorityMissedCount: 0,
      upsolvedProblems: 0,
      stillUnsolvedProblems: 0,
      submissionCount: 0,
      failedSubmissionCount: 0,
      acceptanceRate: null,
      solveRate: null,
      averageSolveDurationSeconds: null,
      medianSolveDurationSeconds: null,
    });
    expect(analysis.problems).toEqual([]);
    expect(analysis.missedOpportunities).toEqual([]);
  });

  it('deduplicates exact submissions by id before analysis', () => {
    const original = submission(1, 'A', start + 100, 'failed', { rating: 1200 });
    const duplicate = submission(1, 'A', start + 100, 'failed', { rating: 1200 });

    const analysis = analyzeContest({ ratingChange, submissions: [original, duplicate], metadata });

    expect(analysis.summary.submissionCount).toBe(1);
    expect(analysis.problems[0]).toMatchObject({ status: 'unsolved', wrongAttempts: 1 });
  });

  it('rejects conflicting submissions with the same id', () => {
    const original = submission(1, 'A', start + 100, 'failed', { rating: 1200 });
    const duplicate = submission(1, 'A', start + 200, 'accepted', { rating: 1200 });
    let caught: unknown;

    try {
      analyzeContest({ ratingChange, submissions: [original, duplicate], metadata });
    } catch (error) {
      caught = error;
    }

    expect(caught).toMatchObject({ status: 500, code: 'CONFLICTING_SUBMISSION_ID' });
  });
});
