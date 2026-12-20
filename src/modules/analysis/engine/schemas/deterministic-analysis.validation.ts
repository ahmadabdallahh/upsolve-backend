import type { z } from 'zod';
import type { deterministicAnalysisFieldsSchema } from './deterministic-analysis.schema';
import {
  classifyTopicStrengthState,
  compareTopicStrengthEntries,
} from '../topic-strength';
import { classifyEvidenceSignal, SIGNAL_SAMPLE_MINIMUM } from '../evidence-signals';

type DeterministicAnalysisFields = z.infer<typeof deterministicAnalysisFieldsSchema>;
type Topic = DeterministicAnalysisFields['topicStatistics'][number];
type TopicStrengthEntry = NonNullable<DeterministicAnalysisFields['topicStrengthMap']>[number];
type Difficulty = DeterministicAnalysisFields['difficultyStatistics'][number];
type Language = DeterministicAnalysisFields['languageStatistics'][number];
type RatingPoint = DeterministicAnalysisFields['ratingProgression'][number];
type EvidenceSignal = DeterministicAnalysisFields['strengths'][number];

export function validateDeterministicAnalysis(analysis: DeterministicAnalysisFields, context: z.RefinementCtx): void {
  const { activityMetrics: activity, consistencyMetrics: consistency } = analysis;
  assert(context, activity.acceptedSubmissionCount + activity.failedSubmissionCount
    + activity.unjudgedSubmissionCount === activity.submissionCount, ['activityMetrics'], 'Submission counts must add up.');
  assert(context, activity.nonAcceptedSubmissionCount === activity.failedSubmissionCount
    + activity.unjudgedSubmissionCount, ['activityMetrics', 'nonAcceptedSubmissionCount'], 'Non-accepted count is inconsistent.');
  assert(context, activity.uniqueProblemsSolved <= activity.uniqueProblemsAttempted,
    ['activityMetrics', 'uniqueProblemsSolved'], 'Solved problems cannot exceed attempted problems.');
  assert(context, activity.activeDays <= activity.observedDays, ['activityMetrics', 'activeDays'], 'Active days cannot exceed observed days.');
  assert(context, consistency.activeDays === activity.activeDays && consistency.observedDays === activity.observedDays,
    ['consistencyMetrics'], 'Activity and consistency day counts must match.');
  assert(context, sameRatio(activity.acceptedSubmissionCount, activity.submissionCount, activity.submissionAcceptanceRate),
    ['activityMetrics', 'submissionAcceptanceRate'], 'Submission acceptance rate is inconsistent.');
  assert(context, sameRatio(activity.uniqueProblemsSolved, activity.uniqueProblemsAttempted, activity.uniqueProblemSolveRate),
    ['activityMetrics', 'uniqueProblemSolveRate'], 'Unique problem solve rate is inconsistent.');
  assert(context, sameRatio(consistency.activeDays, consistency.observedDays, consistency.activeDayRatio),
    ['consistencyMetrics', 'activeDayRatio'], 'Active day ratio is inconsistent.');
  validateWindow(analysis.analysisWindow, context);
  validateTopicRates(analysis.topicStatistics, context);
  validateTopicStrengthMap(
    analysis.topicStrengthMap,
    analysis.topicStatistics,
    analysis.strengths,
    analysis.weaknesses,
    context,
  );
  validateDifficultyRates(analysis.difficultyStatistics, context);
  validateLanguageRates(analysis.languageStatistics, context);
  validateRatingChanges(analysis.ratingProgression, context);
  validateSignals(
    analysis.strengths,
    'relative_strength',
    activity.uniqueProblemsAttempted,
    context,
  );
  validateSignals(
    analysis.weaknesses,
    'growth_area',
    activity.uniqueProblemsAttempted,
    context,
  );
}

function assert(
  context: z.RefinementCtx,
  valid: boolean,
  path: (string | number)[],
  message: string,
): void {
  if (!valid) context.addIssue({ code: 'custom', path, message });
}

function sameRatio(numerator: number, denominator: number, actual: number | null): boolean {
  const expected = denominator ? numerator / denominator : null;
  return expected === null ? actual === null : actual !== null && Math.abs(expected - actual) < 1e-12;
}

function validateWindow(window: { startAt: string | null; endAt: string | null }, context: z.RefinementCtx): void {
  const bothNull = window.startAt === null && window.endAt === null;
  assert(context, bothNull || (window.startAt !== null && window.endAt !== null),
    ['analysisWindow'], 'Window bounds must both be null or both present.');
  if (window.startAt !== null && window.endAt !== null) {
    assert(context, Date.parse(window.startAt) <= Date.parse(window.endAt),
      ['analysisWindow'], 'Window start must not follow its end.');
  }
}

function validateTopicRates(topics: Topic[], context: z.RefinementCtx): void {
  for (const [index, topic] of topics.entries()) {
    assert(context, topic.acceptedSubmissionCount <= topic.submissionCount,
      ['topicStatistics', index], 'Accepted submissions cannot exceed all submissions.');
    assert(context, topic.uniqueProblemsSolved <= topic.uniqueProblemsAttempted,
      ['topicStatistics', index], 'Solved problems cannot exceed attempted problems.');
    assert(context, sameRatio(topic.uniqueProblemsSolved, topic.uniqueProblemsAttempted, topic.solveRate),
      ['topicStatistics', index, 'solveRate'], 'Topic solve rate is inconsistent.');
  }
}

function validateTopicStrengthMap(
  entries: TopicStrengthEntry[] | undefined,
  topics: Topic[],
  strengths: EvidenceSignal[],
  weaknesses: EvidenceSignal[],
  context: z.RefinementCtx,
): void {
  if (!entries) return;
  const topicByTag = new Map(topics.map((topic) => [topic.tag, topic]));
  const strengthTags = new Set(strengths.map(({ tag }) => tag));
  const weaknessTags = new Set(weaknesses.map(({ tag }) => tag));
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const path = ['topicStrengthMap', index];
    assert(context, !seen.has(entry.tag), [...path, 'tag'], 'Topic strength tags must be unique.');
    seen.add(entry.tag);
    const topic = topicByTag.get(entry.tag);
    assert(context, topic !== undefined, [...path, 'tag'], 'Topic strength tag must exist in topic statistics.');
    validateTopicStrengthEntry(entry, topic, path, context);
    const expectedState = classifyTopicStrengthState(entry.tag, strengthTags, weaknessTags, entry);
    assert(context, entry.state === expectedState, [...path, 'state'], 'Topic strength state does not match its rules.');
    if (index > 0) {
      assert(context, compareTopicStrengthEntries(entries[index - 1]!, entry) < 0,
        path, 'Topic strength entries must be sorted by state then tag.');
    }
  }
  assert(context, entries.length === topics.length && topics.every(({ tag }) => seen.has(tag)),
    ['topicStrengthMap'], 'Topic strength map must contain exactly one entry per topic.');
}

function validateTopicStrengthEntry(
  entry: TopicStrengthEntry,
  topic: Topic | undefined,
  path: (string | number)[],
  context: z.RefinementCtx,
): void {
  assert(context, entry.solvedProblems <= entry.attemptedProblems,
    path, 'Solved problems cannot exceed attempted problems.');
  assert(context, sameRatio(entry.solvedProblems, entry.attemptedProblems, entry.solveRate),
    [...path, 'solveRate'], 'Topic strength solve rate is inconsistent.');
  if (topic) {
    assert(context, entry.attemptedProblems === topic.uniqueProblemsAttempted
      && entry.solvedProblems === topic.uniqueProblemsSolved,
    path, 'Topic strength problem counts must match topic statistics.');
  }
  const expectedDelta = entry.recentAcceptanceRate !== null && entry.earlierAcceptanceRate !== null
    ? entry.recentAcceptanceRate - entry.earlierAcceptanceRate
    : null;
  assert(context, expectedDelta === null
    ? entry.trendDelta === null
    : entry.trendDelta !== null && Math.abs(expectedDelta - entry.trendDelta) < 1e-12,
  [...path, 'trendDelta'], 'Topic strength trend delta is inconsistent.');
}

function validateDifficultyRates(difficulties: Difficulty[], context: z.RefinementCtx): void {
  for (const [index, bucket] of difficulties.entries()) {
    assert(context, bucket.solvedProblems <= bucket.attemptedProblems,
      ['difficultyStatistics', index], 'Solved problems cannot exceed attempted problems.');
    assert(context, sameRatio(bucket.solvedProblems, bucket.attemptedProblems, bucket.solveRate),
      ['difficultyStatistics', index, 'solveRate'], 'Difficulty solve rate is inconsistent.');
  }
}

function validateLanguageRates(languages: Language[], context: z.RefinementCtx): void {
  for (const [index, language] of languages.entries()) {
    assert(context, language.acceptedSubmissionCount <= language.submissionCount,
      ['languageStatistics', index], 'Accepted submissions cannot exceed all submissions.');
    assert(context, sameRatio(language.acceptedSubmissionCount, language.submissionCount, language.submissionAcceptanceRate),
      ['languageStatistics', index, 'submissionAcceptanceRate'], 'Language rate is inconsistent.');
  }
}

function validateRatingChanges(points: RatingPoint[], context: z.RefinementCtx): void {
  for (const [index, point] of points.entries()) {
    assert(context, point.change === point.ratingAfter - point.ratingBefore,
      ['ratingProgression', index, 'change'], 'Rating change must equal its rating difference.');
  }
}

function validateSignals(
  signals: EvidenceSignal[],
  classification: 'relative_strength' | 'growth_area',
  totalProblems: number,
  context: z.RefinementCtx,
): void {
  for (const [index, signal] of signals.entries()) {
    const { attemptedProblems, topicSolveRate, overallSolveRate, differenceFromOverall } = signal.evidence;
    const expectedDifference = overallSolveRate === null ? null : topicSolveRate - overallSolveRate;
    const expectedClassification = classifyEvidenceSignal(
      attemptedProblems,
      topicSolveRate,
      overallSolveRate,
      totalProblems,
    );
    assert(context, signal.classification === classification
      && expectedClassification === classification
      && attemptedProblems >= SIGNAL_SAMPLE_MINIMUM
      && differenceFromOverall === expectedDifference,
    [classification === 'relative_strength' ? 'strengths' : 'weaknesses', index],
    'Signal does not meet its evidence threshold.');
  }
}
