import type { Pool } from 'pg';
import { inTransaction } from '../../database/transaction';
import { withDatabaseError } from '../../database/with-database-error';
import type { AiProviderId, CustomAiModel } from './model-catalog';

export type AiCredentialStatus = 'valid' | 'invalid';

export interface MaskedAiCredential {
  provider: AiProviderId;
  keyLast4: string;
  status: AiCredentialStatus;
  lastValidatedAt: string | null;
  baseUrl: string | null;
  customName: string | null;
  customModels: CustomAiModel[];
}

export interface StoredAiCredential extends MaskedAiCredential {
  encryptedKey: string;
  keyVersion: number;
}

export interface AiPreference {
  provider: AiProviderId;
  model: string;
}

export interface StoredAiCredentialForRotation {
  userId: string;
  provider: AiProviderId;
  encryptedKey: string;
  keyVersion: number;
}

export interface UpsertAiCredentialInput {
  provider: AiProviderId;
  encryptedKey: string;
  keyVersion: number;
  keyLast4: string;
  baseUrl: string | null;
  customName: string | null;
  customModels: CustomAiModel[];
}

interface CredentialRow {
  provider: AiProviderId;
  encrypted_key: string;
  key_version: number;
  key_last4: string;
  base_url: string | null;
  custom_name: string | null;
  custom_models: unknown;
  status: AiCredentialStatus;
  last_validated_at: Date | string | null;
}

function parseCustomModels(value: unknown): CustomAiModel[] {
  if (Array.isArray(value)) return value as CustomAiModel[];
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? (parsed as CustomAiModel[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toIso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function toMasked(row: CredentialRow): MaskedAiCredential {
  return {
    provider: row.provider,
    keyLast4: row.key_last4,
    status: row.status,
    lastValidatedAt: toIso(row.last_validated_at),
    baseUrl: row.base_url,
    customName: row.custom_name,
    customModels: parseCustomModels(row.custom_models),
  };
}

const MASKED_COLUMNS = `provider, key_last4, status, last_validated_at, base_url, custom_name, custom_models`;

function toRotationRow(row: {
  user_id: string;
  provider: AiProviderId;
  encrypted_key: string;
  key_version: number;
}): StoredAiCredentialForRotation {
  return {
    userId: row.user_id,
    provider: row.provider,
    encryptedKey: row.encrypted_key,
    keyVersion: row.key_version,
  };
}

export class PostgresAiSettingsRepository {
  constructor(private readonly pool: Pool) {}

  findAccount(userId: string): Promise<{ passwordHash: string | null } | null> {
    return withDatabaseError('ai_settings_account_lookup', async () => {
      const result = await this.pool.query<{ password_hash: string | null }>(
        'SELECT password_hash FROM users WHERE id = $1',
        [userId],
      );
      const row = result.rows[0];
      return row ? { passwordHash: row.password_hash } : null;
    });
  }

  listCredentials(userId: string): Promise<MaskedAiCredential[]> {
    return withDatabaseError('ai_credentials_list', async () => {
      const result = await this.pool.query<CredentialRow>(
        `SELECT ${MASKED_COLUMNS}
         FROM user_ai_credentials
         WHERE user_id = $1
         ORDER BY provider`,
        [userId],
      );
      return result.rows.map(toMasked);
    });
  }

  findCredential(userId: string, provider: AiProviderId): Promise<StoredAiCredential | null> {
    return withDatabaseError('ai_credential_find', async () => {
      const result = await this.pool.query<CredentialRow>(
        `SELECT provider, encrypted_key, key_version, key_last4, status,
                last_validated_at, base_url, custom_name, custom_models
         FROM user_ai_credentials
         WHERE user_id = $1 AND provider = $2`,
        [userId, provider],
      );
      const row = result.rows[0];
      if (!row) return null;
      return {
        ...toMasked(row),
        encryptedKey: row.encrypted_key,
        keyVersion: row.key_version,
      };
    });
  }

  upsertCredential(userId: string, input: UpsertAiCredentialInput): Promise<MaskedAiCredential> {
    return withDatabaseError('ai_credential_save', async () => {
      const result = await this.pool.query<CredentialRow>(
        `INSERT INTO user_ai_credentials (
           user_id, provider, encrypted_key, key_version, key_last4,
           base_url, custom_name, custom_models, status, last_validated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'valid', now())
         ON CONFLICT (user_id, provider) DO UPDATE SET
           encrypted_key = EXCLUDED.encrypted_key,
           key_version = EXCLUDED.key_version,
           key_last4 = EXCLUDED.key_last4,
           base_url = EXCLUDED.base_url,
           custom_name = EXCLUDED.custom_name,
           custom_models = EXCLUDED.custom_models,
           status = 'valid',
           last_validated_at = now(),
           updated_at = now()
         RETURNING ${MASKED_COLUMNS}`,
        [
          userId,
          input.provider,
          input.encryptedKey,
          input.keyVersion,
          input.keyLast4,
          input.baseUrl,
          input.customName,
          JSON.stringify(input.customModels),
        ],
      );
      return toMasked(result.rows[0]!);
    });
  }

  listCredentialsForRotation(): Promise<StoredAiCredentialForRotation[]> {
    return withDatabaseError('ai_credentials_rotation_list', async () => {
      const result = await this.pool.query<{
        user_id: string;
        provider: AiProviderId;
        encrypted_key: string;
        key_version: number;
      }>(
        `SELECT user_id, provider, encrypted_key, key_version
         FROM user_ai_credentials
         ORDER BY user_id, provider`,
      );
      return result.rows.map(toRotationRow);
    });
  }

  listCredentialsForRotationForUser(
    userId: string,
    currentKeyVersion: number,
  ): Promise<StoredAiCredentialForRotation[]> {
    return withDatabaseError('ai_credentials_rotation_list_user', async () => {
      const result = await this.pool.query<{
        user_id: string;
        provider: AiProviderId;
        encrypted_key: string;
        key_version: number;
      }>(
        `SELECT user_id, provider, encrypted_key, key_version
         FROM user_ai_credentials
         WHERE user_id = $1 AND key_version <> $2
         ORDER BY provider`,
        [userId, currentKeyVersion],
      );
      return result.rows.map(toRotationRow);
    });
  }

  updateCredentialEncryption(
    userId: string,
    provider: AiProviderId,
    encryptedKey: string,
    keyVersion: number,
    expectedEncryptedKey: string,
    expectedKeyVersion: number,
  ): Promise<boolean> {
    return withDatabaseError('ai_credential_reencrypt', async () => {
      const result = await this.pool.query(
        `UPDATE user_ai_credentials
         SET encrypted_key = $3, key_version = $4, updated_at = now()
         WHERE user_id = $1 AND provider = $2
           AND encrypted_key = $5 AND key_version = $6`,
        [userId, provider, encryptedKey, keyVersion, expectedEncryptedKey, expectedKeyVersion],
      );
      return result.rowCount === 1;
    });
  }

  deleteCredential(userId: string, provider: AiProviderId): Promise<void> {
    return withDatabaseError('ai_credential_delete', () => inTransaction(this.pool, async (client) => {
      await client.query(
        'DELETE FROM user_ai_credentials WHERE user_id = $1 AND provider = $2',
        [userId, provider],
      );
      await client.query(
        `UPDATE users SET ai_provider = NULL, ai_model = NULL, updated_at = now()
         WHERE id = $1 AND ai_provider = $2`,
        [userId, provider],
      );
    }));
  }

  getPreference(userId: string): Promise<AiPreference | null> {
    return withDatabaseError('ai_preference_read', async () => {
      const result = await this.pool.query<{ ai_provider: AiProviderId | null; ai_model: string | null }>(
        'SELECT ai_provider, ai_model FROM users WHERE id = $1',
        [userId],
      );
      const row = result.rows[0];
      if (!row?.ai_provider || !row.ai_model) return null;
      return { provider: row.ai_provider, model: row.ai_model };
    });
  }

  setPreference(userId: string, provider: AiProviderId, model: string): Promise<void> {
    return withDatabaseError('ai_preference_save', async () => {
      await this.pool.query(
        'UPDATE users SET ai_provider = $2, ai_model = $3, updated_at = now() WHERE id = $1',
        [userId, provider, model],
      );
    });
  }
}
