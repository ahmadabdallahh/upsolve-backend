import type { NormalizedProblem } from '../codeforces/normalizer';
import type { DeterministicAnalysis } from '../analysis/engine/analysis.types';

export const MAX_REASON_LENGTH = 300;

export type RatingBasis = 'your current rating' | 'your max rating' | 'a starting rating';

export interface TagStat {
  solveRate: number | null;
  attempted: number | null;
}

export function buildTagStats(deterministic: DeterministicAnalysis): Map<string, TagStat> {
  const stats = new Map<string, TagStat>();
  for (const topic of deterministic.topicStatistics) {
    const tag = normalizeTag(topic.tag);
    if (!tag) continue;
    stats.set(tag, {
      solveRate: topic.solveRate,
      attempted: topic.uniqueProblemsAttempted,
    });
  }
  for (const weakness of deterministic.weaknesses) {
    const tag = normalizeTag(weakness.tag);
    if (!tag) continue;
    const existing = stats.get(tag);
    stats.set(tag, {
      solveRate: existing?.solveRate ?? weakness.evidence.topicSolveRate,
      attempted: existing?.attempted ?? weakness.evidence.attemptedProblems,
    });
  }
  return stats;
}

export function buildReason(
  problem: NormalizedProblem,
  weakTags: string[],
  stats: Map<string, TagStat>,
  basis: RatingBasis,
  target: number,
): string {
  const matched = weakTags.filter((tag) =>
    problem.tags.some((problemTag) => normalizeTag(problemTag) === tag));
  if (matched.length === 0) {
    const reason = `Unsolved problem rated ${problem.rating} near ${basis} (${target}).`;
    return reason.length <= MAX_REASON_LENGTH ? reason : reason.slice(0, MAX_REASON_LENGTH);
  }

  const details = matched.map((tag) => describeTag(tag, stats.get(tag)));
  const label = matched.length === 1 ? `Weak tag ${details[0]}` : `Weak tags ${details.join(', ')}`;
  const ratingClause = `rating ${problem.rating} fits ${basis} (${target}).`;
  const suffix = `; ${ratingClause}`;
  const reason = `${label}${suffix}`;
  if (reason.length <= MAX_REASON_LENGTH) return reason;

  const maxLabelLength = MAX_REASON_LENGTH - suffix.length;
  if (maxLabelLength <= 0) return ratingClause.slice(0, MAX_REASON_LENGTH);
  return `${label.slice(0, maxLabelLength).trimEnd()}${suffix}`;
}

function describeTag(tag: string, stat: TagStat | undefined): string {
  const parts: string[] = [];
  if (stat?.solveRate !== null && stat?.solveRate !== undefined) {
    parts.push(`${Math.round(stat.solveRate * 100)}% solve rate`);
  }
  if (stat?.attempted !== null && stat?.attempted !== undefined) {
    parts.push(`${stat.attempted} ${stat.attempted === 1 ? 'problem' : 'problems'}`);
  }
  return parts.length === 0 ? `"${tag}"` : `"${tag}" (${parts.join(' over ')})`;
}

export function selectWeakTags(deterministic: DeterministicAnalysis): string[] {
  const fromWeaknesses = uniqueTags(deterministic.weaknesses.map((weakness) => weakness.tag));
  if (fromWeaknesses.length > 0) return fromWeaknesses;

  const candidates = deterministic.topicStatistics
    .filter((topic) => topic.uniqueProblemsAttempted >= 2)
    .map((topic) => ({ tag: normalizeTag(topic.tag), solveRate: topic.solveRate }))
    .filter(({ tag }) => tag.length > 0)
    .sort((left, right) =>
      compareNullableRate(left.solveRate, right.solveRate) || compareText(left.tag, right.tag));

  const tags: string[] = [];
  for (const { tag } of candidates) {
    if (!tags.includes(tag)) tags.push(tag);
    if (tags.length === 3) break;
  }
  return tags;
}

export function normalizeTag(tag: string): string {
  return tag.trim().toLowerCase();
}

function uniqueTags(tags: string[]): string[] {
  return [...new Set(tags.map(normalizeTag).filter(Boolean))];
}

function compareNullableRate(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function compareText(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftCodePoint = left[index]?.codePointAt(0) ?? 0;
    const rightCodePoint = right[index]?.codePointAt(0) ?? 0;
    if (leftCodePoint !== rightCodePoint) return leftCodePoint - rightCodePoint;
  }
  return left.length - right.length;
}
