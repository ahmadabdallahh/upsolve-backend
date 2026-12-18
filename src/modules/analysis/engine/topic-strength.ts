import type { NormalizedSubmission } from '../../codeforces/normalizer';
import type { EvidenceSignal, TopicStatistic, TopicStrengthEntry } from './analysis.types';
import { compareSubmissions } from './problem-index';

const STRONG_ATTEMPT_MINIMUM = 5;
const STRONG_SOLVE_RATE = 0.6;
const IMPROVING_DELTA = 0.1;
const IMPROVING_RECENT_MINIMUM = 3;
const STATE_ORDER: Record<TopicStrengthEntry['state'], number> = {
  strong: 0,
  improving: 1,
  weak: 2,
};

export function calculateTopicStrength(
  topicStatistics: TopicStatistic[],
  strengths: EvidenceSignal[],
  _weaknesses: EvidenceSignal[],
  submissions: NormalizedSubmission[],
): TopicStrengthEntry[] {
  const strengthTags = new Set(strengths.map(({ tag }) => tag));
  return topicStatistics
    .map((topic) => {
      const tagSubmissions = submissions
        .filter((submission) => submission.tags.includes(topic.tag))
        .sort(compareSubmissions);
      const midpoint = Math.floor(tagSubmissions.length / 2);
      const earlier = tagSubmissions.slice(0, midpoint);
      const recent = tagSubmissions.slice(midpoint);
      const earlierAcceptanceRate = acceptedRate(earlier);
      const recentAcceptanceRate = acceptedRate(recent);
      const trendDelta = earlierAcceptanceRate !== null && recentAcceptanceRate !== null
        ? recentAcceptanceRate - earlierAcceptanceRate
        : null;
      const isStrong = strengthTags.has(topic.tag)
        || (topic.uniqueProblemsAttempted >= STRONG_ATTEMPT_MINIMUM
          && topic.solveRate !== null && topic.solveRate >= STRONG_SOLVE_RATE);
      const isImproving = trendDelta !== null && trendDelta >= IMPROVING_DELTA
        && recent.length >= IMPROVING_RECENT_MINIMUM;
      const state: TopicStrengthEntry['state'] = isStrong ? 'strong' : isImproving ? 'improving' : 'weak';
      return {
        tag: topic.tag,
        state,
        solveRate: topic.solveRate,
        attemptedProblems: topic.uniqueProblemsAttempted,
        solvedProblems: topic.uniqueProblemsSolved,
        recentAcceptanceRate,
        earlierAcceptanceRate,
        trendDelta,
      };
    })
    .sort((left, right) => STATE_ORDER[left.state] - STATE_ORDER[right.state]
      || left.tag.localeCompare(right.tag));
}

function acceptedRate(submissions: NormalizedSubmission[]): number | null {
  if (!submissions.length) return null;
  return submissions.filter(({ verdict }) => verdict === 'accepted').length / submissions.length;
}
