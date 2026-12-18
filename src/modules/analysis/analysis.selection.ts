import { z } from 'zod';
import type { NormalizedRatingChange, NormalizedSubmission } from '../codeforces/normalizer';

const CALENDAR_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SECONDS_PER_DAY = 86_400;

function isRealCalendarDate(value: string): boolean {
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

const calendarDateSchema = z
  .string()
  .regex(CALENDAR_DATE_PATTERN, 'Must use YYYY-MM-DD.')
  .refine(isRealCalendarDate, 'Must be a real UTC calendar date.');

const contestSelectionSchema = z.strictObject({
  contestIds: z
    .array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER))
    .min(1)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, 'contestIds must be unique.'),
}).transform(({ contestIds }) => ({
  contestIds: [...contestIds].sort((left, right) => left - right),
}));

const dateRangeSelectionSchema = z.strictObject({
  dateRange: z
    .strictObject({
      from: calendarDateSchema,
      to: calendarDateSchema,
    })
    .superRefine((range, context) => {
      if (range.from > range.to) {
        context.addIssue({
          code: 'custom',
          path: ['to'],
          message: 'from must be before or equal to to.',
        });
      }
    }),
});

export const analysisSelectionSchema = z.union([
  contestSelectionSchema,
  dateRangeSelectionSchema,
]);

export type AnalysisSelection = z.infer<typeof analysisSelectionSchema>;

export interface SelectionDateRangeSeconds {
  startInclusiveSeconds: number;
  endExclusiveSeconds: number;
}

export function selectionDateRangeSeconds(
  range: { from: string; to: string },
): SelectionDateRangeSeconds {
  return {
    startInclusiveSeconds: utcDateStartSeconds(range.from),
    endExclusiveSeconds: utcDateStartSeconds(range.to) + SECONDS_PER_DAY,
  };
}

export function applyAnalysisSelection(
  selection: AnalysisSelection,
  submissions: NormalizedSubmission[],
  ratingChanges: NormalizedRatingChange[],
): { submissions: NormalizedSubmission[]; ratingChanges: NormalizedRatingChange[] } {
  if ('contestIds' in selection) {
    const contestIds = new Set(selection.contestIds);
    return {
      submissions: submissions.filter((submission) =>
        submission.contestId !== null && contestIds.has(submission.contestId)),
      ratingChanges: ratingChanges.filter((change) => contestIds.has(change.contestId)),
    };
  }

  const { startInclusiveSeconds, endExclusiveSeconds } = selectionDateRangeSeconds(selection.dateRange);
  return {
    submissions: submissions.filter(({ creationTimeSeconds }) =>
      creationTimeSeconds >= startInclusiveSeconds && creationTimeSeconds < endExclusiveSeconds),
    ratingChanges: ratingChanges.filter(({ ratingUpdateTimeSeconds }) =>
      ratingUpdateTimeSeconds >= startInclusiveSeconds
      && ratingUpdateTimeSeconds < endExclusiveSeconds),
  };
}

function utcDateStartSeconds(value: string): number {
  const [yearText, monthText, dayText] = value.split('-');
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(Number(yearText), Number(monthText) - 1, Number(dayText));
  return date.getTime() / 1000;
}
