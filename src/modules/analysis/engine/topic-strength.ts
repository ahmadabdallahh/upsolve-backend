import type { NormalizedSubmission } from '../../codeforces/normalizer';
import type { EvidenceSignal, TopicStatistic, TopicStrengthEntry } from './analysis.types';
import { compareSubmissions } from './problem-index';

const STRONG_ATTEMPT_MINIMUM = 5;
const STRONG_SOLVE_RATE = 0.6;
const IMPROVING_DELTA = 0.1;
const IMPROVING_EPSILON = 1e-12;
const IMPROVING_RECENT_MINIMUM = 3;
const STATE_ORDER: Record<TopicStrengthEntry['state'], number> = {
  strong: 0,
  improving: 1,
  weak: 2,
};

export function calculateTopicStrength(
  topicStatistics: TopicStatistic[],
  strengths: EvidenceSignal[],
  weaknesses: EvidenceSignal[],
  submissions: NormalizedSubmission[],
): TopicStrengthEntry[] {
  const strengthTags = new Set(strengths.map(({ tag }) => tag));
  const weaknessTags = new Set(weaknesses.map(({ tag }) => tag));
  const buckets = bucketSubmissions(topicStatistics, submissions);
  return topicStatistics
    .map((topic) => {
      const tagSubmissions = buckets.get(topic.tag) ?? [];
      const midpoint = Math.floor(tagSubmissions.length / 2);
      const earlier = tagSubmissions.slice(0, midpoint);
      const recent = tagSubmissions.slice(midpoint);
      const earlierAcceptanceRate = acceptedRate(earlier);
      const recentAcceptanceRate = acceptedRate(recent);
      const trendDelta = earlierAcceptanceRate !== null && recentAcceptanceRate !== null
        ? recentAcceptanceRate - earlierAcceptanceRate
        : null;
      const input = {
        attemptedProblems: topic.uniqueProblemsAttempted,
        solveRate: topic.solveRate,
        trendDelta,
        recentSubmissionCount: recent.length,
      };
      const state = classifyTopicStrengthState(topic.tag, strengthTags, weaknessTags, input);
      return {
        tag: topic.tag,
        state,
        solveRate: topic.solveRate,
        attemptedProblems: topic.uniqueProblemsAttempted,
        solvedProblems: topic.uniqueProblemsSolved,
        recentAcceptanceRate,
        earlierAcceptanceRate,
        recentSubmissionCount: recent.length,
        trendDelta,
      };
    })
    .sort(compareTopicStrengthEntries);
}

type TopicStrengthClassificationInput = Pick<
  TopicStrengthEntry,
  'attemptedProblems' | 'solveRate' | 'trendDelta' | 'recentSubmissionCount'
>;

export function classifyTopicStrengthState(
  tag: string,
  strengthTags: ReadonlySet<string>,
  weaknessTags: ReadonlySet<string>,
  input: TopicStrengthClassificationInput,
): TopicStrengthEntry['state'] {
  const isStrong = !weaknessTags.has(tag) && (strengthTags.has(tag)
    || (input.attemptedProblems >= STRONG_ATTEMPT_MINIMUM
      && input.solveRate !== null && input.solveRate >= STRONG_SOLVE_RATE));
  const isImproving = input.trendDelta !== null
    && input.trendDelta >= IMPROVING_DELTA - IMPROVING_EPSILON
    && input.recentSubmissionCount >= IMPROVING_RECENT_MINIMUM;
  return isStrong ? 'strong' : isImproving ? 'improving' : 'weak';
}

export function compareTopicStrengthEntries(
  left: Pick<TopicStrengthEntry, 'state' | 'tag'>,
  right: Pick<TopicStrengthEntry, 'state' | 'tag'>,
): number {
  return STATE_ORDER[left.state] - STATE_ORDER[right.state]
    || compareCodePoints(left.tag, right.tag);
}

function bucketSubmissions(
  topics: TopicStatistic[],
  submissions: NormalizedSubmission[],
): Map<string, NormalizedSubmission[]> {
  const buckets = new Map<string, NormalizedSubmission[]>(
    topics.map(({ tag }) => [tag, []]),
  );
  const ordered = [...submissions].sort(compareSubmissions);
  for (const submission of ordered) {
    for (const tag of new Set(submission.tags)) {
      buckets.get(tag)?.push(submission);
    }
  }
  return buckets;
}

function acceptedRate(submissions: NormalizedSubmission[]): number | null {
  if (!submissions.length) return null;
  return submissions.filter(({ verdict }) => verdict === 'accepted').length / submissions.length;
}

function compareCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, (char) => char.codePointAt(0)!);
  const rightPoints = Array.from(right, (char) => char.codePointAt(0)!);
  const length = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < length; index += 1) {
    if (leftPoints[index] !== rightPoints[index]) return leftPoints[index]! - rightPoints[index]!;
  }
  return leftPoints.length - rightPoints.length;
}
