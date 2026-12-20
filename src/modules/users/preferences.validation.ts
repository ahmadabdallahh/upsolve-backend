import { z } from 'zod';
import {
  PREFERENCE_ANALYSIS_STATUSES,
  PREFERENCE_DATE_FORMATS,
  PREFERENCE_LANDING_PAGES,
  PREFERENCE_LANGUAGES,
  PREFERENCE_TABLE_DENSITIES,
  PREFERENCE_THEMES,
} from './preferences.types';

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

const notificationsSchema = z.strictObject({
  securityAlerts: z.boolean().optional(),
  analysisEmails: z.boolean().optional(),
  weeklySummary: z.boolean().optional(),
  productUpdates: z.boolean().optional(),
  mentions: z.boolean().optional(),
});

export const updatePreferencesSchema = z.strictObject({
  theme: z.enum(PREFERENCE_THEMES).optional(),
  language: z.enum(PREFERENCE_LANGUAGES).optional(),
  timezone: z.string().trim().min(1).max(64).refine(isValidTimeZone, 'Invalid IANA timezone.').optional(),
  dateFormat: z.enum(PREFERENCE_DATE_FORMATS).optional(),
  defaultLandingPage: z.enum(PREFERENCE_LANDING_PAGES).optional(),
  tableDensity: z.enum(PREFERENCE_TABLE_DENSITIES).optional(),
  defaultAnalysisStatus: z.enum(PREFERENCE_ANALYSIS_STATUSES).optional(),
  notifications: notificationsSchema.optional(),
});

export const unsubscribeTokenSchema = z.string().trim().min(1).max(1024);

export const unsubscribeQuerySchema = z.object({
  token: unsubscribeTokenSchema.optional(),
});

export const unsubscribeBodySchema = z.strictObject({
  token: unsubscribeTokenSchema,
});
