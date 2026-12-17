export const PREFERENCE_THEMES = ['system', 'light', 'dark'] as const;
export const PREFERENCE_LANGUAGES = ['en', 'ar'] as const;
export const PREFERENCE_DATE_FORMATS = ['mdy', 'dmy', 'ymd'] as const;
export const PREFERENCE_LANDING_PAGES = ['dashboard', 'settings'] as const;
export const PREFERENCE_TABLE_DENSITIES = ['compact', 'comfortable'] as const;
export const PREFERENCE_ANALYSIS_STATUSES = ['all', 'completed', 'failed', 'cancelled'] as const;

export type PreferenceTheme = (typeof PREFERENCE_THEMES)[number];
export type PreferenceLanguage = (typeof PREFERENCE_LANGUAGES)[number];
export type PreferenceDateFormat = (typeof PREFERENCE_DATE_FORMATS)[number];
export type PreferenceLandingPage = (typeof PREFERENCE_LANDING_PAGES)[number];
export type PreferenceTableDensity = (typeof PREFERENCE_TABLE_DENSITIES)[number];
export type PreferenceAnalysisStatus = (typeof PREFERENCE_ANALYSIS_STATUSES)[number];

export interface NotificationPreferences {
  securityAlerts: boolean;
  analysisEmails: boolean;
  weeklySummary: boolean;
  productUpdates: boolean;
  mentions: boolean;
}

export type PartialNotificationPreferences = Partial<NotificationPreferences>;

export interface UserPreferences {
  theme: PreferenceTheme;
  language: PreferenceLanguage;
  timezone: string;
  dateFormat: PreferenceDateFormat;
  defaultLandingPage: PreferenceLandingPage;
  tableDensity: PreferenceTableDensity;
  defaultAnalysisStatus: PreferenceAnalysisStatus;
  notifications: NotificationPreferences;
}

export function defaultPreferences(): UserPreferences {
  return {
    theme: 'system',
    language: 'en',
    timezone: 'UTC',
    dateFormat: 'mdy',
    defaultLandingPage: 'dashboard',
    tableDensity: 'comfortable',
    defaultAnalysisStatus: 'all',
    notifications: {
      securityAlerts: true,
      analysisEmails: true,
      weeklySummary: true,
      productUpdates: true,
      mentions: true,
    },
  };
}

export type UpdatePreferencesInput = Partial<Omit<UserPreferences, 'notifications'>> & {
  notifications?: PartialNotificationPreferences;
};

export interface PreferencesRepository {
  get(userId: string): Promise<UserPreferences | null>;
  patch(userId: string, input: UpdatePreferencesInput): Promise<UserPreferences | null>;
  reset(userId: string): Promise<void>;
}
