import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import {
  defaultPreferences,
  type NotificationPreferences,
  type PreferencesRepository,
  type UpdatePreferencesInput,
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

  patch(userId: string, input: UpdatePreferencesInput): Promise<UserPreferences | null> {
    return withDatabaseError('user_preferences_patch', async () => {
      const defaults = defaultPreferences();
      const patchNotifications = input.notifications ?? {};
      const insertNotifications = { ...defaults.notifications, ...patchNotifications };
      const result = await this.pool.query<PreferencesRow>(
        `INSERT INTO user_preferences
           (user_id, theme, language, timezone, date_format, default_landing_page,
            table_density, default_analysis_status, notifications, updated_at)
         SELECT $1::uuid,
                COALESCE($2::text, 'system'),
                COALESCE($3::text, 'en'),
                COALESCE($4::text, 'UTC'),
                COALESCE($5::text, 'mdy'),
                COALESCE($6::text, 'dashboard'),
                COALESCE($7::text, 'comfortable'),
                COALESCE($8::text, 'all'),
                $10::jsonb,
                now()
         WHERE EXISTS (SELECT 1 FROM users WHERE id = $1::uuid)
         ON CONFLICT (user_id) DO UPDATE SET
           theme = COALESCE($2::text, user_preferences.theme),
           language = COALESCE($3::text, user_preferences.language),
           timezone = COALESCE($4::text, user_preferences.timezone),
           date_format = COALESCE($5::text, user_preferences.date_format),
           default_landing_page = COALESCE($6::text, user_preferences.default_landing_page),
           table_density = COALESCE($7::text, user_preferences.table_density),
           default_analysis_status = COALESCE($8::text, user_preferences.default_analysis_status),
           notifications = user_preferences.notifications || $9::jsonb,
           updated_at = now()
         RETURNING ${COLUMNS}`,
        [
          userId,
          input.theme ?? null,
          input.language ?? null,
          input.timezone ?? null,
          input.dateFormat ?? null,
          input.defaultLandingPage ?? null,
          input.tableDensity ?? null,
          input.defaultAnalysisStatus ?? null,
          JSON.stringify(patchNotifications),
          JSON.stringify(insertNotifications),
        ],
      );
      return result.rows[0] ? toPreferences(result.rows[0]) : null;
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
