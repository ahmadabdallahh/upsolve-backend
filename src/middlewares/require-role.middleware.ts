import type { RequestHandler } from 'express';
import { AuthenticationError, ForbiddenError } from '../utils/application-error';
import { isActiveVerified } from '../modules/rbac/rbac.rules';
import type { RoleLookup, UserRole } from '../modules/rbac/rbac.types';

export function createRequireRole(lookup: RoleLookup): (role: UserRole) => RequestHandler {
  return (role) => async (request, _response, next) => {
    try {
      const userId = request.auth?.userId;
      if (!userId) throw new AuthenticationError();
      const state = await lookup.findAccessState(userId);
      if (!state) throw new AuthenticationError();
      if (state.role !== role || !isActiveVerified(state)) {
        throw new ForbiddenError();
      }
      request.auth = { userId, role: state.role };
      next();
    } catch (error) {
      next(error);
    }
  };
}
