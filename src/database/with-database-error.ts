import { DatabaseError, HttpError } from '../utils/application-error';
import { logger } from '../utils/logger';

export async function withDatabaseError<T>(operation: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    logger.error(`database.${operation}_failed`, {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
    throw new DatabaseError();
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}
