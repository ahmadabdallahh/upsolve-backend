import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { PostgresAnalysisShareRepository } from '../../modules/analysis/analysis-share.repository';
import { decryptShareToken, encryptShareToken } from '../../modules/analysis/analysis-share.crypto';

const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const token = 'share-token-value';

describe('PostgresAnalysisShareRepository expiry and deactivation checks', () => {
  it('creates shares with hashed and encrypted token and returns expiry metadata', async () => {
    const createdAt = '2026-01-03T10:16:00.000Z';
    const expiresAt = '2026-04-03T10:16:00.000Z';
    const tokenCiphertext = encryptShareToken(token);
    const query = jest.fn().mockResolvedValue({
      rows: [{ analysis_id: analysisId, token_ciphertext: tokenCiphertext, created_at: createdAt, expires_at: expiresAt }],
    });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);

    await expect(repository.createOrGet(analysisId, token)).resolves.toEqual({
      analysisId,
      token,
      createdAt,
      expiresAt,
    });

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('token_hash');
    expect(sql).toContain('token_ciphertext');
    expect(sql).not.toContain('analysis_id, token,');
    expect(sql).toContain("expires_at = now() + interval '90 days'");
    expect(sql).toContain('WHERE analysis_shares.expires_at <= now()');
    expect(values[0]).toBe(analysisId);
    expect(values[1]).not.toBe(token);
    expect(decryptShareToken(values[1] as string)).toBe(token);
    expect(values[2]).toBe(createHash('sha256').update(token).digest('hex'));
  });

  it('decrypts the ciphertext when loading a share by analysis id', async () => {
    const tokenCiphertext = encryptShareToken(token);
    const query = jest.fn().mockResolvedValue({
      rows: [{
        analysis_id: analysisId,
        token_ciphertext: tokenCiphertext,
        created_at: '2026-01-03T10:16:00.000Z',
        expires_at: '2026-04-03T10:16:00.000Z',
      }],
    });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);

    await expect(repository.findByAnalysisId(analysisId)).resolves.toMatchObject({ token });
    const [sql] = query.mock.calls[0] as [string];
    expect(sql).toContain('token_ciphertext');
    expect(sql).not.toContain(', token,');
  });

  it('degrades to null when stored share ciphertext cannot be decrypted after secret rotation', async () => {
    const oldCiphertext = encryptShareToken(token, 'old-share-secret-at-least-32-chars!!!');
    const query = jest.fn().mockResolvedValue({
      rows: [{
        analysis_id: analysisId,
        token_ciphertext: oldCiphertext,
        created_at: '2026-01-03T10:16:00.000Z',
        expires_at: '2026-04-03T10:16:00.000Z',
      }],
    });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);

    await expect(repository.findByAnalysisId(analysisId)).resolves.toBeNull();
  });

  it('regenerates an undecryptable existing share instead of failing with 500', async () => {
    const oldCiphertext = encryptShareToken(token, 'old-share-secret-at-least-32-chars!!!');
    const createdAt = '2026-01-03T10:16:00.000Z';
    const expiresAt = '2026-04-03T10:16:00.000Z';
    let call = 0;
    const query = jest.fn(async (_sql: string, values?: unknown[]) => {
      call += 1;
      if (call === 1) return { rows: [] };
      if (call === 2) {
        return {
          rows: [{
            analysis_id: analysisId,
            token_ciphertext: oldCiphertext,
            created_at: createdAt,
            expires_at: expiresAt,
          }],
        };
      }
      return {
        rows: [{
          analysis_id: analysisId,
          token_ciphertext: values?.[1] as string,
          created_at: createdAt,
          expires_at: expiresAt,
        }],
      };
    });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);
    const newToken = 'fresh-share-token';

    await expect(repository.createOrGet(analysisId, newToken)).resolves.toMatchObject({
      analysisId,
      token: newToken,
    });
    const update = query.mock.calls[2] as [string, unknown[]];
    expect(update[0]).toContain('UPDATE analysis_shares');
    expect(update[0]).toContain('token_ciphertext = $2');
    expect(update[1]?.[0]).toBe(analysisId);
    expect(decryptShareToken(update[1]?.[1] as string)).toBe(newToken);
  });

  it('looks up public shares by hash with expiry and active-owner predicates', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);

    await expect(repository.findByToken(token)).resolves.toBeNull();

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('JOIN users u ON u.id = a.user_id');
    expect(sql).toContain('s.expires_at > now()');
    expect(sql).toContain('u.deactivated_at IS NULL');
    expect(sql).toContain('s.token_hash = $1');
    expect(sql).not.toContain('s.token =');
    expect(values).toEqual([createHash('sha256').update(token).digest('hex')]);
  });
});
