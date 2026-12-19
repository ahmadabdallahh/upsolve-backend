import { z } from 'zod';

// Plain-text contract for AI free text: single-line strings with no '<',
// C0/C1 control characters, or Unicode bidirectional control characters.
export const AI_TEXT_FORBIDDEN_PATTERN = /[<\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

export function isPlainAiText(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !AI_TEXT_FORBIDDEN_PATTERN.test(trimmed);
}

export function stripAiTextCharacters(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function plainTextSchema(max: number) {
  return z.string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (value) => !AI_TEXT_FORBIDDEN_PATTERN.test(value),
      { message: 'Must be single-line plain text without <, control, or bidirectional characters.' },
    );
}
