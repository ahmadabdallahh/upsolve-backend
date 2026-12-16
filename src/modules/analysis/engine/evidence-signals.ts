import type { EvidenceSignal, TopicStatistic } from './analysis.types';

const SIGNAL_SAMPLE_MINIMUM = 5;
const SIGNAL_DIFFERENCE = 0.15;

export function calculateSignals(topics: TopicStatistic[], overallRate: number | null): {
  strengths: EvidenceSignal[];
  weaknesses: EvidenceSignal[];
} {
  const strengths: EvidenceSignal[] = [];
  const weaknesses: EvidenceSignal[] = [];
  if (overallRate === null) return { strengths, weaknesses };

  for (const topic of topics) {
    if (topic.uniqueProblemsAttempted < SIGNAL_SAMPLE_MINIMUM || topic.solveRate === null) continue;
    const difference = topic.solveRate - overallRate;
    const signal: EvidenceSignal = {
      tag: topic.tag,
      classification: difference >= SIGNAL_DIFFERENCE ? 'relative_strength' : 'growth_area',
      evidence: {
        attemptedProblems: topic.uniqueProblemsAttempted,
        topicSolveRate: topic.solveRate,
        overallSolveRate: overallRate,
        differenceFromOverall: difference,
      },
    };
    if (difference >= SIGNAL_DIFFERENCE) strengths.push(signal);
    if (difference <= -SIGNAL_DIFFERENCE) weaknesses.push(signal);
  }
  return { strengths, weaknesses };
}
