/**
 * Domain-level errors for consistent error handling across Mivra.
 */

export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class NotFoundError extends DomainError {
  constructor(entity: string, id: string) {
    super('NOT_FOUND', `${entity} not found: ${id}`, 404);
  }
}

export class ValidationError extends DomainError {
  constructor(field: string, message: string) {
    super('VALIDATION_ERROR', `Invalid ${field}: ${message}`, 400);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message: string) {
    super('FORBIDDEN', message, 403);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message: string) {
    super('UNAUTHORIZED', message, 401);
  }
}

export class RateLimitError extends DomainError {
  constructor(remaining?: number, retryAfterSeconds?: number) {
    const message = remaining !== undefined
      ? `Rate limit exceeded. ${remaining} requests remaining.`
      : 'Rate limit exceeded.';
    super('RATE_LIMIT', message, 429, { remaining, retryAfterSeconds });
  }
}
