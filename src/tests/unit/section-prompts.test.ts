import { buildSectionPrompt } from '../../modules/ai/section-prompts';
import type { SectionInputs } from '../../modules/ai/ai.types';

describe('section prompt reference rules', () => {
  const recommendationInput: SectionInputs['recommendations'] = {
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
    difficultyStatistics: [{
      label: '800-1199',
      minRating: 800,
      maxRatingExclusive: 1200,
      isUnrated: false,
      attemptedProblems: 6,
      solvedProblems: 1,
      solveRate: 1 / 6,
    }],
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

  it('lists exact recommendation metric paths and priority thresholds', () => {
    const prompt = buildSectionPrompt('recommendations', recommendationInput);
    expect(prompt).toContain('topicStatistics[graphs].solveRate');
    expect(prompt).toContain('difficultyStatistics[800-1199].solveRate');
    expect(prompt).toContain('activityMetrics.uniqueProblemSolveRate');
    expect(prompt).toContain('differenceFromOverall <= -0.25');
    expect(prompt).toContain('When deterministic weaknesses are supplied, return at least one item');
  });

  it('lists exact metric paths and supplied tags for other sections', () => {
    const topicsInput: SectionInputs['topics'] = {
      topicStatistics: recommendationInput.topicStatistics,
      strengths: [],
      weaknesses: recommendationInput.weaknesses,
      overallSolveRate: 0.5,
    };
    const prompt = buildSectionPrompt('topics', topicsInput);
    expect(prompt).toContain('"graphs"');
    expect(prompt).toContain('Deterministic weaknesses: "graphs"');
  });
});
