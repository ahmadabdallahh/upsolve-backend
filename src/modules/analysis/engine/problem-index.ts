import { isDeepStrictEqual } from 'node:util';
import { AnalysisError } from '../../../utils/application-error';
import type { NormalizedSubmission } from '../../codeforces/normalizer';

export interface ProblemRecord {
  identity: string;
  submissions: NormalizedSubmission[];
  tags: Set<string>;
  rating: number | null;
}

export interface ChunkedAnalysisOptions {
  chunkSize?: number;
  signal?: AbortSignal;
  yieldFn?: () => Promise<void>;
}

export const DEFAULT_ANALYSIS_CHUNK_SIZE = 2_000;

export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

export function uniqueSubmissions(input: NormalizedSubmission[]): NormalizedSubmission[] {
  const byId = new Map<number, NormalizedSubmission>();
  for (const submission of input) {
    const previous = byId.get(submission.id);
    if (previous && !isDeepStrictEqual(previous, submission)) {
      throw new AnalysisError('CONFLICTING_SUBMISSION_ID');
    }
    byId.set(submission.id, submission);
  }
  return [...byId.values()].sort(compareSubmissions);
}

export async function uniqueSubmissionsAsync(
  input: NormalizedSubmission[],
  options: ChunkedAnalysisOptions = {},
): Promise<NormalizedSubmission[]> {
  const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_ANALYSIS_CHUNK_SIZE);
  const yieldFn = options.yieldFn ?? yieldToEventLoop;
  const byId = new Map<number, NormalizedSubmission>();
  for (let index = 0; index < input.length; index += 1) {
    const submission = input[index]!;
    const previous = byId.get(submission.id);
    if (previous && !isDeepStrictEqual(previous, submission)) {
      throw new AnalysisError('CONFLICTING_SUBMISSION_ID');
    }
    byId.set(submission.id, submission);
    if ((index + 1) % chunkSize === 0) {
      options.signal?.throwIfAborted();
      await yieldFn();
    }
  }
  options.signal?.throwIfAborted();
  return [...byId.values()].sort(compareSubmissions);
}

export function indexProblems(submissions: NormalizedSubmission[]): Map<string, ProblemRecord> {
  const problems = new Map<string, ProblemRecord>();
  for (const submission of submissions) {
    addProblemSubmission(problems, submission);
  }
  return problems;
}

export async function indexProblemsAsync(
  submissions: NormalizedSubmission[],
  options: ChunkedAnalysisOptions = {},
): Promise<Map<string, ProblemRecord>> {
  const chunkSize = Math.max(1, options.chunkSize ?? DEFAULT_ANALYSIS_CHUNK_SIZE);
  const yieldFn = options.yieldFn ?? yieldToEventLoop;
  const problems = new Map<string, ProblemRecord>();
  for (let index = 0; index < submissions.length; index += 1) {
    addProblemSubmission(problems, submissions[index]!);
    if ((index + 1) % chunkSize === 0) {
      options.signal?.throwIfAborted();
      await yieldFn();
    }
  }
  options.signal?.throwIfAborted();
  return problems;
}

function addProblemSubmission(
  problems: Map<string, ProblemRecord>,
  submission: NormalizedSubmission,
): void {
  if (!submission.problemIdentity) return;
  let problem = problems.get(submission.problemIdentity);
  if (!problem) {
    problem = { identity: submission.problemIdentity, submissions: [], tags: new Set(), rating: null };
    problems.set(submission.problemIdentity, problem);
  }
  problem.submissions.push(submission);
  submission.tags.forEach((tag) => problem.tags.add(tag));
  if (problem.rating === null && Number.isInteger(submission.rating)) problem.rating = submission.rating;
}

export function compareSubmissions(left: NormalizedSubmission, right: NormalizedSubmission): number {
  return left.creationTimeSeconds - right.creationTimeSeconds || left.id - right.id;
}
