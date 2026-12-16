import type { NormalizedSubmission } from '../../codeforces/normalizer';
import type { ActivityMetrics, AnalysisWindow, ConsistencyMetrics } from './analysis.types';
import { median, ratio } from './numeric';

const SECONDS_PER_DAY = 86_400;

export function calculateActivity(
  submissions: NormalizedSubmission[],
  uniqueProblemsAttempted: number,
  uniqueProblemsSolved: number,
): { analysisWindow: AnalysisWindow; activityMetrics: ActivityMetrics; consistencyMetrics: ConsistencyMetrics } {
  const acceptedSubmissionCount = submissions.filter(({ verdict }) => verdict === 'accepted').length;
  const failedSubmissionCount = submissions.filter(({ verdict }) => verdict === 'failed').length;
  const unjudgedSubmissionCount = submissions.filter(({ verdict }) => verdict === 'unjudged').length;
  const activeDayKeys = [...new Set(submissions.map(({ creationTimeSeconds }) => utcDay(creationTimeSeconds)))].sort();
  const firstActiveDay = activeDayKeys[0];
  const lastActiveDay = activeDayKeys.at(-1);
  const observedDays = firstActiveDay !== undefined && lastActiveDay !== undefined
    ? dayNumber(lastActiveDay) - dayNumber(firstActiveDay) + 1
    : 0;
  const activeDays = activeDayKeys.length;
  const submissionCount = submissions.length;
  const rates = {
    submissionAcceptanceRate: ratio(acceptedSubmissionCount, submissionCount),
    uniqueProblemSolveRate: ratio(uniqueProblemsSolved, uniqueProblemsAttempted),
  };

  return {
    analysisWindow: submissionWindow(submissions),
    activityMetrics: {
      submissionCount,
      acceptedSubmissionCount,
      failedSubmissionCount,
      unjudgedSubmissionCount,
      nonAcceptedSubmissionCount: failedSubmissionCount + unjudgedSubmissionCount,
      uniqueProblemsAttempted,
      uniqueProblemsSolved,
      activeDays,
      observedDays,
      ...rates,
    },
    consistencyMetrics: consistency(submissions, activeDayKeys, activeDays, observedDays),
  };
}

function consistency(
  submissions: NormalizedSubmission[],
  activeDaysList: string[],
  activeDays: number,
  observedDays: number,
): ConsistencyMetrics {
  const gaps: number[] = [];
  for (let index = 1; index < activeDaysList.length; index += 1) {
    const previous = activeDaysList[index - 1];
    const current = activeDaysList[index];
    if (previous !== undefined && current !== undefined) {
      gaps.push(dayNumber(current) - dayNumber(previous));
    }
  }
  return {
    activeDays,
    observedDays,
    longestActiveStreakDays: longestStreak(activeDaysList),
    activeDayRatio: ratio(activeDays, observedDays),
    averageSubmissionsPerActiveDay: ratio(submissions.length, activeDays),
    medianDaysBetweenActiveDays: median(gaps),
  };
}

function submissionWindow(submissions: NormalizedSubmission[]): AnalysisWindow {
  const timestamps = submissions.map(({ creationTimeSeconds }) => creationTimeSeconds).sort((a, b) => a - b);
  const start = timestamps[0];
  const end = timestamps.at(-1);
  if (start === undefined || end === undefined) return { startAt: null, endAt: null };
  return { startAt: timestamp(start), endAt: timestamp(end) };
}

function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

function timestamp(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`) / (SECONDS_PER_DAY * 1000);
}

function longestStreak(days: string[]): number {
  let longest = 0;
  let current = 0;
  let previous: number | null = null;
  for (const day of days) {
    const currentDay = dayNumber(day);
    current = previous !== null && currentDay === previous + 1 ? current + 1 : 1;
    longest = Math.max(longest, current);
    previous = currentDay;
  }
  return longest;
}
