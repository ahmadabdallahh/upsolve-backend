import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { PostgresAnalysisShareRepository } from '../../modules/analysis/analysis-share.repository';

const analysisId = 'a1b2c3d4-e5f6-47a8-9b0c-1d2e3f4a5b6c';
const token = 'share-token-value';

describe('PostgresAnalysisShareRepository expiry and deactivation checks', () => {
  it('creates shares with a hashed token and returns expiry metadata', async () => {
    const createdAt = '2026-01-03T10:16:00.000Z';
    const expiresAt = '2026-04-03T10:16:00.000Z';
    const query = jest.fn().mockResolvedValue({
      rows: [{ analysis_id: analysisId, token, created_at: createdAt, expires_at: expiresAt }],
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
    expect(sql).toContain("expires_at = now() + interval '90 days'");
    expect(sql).toContain('WHERE analysis_shares.expires_at <= now()');
    expect(values).toEqual([
      analysisId,
      token,
      createHash('sha256').update(token).digest('hex'),
    ]);
  });

  it('looks up public shares by hash with expiry and active-owner predicates', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const repository = new PostgresAnalysisShareRepository({ query } as unknown as Pool);

    await expect(repository.findByToken(token)).resolves.toBeNull();

    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('JOIN users u ON u.id = a.user_id');
    expect(sql).toContain('s.expires_at > now()');
    expect(sql).toContain('u.deactivated_at IS NULL');
    expect(sql).toContain('s.token_hash = $2');
    expect(sql).toContain('s.token_hash IS NULL AND s.token = $1');
    expect(values).toEqual([token, createHash('sha256').update(token).digest('hex')]);
  });
});
