import { areSectionReferencesValid } from '../../modules/ai/section-reference.validator';
import type { SectionInputs } from '../../modules/ai/ai.types';
import { outputSchemas } from '../../modules/ai/section-schemas';
import { recommendationsOutputSchema } from '../../modules/ai/schemas/recommendations.schema';

describe('AI output references', () => {
  it('only accepts topic classifications supported by deterministic signals', () => {
    const input: SectionInputs['topics'] = {
      topicStatistics: [{
        tag: 'dp',
        submissionCount: 8,
        acceptedSubmissionCount: 4,
        uniqueProblemsAttempted: 6,
        uniqueProblemsSolved: 5,
        solveRate: 5 / 6,
      }],
      strengths: [{
        tag: 'dp',
        classification: 'relative_strength',
        evidence: {
          attemptedProblems: 6,
          topicSolveRate: 5 / 6,
          overallSolveRate: 0.5,
          differenceFromOverall: 5 / 6 - 0.5,
        },
      }],
      weaknesses: [],
      overallSolveRate: 0.5,
    };

    expect(areSectionReferencesValid('topics', {
      summary: 'Dynamic programming is a relative strength.',
      insights: [{ tag: 'dp', classification: 'strength', explanation: 'Its measured rate exceeds the overall rate.' }],
    }, input)).toBe(true);
    expect(areSectionReferencesValid('topics', {
      summary: 'Dynamic programming needs work.',
      insights: [{ tag: 'dp', classification: 'growth_area', explanation: 'The result says so.' }],
    }, input)).toBe(false);
  });

  it('enforces evidence and sample thresholds for recommendation priorities', () => {
    const input: SectionInputs['recommendations'] = {
      activityMetrics: {
        submissionCount: 30,
        acceptedSubmissionCount: 12,
        failedSubmissionCount: 16,
        unjudgedSubmissionCount: 2,
        nonAcceptedSubmissionCount: 18,
        uniqueProblemsAttempted: 15,
        uniqueProblemsSolved: 9,
        activeDays: 5,
        observedDays: 10,
        submissionAcceptanceRate: 0.4,
        uniqueProblemSolveRate: 0.6,
      },
      performanceMetrics: {
        averageAcceptedAttemptsPerSolvedProblem: 2,
        medianAcceptedAttemptsPerSolvedProblem: 2,
        averageSolveDurationSeconds: 100,
        contestCount: 2,
      },
      topicStatistics: [{
        tag: 'graphs',
        submissionCount: 20,
        acceptedSubmissionCount: 8,
        uniqueProblemsAttempted: 12,
        uniqueProblemsSolved: 2,
        solveRate: 2 / 12,
      }],
      difficultyStatistics: [],
      consistencyMetrics: {
        activeDays: 5,
        observedDays: 10,
        longestActiveStreakDays: 2,
        activeDayRatio: 0.5,
        averageSubmissionsPerActiveDay: 6,
        medianDaysBetweenActiveDays: 2,
      },
      strengths: [],
      weaknesses: [{
        tag: 'graphs',
        classification: 'growth_area',
        evidence: {
          attemptedProblems: 12,
          topicSolveRate: 0.2,
          overallSolveRate: 0.5,
          differenceFromOverall: -0.3,
        },
      }],
    };
    const recommendation = {
      title: 'Practice graph problems',
      action: 'Work through a set of graph traversal problems.',
      rationale: 'The topic sample shows a measurable gap.',
      priority: 'high',
      evidenceMetricPaths: ['topicStatistics[graphs].solveRate'],
    };

    expect(areSectionReferencesValid('recommendations', { items: [recommendation] }, input)).toBe(true);
    expect(areSectionReferencesValid('recommendations', { items: [] }, input)).toBe(true);
    expect(areSectionReferencesValid('recommendations', {
      items: [{ ...recommendation, evidenceMetricPaths: ['activityMetrics.submissionCount'] }],
    }, input)).toBe(false);
    const withoutEvidence = { ...input, weaknesses: [], difficultyStatistics: [] };
    expect(areSectionReferencesValid('recommendations', { items: [] }, withoutEvidence)).toBe(true);
    expect(areSectionReferencesValid('recommendations', {
      items: [{ ...recommendation, priority: 'low', evidenceMetricPaths: ['activityMetrics.submissionCount'] }],
    }, withoutEvidence)).toBe(true);
    expect(areSectionReferencesValid('recommendations', { items: [recommendation] }, withoutEvidence)).toBe(false);
  });

  it('rejects duplicate topic tag and difficulty bucket insights', () => {
    const topicsInput: SectionInputs['topics'] = {
      topicStatistics: [
        {
          tag: 'dp',
          submissionCount: 8,
          acceptedSubmissionCount: 4,
          uniqueProblemsAttempted: 6,
          uniqueProblemsSolved: 5,
          solveRate: 5 / 6,
        },
        {
          tag: 'graphs',
          submissionCount: 8,
          acceptedSubmissionCount: 4,
          uniqueProblemsAttempted: 6,
          uniqueProblemsSolved: 5,
          solveRate: 5 / 6,
        },
      ],
      strengths: [],
      weaknesses: [],
      overallSolveRate: 0.5,
    };
    const duplicateTopics = {
      summary: 'Summary.',
      insights: [
        { tag: 'dp', classification: 'mixed', explanation: 'First.' },
        { tag: 'dp', classification: 'mixed', explanation: 'Second.' },
      ],
    };
    expect(areSectionReferencesValid('topics', duplicateTopics, topicsInput)).toBe(false);
    expect(outputSchemas.topics.safeParse(duplicateTopics).success).toBe(false);

    const difficultyInput: SectionInputs['difficulty'] = {
      difficultyStatistics: [{
        label: '1400-1599',
        minRating: 1400,
        maxRatingExclusive: 1600,
        isUnrated: false,
        attemptedProblems: 3,
        solvedProblems: 1,
        solveRate: 1 / 3,
      }],
      overallSolveRate: 0.5,
    };
    const duplicateDifficulty = {
      summary: 'Summary.',
      insights: [
        { bucket: '1400-1599', classification: 'mixed', explanation: 'First.' },
        { bucket: '1400-1599', classification: 'mixed', explanation: 'Second.' },
      ],
    };
    expect(areSectionReferencesValid('difficulty', duplicateDifficulty, difficultyInput)).toBe(false);
  });

  it('rejects duplicate and oversized evidence path arrays', () => {
    const input: SectionInputs['recommendations'] = {
      activityMetrics: {
        submissionCount: 30,
        acceptedSubmissionCount: 12,
        failedSubmissionCount: 16,
        unjudgedSubmissionCount: 2,
        nonAcceptedSubmissionCount: 18,
        uniqueProblemsAttempted: 15,
        uniqueProblemsSolved: 9,
        activeDays: 5,
        observedDays: 10,
        submissionAcceptanceRate: 0.4,
        uniqueProblemSolveRate: 0.6,
      },
      performanceMetrics: {
        averageAcceptedAttemptsPerSolvedProblem: 2,
        medianAcceptedAttemptsPerSolvedProblem: 2,
        averageSolveDurationSeconds: 100,
        contestCount: 2,
      },
      topicStatistics: [],
      difficultyStatistics: [],
      consistencyMetrics: {
        activeDays: 5,
        observedDays: 10,
        longestActiveStreakDays: 2,
        activeDayRatio: 0.5,
        averageSubmissionsPerActiveDay: 6,
        medianDaysBetweenActiveDays: 2,
      },
      strengths: [],
      weaknesses: [],
    };
    const paths = Object.keys(input.activityMetrics).map((key) => `activityMetrics.${key}`);
    const base = {
      title: 'Practice',
      action: 'Solve problems.',
      rationale: 'Supported by metrics.',
      priority: 'low',
    };
    expect(areSectionReferencesValid('recommendations', {
      items: [{ ...base, evidenceMetricPaths: [paths[0], paths[0]] }],
    }, input)).toBe(false);
    expect(areSectionReferencesValid('recommendations', {
      items: [{ ...base, evidenceMetricPaths: paths.slice(0, 6) }],
    }, input)).toBe(false);
    expect(recommendationsOutputSchema.safeParse({
      items: [{ ...base, evidenceMetricPaths: [paths[0], paths[0]] }],
    }).success).toBe(false);
    expect(recommendationsOutputSchema.safeParse({
      items: [{ ...base, evidenceMetricPaths: paths.slice(0, 6) }],
    }).success).toBe(false);
  });

  it('rejects AI text containing angle brackets, control, or bidi characters', () => {
    expect(outputSchemas.performance.safeParse({
      summary: '<b>bold</b>',
      observations: [],
    }).success).toBe(false);
    expect(outputSchemas.performance.safeParse({
      summary: 'control\u0007char',
      observations: [],
    }).success).toBe(false);
    expect(outputSchemas.performance.safeParse({
      summary: 'bidi\u202Etext',
      observations: [],
    }).success).toBe(false);
    expect(outputSchemas.performance.safeParse({
      summary: 'Plain text summary.',
      observations: [],
    }).success).toBe(true);
  });
});
