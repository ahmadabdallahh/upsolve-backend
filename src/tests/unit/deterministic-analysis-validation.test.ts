import { DeterministicAnalysisEngine } from '../../modules/analysis/engine/analysis-engine';
import { deterministicAnalysisSchema } from '../../modules/analysis/engine/schemas/deterministic-analysis.schema';
import type {
  NormalizedProfile,
  NormalizedSubmission,
} from '../../modules/codeforces/normalizer';

const profile: NormalizedProfile = {
  handle: 'tester',
  rank: null,
  maxRank: null,
  rating: null,
  maxRating: null,
  contribution: null,
  friendOfCount: null,
  registrationTimeSeconds: null,
};

function submission(
  id: number,
  creationTimeSeconds: number,
  verdict: NormalizedSubmission['verdict'],
  tags: string[],
): NormalizedSubmission {
  return {
    id,
    creationTimeSeconds,
    contestId: 1,
    problemIndex: String(id),
    problemIdentity: `1:${id}`,
    rating: 800,
    tags,
    verdict,
    language: 'GNU C++20',
    participantType: null,
  };
}

function makeReport() {
  return new DeterministicAnalysisEngine().analyze({
    profile,
    submissions: [
      submission(1, 100, 'failed', ['dp']),
      submission(2, 200, 'accepted', ['math']),
      submission(3, 300, 'accepted', ['math']),
    ],
    ratingChanges: [],
  });
}

describe('deterministic topic strength validation', () => {
  it('rejects a missing topic strength entry', () => {
    const report = makeReport();
    report.topicStrengthMap = report.topicStrengthMap!.slice(1);

    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(false);
  });

  it('rejects a duplicate topic strength tag', () => {
    const report = makeReport();
    const first = report.topicStrengthMap![0]!;
    report.topicStrengthMap = [first, first];

    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(false);
  });

  it('rejects an entry whose state disagrees with the strength rules', () => {
    const report = makeReport();
    report.topicStrengthMap![0]!.state = 'strong';

    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(false);
  });

  it('rejects entries not sorted by state then tag code point', () => {
    const report = makeReport();
    report.topicStrengthMap = [...report.topicStrengthMap!].reverse();

    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(false);
  });

  it('lets a weakness signal override the absolute 0.6 strong rule', () => {
    const report = makeReport();
    const topic = report.topicStatistics.find(({ tag }) => tag === 'dp')!;
    topic.uniqueProblemsAttempted = 5;
    topic.uniqueProblemsSolved = 3;
    topic.solveRate = 0.6;
    const entry = report.topicStrengthMap!.find(({ tag }) => tag === 'dp')!;
    Object.assign(entry, {
      attemptedProblems: 5,
      solvedProblems: 3,
      solveRate: 0.6,
      state: 'strong',
    });
    report.weaknesses = [{
      tag: 'dp',
      classification: 'growth_area',
      evidence: {
        attemptedProblems: 5,
        topicSolveRate: 0.6,
        overallSolveRate: 0.9,
        differenceFromOverall: -0.3,
      },
    }];

    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(false);
    report.weaknesses = [];
    expect(deterministicAnalysisSchema.safeParse(report).success).toBe(true);
  });
});
