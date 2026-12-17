import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import {
  defaultPreferences,
  type NotificationPreferences,
  type PreferencesRepository,
  type UserPreferences,
} from './preferences.types';

interface PreferencesRow {
  theme: UserPreferences['theme'];
  language: UserPreferences['language'];
  timezone: string;
  date_format: UserPreferences['dateFormat'];
  default_landing_page: UserPreferences['defaultLandingPage'];
  table_density: UserPreferences['tableDensity'];
  default_analysis_status: UserPreferences['defaultAnalysisStatus'];
  notifications: Partial<NotificationPreferences> | null;
}

const COLUMNS = `theme, language, timezone, date_format, default_landing_page,
  table_density, default_analysis_status, notifications`;

export class PostgresPreferencesRepository implements PreferencesRepository {
  constructor(private readonly pool: Pool) {}

  get(userId: string): Promise<UserPreferences | null> {
    return withDatabaseError('user_preferences_lookup', async () => {
      const result = await this.pool.query<PreferencesRow>(
        `SELECT ${COLUMNS} FROM user_preferences WHERE user_id = $1`,
        [userId],
      );
      return result.rows[0] ? toPreferences(result.rows[0]) : null;
    });
  }

  upsert(userId: string, preferences: UserPreferences): Promise<UserPreferences> {
    return withDatabaseError('user_preferences_upsert', async () => {
      const result = await this.pool.query<PreferencesRow>(
        `INSERT INTO user_preferences
           (user_id, theme, language, timezone, date_format, default_landing_page,
            table_density, default_analysis_status, notifications, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, now())
         ON CONFLICT (user_id) DO UPDATE SET
           theme = EXCLUDED.theme,
           language = EXCLUDED.language,
           timezone = EXCLUDED.timezone,
           date_format = EXCLUDED.date_format,
           default_landing_page = EXCLUDED.default_landing_page,
           table_density = EXCLUDED.table_density,
           default_analysis_status = EXCLUDED.default_analysis_status,
           notifications = EXCLUDED.notifications,
           updated_at = now()
         RETURNING ${COLUMNS}`,
        [
          userId,
          preferences.theme,
          preferences.language,
          preferences.timezone,
          preferences.dateFormat,
          preferences.defaultLandingPage,
          preferences.tableDensity,
          preferences.defaultAnalysisStatus,
          JSON.stringify(preferences.notifications),
        ],
      );
      return result.rows[0] ? toPreferences(result.rows[0]) : preferences;
    });
  }

  reset(userId: string): Promise<void> {
    return withDatabaseError('user_preferences_reset', async () => {
      await this.pool.query('DELETE FROM user_preferences WHERE user_id = $1', [userId]);
    });
  }
}

function toPreferences(row: PreferencesRow): UserPreferences {
  const defaults = defaultPreferences();
  return {
    theme: row.theme,
    language: row.language,
    timezone: row.timezone,
    dateFormat: row.date_format,
    defaultLandingPage: row.default_landing_page,
    tableDensity: row.table_density,
    defaultAnalysisStatus: row.default_analysis_status,
    notifications: {
      ...defaults.notifications,
      ...(row.notifications ?? {}),
    },
  };
}
