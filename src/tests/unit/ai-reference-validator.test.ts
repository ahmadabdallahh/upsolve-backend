import { areSectionReferencesValid } from '../../modules/ai/section-reference.validator';
import type { SectionInputs } from '../../modules/ai/ai.types';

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
});
