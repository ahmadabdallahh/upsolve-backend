import type { NormalizedSubmission } from '../../modules/codeforces/normalizer';
import type { EvidenceSignal, TopicStatistic } from '../../modules/analysis/engine/analysis.types';
import { calculateTopicStrength } from '../../modules/analysis/engine/topic-strength';

function submission(
  id: number,
  creationTimeSeconds: number,
  verdict: NormalizedSubmission['verdict'],
  tags: string[],
  problemIndex = String(id),
): NormalizedSubmission {
  return {
    id, creationTimeSeconds, contestId: 1, problemIndex, problemIdentity: `1:${problemIndex}`,
    rating: 800, tags, verdict, language: 'GNU C++20', participantType: null,
  };
}

function topic(tag: string, attempted: number, solved: number): TopicStatistic {
  return {
    tag, submissionCount: attempted, acceptedSubmissionCount: solved,
    uniqueProblemsAttempted: attempted, uniqueProblemsSolved: solved,
    solveRate: attempted ? solved / attempted : null,
  };
}

function signal(tag: string): EvidenceSignal {
  return {
    tag,
    classification: 'relative_strength',
    evidence: {
      attemptedProblems: 5,
      topicSolveRate: 0.9,
      overallSolveRate: 0.5,
      differenceFromOverall: 0.4,
    },
  };
}

describe('calculateTopicStrength', () => {
  it('marks strong tags from signals or high solve rate', () => {
    const result = calculateTopicStrength(
      [topic('math', 2, 1), topic('dp', 5, 3), topic('graphs', 5, 2)],
      [signal('math')],
      [],
      [submission(1, 1, 'accepted', ['math']), submission(2, 2, 'failed', ['dp', 'graphs'])],
    );

    expect(result.find(({ tag }) => tag === 'math')?.state).toBe('strong');
    expect(result.find(({ tag }) => tag === 'dp')?.state).toBe('strong');
    expect(result.find(({ tag }) => tag === 'graphs')?.state).toBe('weak');
  });

  it('does not mark a weakness tag strong even at a 0.6 solve rate', () => {
    const weakness = { ...signal('dp'), classification: 'growth_area' as const };
    const [entry] = calculateTopicStrength(
      [topic('dp', 5, 3)],
      [],
      [weakness],
      [submission(1, 1, 'failed', ['dp'])],
    );

    expect(entry).toMatchObject({ tag: 'dp', state: 'weak', solveRate: 0.6 });
  });

  it('marks improving when recent acceptance improves by 0.1 with three recent submissions', () => {
    const submissions = [
      submission(1, 100, 'failed', ['dp']),
      submission(2, 200, 'failed', ['dp']),
      submission(3, 300, 'accepted', ['dp']),
      submission(4, 400, 'accepted', ['dp']),
      submission(5, 500, 'failed', ['dp']),
    ];
    const [entry] = calculateTopicStrength([topic('dp', 4, 2)], [], [], submissions);

    expect(entry).toMatchObject({
      tag: 'dp', state: 'improving', earlierAcceptanceRate: 0,
      recentAcceptanceRate: 2 / 3, recentSubmissionCount: 3, trendDelta: 2 / 3,
    });
  });

  it('treats a floating-point 0.7 - 0.6 delta as the 0.1 improving boundary', () => {
    const submissions = Array.from({ length: 20 }, (_, index) => {
      const accepted = index < 10 ? index < 6 : index < 17;
      return submission(index + 1, index + 1, accepted ? 'accepted' : 'failed', ['dp']);
    });
    const [entry] = calculateTopicStrength([topic('dp', 4, 2)], [], [], submissions);

    expect(entry?.trendDelta).toBeCloseTo(0.1, 12);
    expect(entry).toMatchObject({ state: 'improving', recentSubmissionCount: 10 });
  });

  it('stays weak when fewer than three submissions are in the recent half', () => {
    const submissions = [
      submission(1, 100, 'failed', ['dp']),
      submission(2, 200, 'failed', ['dp']),
      submission(3, 300, 'accepted', ['dp']),
      submission(4, 400, 'accepted', ['dp']),
    ];
    const [entry] = calculateTopicStrength([topic('dp', 4, 2)], [], [], submissions);

    expect(entry).toMatchObject({ state: 'weak', trendDelta: 1, recentSubmissionCount: 2 });
  });

  it('defaults to weak for low rate, declining trend, and small recent samples', () => {
    const lowRate = [
      submission(1, 100, 'accepted', ['dp']), submission(2, 200, 'accepted', ['dp']),
      submission(3, 300, 'failed', ['dp']), submission(4, 400, 'failed', ['dp']),
      submission(5, 500, 'failed', ['dp']),
    ];
    expect(calculateTopicStrength([topic('dp', 5, 2)], [], [], lowRate)[0]?.state).toBe('weak');

    const smallRecent = [
      submission(1, 100, 'failed', ['graphs']),
      submission(2, 200, 'accepted', ['graphs']),
      submission(3, 300, 'accepted', ['graphs']),
    ];
    expect(calculateTopicStrength([topic('graphs', 2, 2)], [], [], smallRecent)[0]).toMatchObject({
      state: 'weak', earlierAcceptanceRate: 0, recentAcceptanceRate: 1,
      recentSubmissionCount: 2, trendDelta: 1,
    });
  });

  it('returns null rates for single-submission tags', () => {
    const [entry] = calculateTopicStrength(
      [topic('math', 1, 1)], [], [], [submission(1, 100, 'accepted', ['math'])],
    );

    expect(entry).toMatchObject({
      state: 'weak', earlierAcceptanceRate: null, recentAcceptanceRate: 1,
      recentSubmissionCount: 1, trendDelta: null,
    });
  });

  it('splits chronologically and computes the trend delta from both halves', () => {
    const submissions = [
      submission(4, 400, 'accepted', ['math']), submission(1, 100, 'accepted', ['math']),
      submission(3, 300, 'accepted', ['math']), submission(2, 200, 'failed', ['math']),
    ];
    const [entry] = calculateTopicStrength([topic('math', 4, 3)], [], [], submissions);

    expect(entry).toMatchObject({
      earlierAcceptanceRate: 0.5, recentAcceptanceRate: 1, trendDelta: 0.5,
    });
  });

  it('buckets shared submissions independently per tag in one chronological pass', () => {
    const submissions = [
      submission(3, 300, 'accepted', ['a', 'b']), submission(1, 100, 'failed', ['a', 'b']),
      submission(2, 200, 'failed', ['a']), submission(4, 400, 'accepted', ['b']),
    ];
    const result = calculateTopicStrength(
      [topic('a', 1, 1), topic('b', 1, 1)], [], [], submissions,
    );

    expect(result.find(({ tag }) => tag === 'a')).toMatchObject({
      earlierAcceptanceRate: 0, recentAcceptanceRate: 0.5,
      recentSubmissionCount: 2, trendDelta: 0.5,
    });
    expect(result.find(({ tag }) => tag === 'b')).toMatchObject({
      earlierAcceptanceRate: 0, recentAcceptanceRate: 1,
      recentSubmissionCount: 2, trendDelta: 1,
    });
  });

  it('sorts deterministically by state then tag code point ascending', () => {
    const submissions = [
      submission(1, 100, 'failed', ['mu']), submission(2, 200, 'accepted', ['mu']),
      submission(3, 300, 'accepted', ['mu']), submission(4, 400, 'accepted', ['mu']),
      submission(5, 500, 'accepted', ['mu']), submission(6, 100, 'accepted', ['zeta']),
      submission(7, 100, 'accepted', ['alpha']), submission(8, 100, 'failed', ['omega']),
      submission(9, 100, 'failed', ['beta']), submission(10, 200, 'failed', ['beta']),
    ];
    const result = calculateTopicStrength(
      [
        topic('zeta', 1, 1), topic('omega', 1, 0), topic('mu', 1, 1),
        topic('beta', 1, 0), topic('alpha', 1, 1),
      ],
      [signal('zeta'), signal('alpha')],
      [],
      submissions,
    );

    expect(result.map(({ tag, state }) => `${state}:${tag}`)).toEqual([
      'strong:alpha', 'strong:zeta', 'improving:mu', 'weak:beta', 'weak:omega',
    ]);
  });

  it('orders uppercase tags before lowercase tags by code point', () => {
    const result = calculateTopicStrength(
      [topic('alpha', 1, 0), topic('Zeta', 1, 0), topic('beta', 1, 0)], [], [], [],
    );

    expect(result.map(({ tag }) => tag)).toEqual(['Zeta', 'alpha', 'beta']);
  });
});
