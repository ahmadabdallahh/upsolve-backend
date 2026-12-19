import { DatabaseError, HttpError } from '../utils/application-error';
import { errorLogFields, logger } from '../utils/logger';

export async function withDatabaseError<T>(operation: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpError) throw error;
    logger.error(`database.${operation}_failed`, errorLogFields(error));
    throw new DatabaseError();
  }
}

export function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

export function isUniqueViolation(error: unknown): boolean {
  return pgErrorCode(error) === '23505';
}

export function isDeadlockDetected(error: unknown): boolean {
  return pgErrorCode(error) === '40P01';
}

export function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23503';
}
