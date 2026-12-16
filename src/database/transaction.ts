import type { Pool, PoolClient } from 'pg';
import { DatabaseError } from '../utils/application-error';
import { logger } from '../utils/logger';

export async function inTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let destroyClient = false;

  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      destroyClient = true;
      logger.error('database.rollback_failed', {
        errorName: rollbackError instanceof Error ? rollbackError.name : 'UnknownError',
      });
      throw new DatabaseError();
    }
    throw error;
  } finally {
    client.release(destroyClient);
  }
}
