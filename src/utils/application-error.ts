export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class AuthenticationError extends HttpError {
  constructor(code = 'AUTH_REQUIRED', message = 'Authentication is required.') {
    super(401, code, message);
  }
}

export class ForbiddenError extends HttpError {
  constructor(code = 'FORBIDDEN', message = 'You do not have permission to perform this action.') {
    super(403, code, message);
  }
}

export class ConflictError extends HttpError {
  constructor(code = 'CONFLICT', message = 'The requested operation conflicts with current state.') {
    super(409, code, message);
  }
}

export class NotFoundError extends HttpError {
  constructor() {
    super(404, 'NOT_FOUND', 'Resource not found.');
  }
}

export class CodeforcesError extends HttpError {
  constructor(code = 'CODEFORCES_UNAVAILABLE', status = 502) {
    super(status, code, 'Codeforces could not complete the request.');
  }
}

export class AIProviderError extends HttpError {
  constructor(
    code = 'AI_PROVIDER_UNAVAILABLE',
    status = 502,
    readonly retryable = true,
    details?: unknown,
  ) {
    super(status, code, 'The analysis provider could not complete the request.', details);
  }
}

export class DatabaseError extends HttpError {
  constructor() {
    super(500, 'DATABASE_ERROR', 'A database operation failed.');
  }
}

export class AnalysisError extends HttpError {
  constructor(code = 'ANALYSIS_FAILED') {
    super(500, code, 'Analysis could not be completed.');
  }
}
