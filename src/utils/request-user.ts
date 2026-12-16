import type { Request } from 'express';
import { AuthenticationError } from './application-error';

export function getUserId(request: Pick<Request, 'auth'>): string {
  const userId = request.auth?.userId;
  if (!userId) throw new AuthenticationError();
  return userId;
}
