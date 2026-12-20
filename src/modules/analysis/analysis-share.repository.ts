import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { withDatabaseError } from '../../database/with-database-error';
import { toAnalysisRecord, type AnalysisRecordRow } from './analysis.mapper';
import { decryptShareToken, encryptShareToken } from './analysis-share.crypto';
import type { AnalysisRecord, AnalysisShareRecord, AnalysisShareRepository } from './analysis.types';

export class PostgresAnalysisShareRepository implements AnalysisShareRepository {
  constructor(private readonly pool: Pool) {}

  async createOrGet(analysisId: string, token: string): Promise<AnalysisShareRecord> {
    return withDatabaseError('analysis_share_create', async () => {
      const tokenHash = hashShareToken(token);
      const tokenCiphertext = encryptShareToken(token);
      const inserted = await this.pool.query<ShareRow>(
        `INSERT INTO analysis_shares (analysis_id, token_ciphertext, token_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (analysis_id) DO UPDATE SET
           token_ciphertext = EXCLUDED.token_ciphertext,
           token_hash = EXCLUDED.token_hash,
           created_at = now(),
           expires_at = now() + interval '90 days'
         WHERE analysis_shares.expires_at <= now()
         RETURNING analysis_id, token_ciphertext, created_at, expires_at`,
        [analysisId, tokenCiphertext, tokenHash],
      );
      if (inserted.rows[0]) return toShareRecord(inserted.rows[0]);
      const result = await this.pool.query<ShareRow>(
        `SELECT analysis_id, token_ciphertext, created_at, expires_at
         FROM analysis_shares WHERE analysis_id = $1`,
        [analysisId],
      );
      const row = result.rows[0];
      if (!row) throw new Error('Share insert did not return a row.');
      try {
        return toShareRecord(row);
      } catch {
        // Why: a rotated TOKEN_HMAC_SECRET makes old ciphertext undecryptable; regenerate it instead of 500ing forever.
        const regenerated = await this.pool.query<ShareRow>(
          `UPDATE analysis_shares
           SET token_ciphertext = $2, token_hash = $3, created_at = now(),
             expires_at = now() + interval '90 days'
           WHERE analysis_id = $1
           RETURNING analysis_id, token_ciphertext, created_at, expires_at`,
          [analysisId, tokenCiphertext, tokenHash],
        );
        const updated = regenerated.rows[0];
        if (!updated) throw new Error('Share regeneration did not return a row.');
        return toShareRecord(updated);
      }
    });
  }

  findByAnalysisId(analysisId: string): Promise<AnalysisShareRecord | null> {
    return withDatabaseError('analysis_share_find_by_analysis', async () => {
      const result = await this.pool.query<ShareRow>(
        `SELECT analysis_id, token_ciphertext, created_at, expires_at
         FROM analysis_shares WHERE analysis_id = $1`,
        [analysisId],
      );
      const row = result.rows[0];
      if (!row) return null;
      try {
        return toShareRecord(row);
      } catch {
        // Why: owner GET degrades to "not shared" so a secret rotation never permanently breaks the endpoint.
        return null;
      }
    });
  }

  revoke(analysisId: string): Promise<void> {
    return withDatabaseError('analysis_share_revoke', async () => {
      await this.pool.query('DELETE FROM analysis_shares WHERE analysis_id = $1', [analysisId]);
    });
  }

  findByToken(token: string): Promise<AnalysisRecord | null> {
    return withDatabaseError('analysis_share_lookup', async () => {
      const tokenHash = hashShareToken(token);
      const result = await this.pool.query<AnalysisRecordRow>(
        `SELECT a.id, a.user_id, a.codeforces_username, a.selection, a.status, a.full_content, a.error_code,
          a.started_at, a.completed_at, a.created_at
         FROM analysis_shares s
         JOIN analyses a ON a.id = s.analysis_id
         JOIN users u ON u.id = a.user_id
         WHERE s.token_hash = $1
           AND s.expires_at > now()
           AND a.status = 'completed'
           AND u.deactivated_at IS NULL`,
        [tokenHash],
      );
      return result.rows[0] ? toAnalysisRecord(result.rows[0]) : null;
    });
  }
}

interface ShareRow {
  analysis_id: string;
  token_ciphertext: string;
  created_at: Date | string;
  expires_at: Date | string;
}

function hashShareToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function toShareRecord(row: ShareRow): AnalysisShareRecord {
  return {
    analysisId: row.analysis_id,
    token: decryptShareToken(row.token_ciphertext),
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
