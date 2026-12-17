import fc from 'fast-check';
import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import type { NormalizedSubmission } from '../../modules/codeforces/normalizer';

const engine = new DeterministicAnalysisEngine();
const profile = {
  handle: 'tester',
  rank: null,
  maxRank: null,
  rating: null,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

describe('DeterministicAnalysisEngine property checks', () => {
  it('keeps submission and unique-problem rates equal to independent reference counts', () => {
    fc.assert(fc.property(
      fc.array(fc.record({
        problem: fc.integer({ min: 0, max: 12 }),
        verdict: fc.constantFrom<NormalizedSubmission['verdict']>('accepted', 'failed', 'unjudged'),
        offsetSeconds: fc.integer({ min: 0, max: 2_000_000 }),
      }), { maxLength: 100 }),
      (fixtures) => {
        const submissions = fixtures.map(({ problem, verdict, offsetSeconds }, index) => ({
          id: index + 1,
          creationTimeSeconds: 1_600_000_000 + offsetSeconds,
          contestId: 1,
          problemIndex: String(problem),
          problemIdentity: `1:${problem}`,
          rating: 800 + problem * 200,
          tags: problem % 2 === 0 ? ['math'] : ['dp'],
          verdict,
          language: 'GNU C++20',
          participantType: null,
        }));
        const accepted = fixtures.filter(({ verdict }) => verdict === 'accepted').length;
        const attemptedProblems = new Set(fixtures.map(({ problem }) => problem));
        const solvedProblems = new Set(fixtures
          .filter(({ verdict }) => verdict === 'accepted')
          .map(({ problem }) => problem));
        const report = engine.analyze({ profile, submissions, ratingChanges: [] });
        const activity = report.activityMetrics;

        expect(activity.submissionCount).toBe(fixtures.length);
        expect(activity.acceptedSubmissionCount).toBe(accepted);
        expect(activity.uniqueProblemsAttempted).toBe(attemptedProblems.size);
        expect(activity.uniqueProblemsSolved).toBe(solvedProblems.size);
        expect(activity.submissionAcceptanceRate).toBe(
          fixtures.length === 0 ? null : accepted / fixtures.length,
        );
        expect(activity.uniqueProblemSolveRate).toBe(
          attemptedProblems.size === 0 ? null : solvedProblems.size / attemptedProblems.size,
        );

        for (const rate of [activity.submissionAcceptanceRate, activity.uniqueProblemSolveRate]) {
          if (rate !== null) {
            expect(Number.isFinite(rate)).toBe(true);
            expect(rate).toBeGreaterThanOrEqual(0);
            expect(rate).toBeLessThanOrEqual(1);
          }
        }
      },
    ), { numRuns: 100 });
  });
});
