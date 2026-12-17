'use strict';

/**
 * Application error hierarchy. Anything thrown that is an AppError is considered
 * "operational": its message is safe to return to the client.
 */
class AppError extends Error {
  constructor(message, { statusCode = 500, code = 'INTERNAL_ERROR', errors, cause } = {}) {
    super(message, { cause });
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.errors = errors;
    this.isOperational = true;
  }
}

class BadRequestError extends AppError {
  constructor(message = 'Bad request', opts = {}) {
    super(message, { statusCode: 400, code: 'BAD_REQUEST', ...opts });
  }
}

class ValidationError extends AppError {
  /** @param {{field: string, message: string}[]} errors */
  constructor(errors = [], message = 'Validation failed') {
    super(message, { statusCode: 422, code: 'VALIDATION_ERROR', errors });
  }
}

class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', opts = {}) {
    super(message, { statusCode: 401, code: 'UNAUTHORIZED', ...opts });
  }
}

class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action', opts = {}) {
    super(message, { statusCode: 403, code: 'FORBIDDEN', ...opts });
  }
}

class NotFoundError extends AppError {
  constructor(entity = 'Resource', opts = {}) {
    super(`${entity} not found`, { statusCode: 404, code: 'NOT_FOUND', ...opts });
  }
}

class ConflictError extends AppError {
  constructor(message = 'Resource conflict', opts = {}) {
    super(message, { statusCode: 409, code: 'CONFLICT', ...opts });
  }
}

class PayloadTooLargeError extends AppError {
  constructor(message = 'Payload too large') {
    super(message, { statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
}

class TooManyRequestsError extends AppError {
  constructor(message = 'Too many requests, please try again later') {
    super(message, { statusCode: 429, code: 'TOO_MANY_REQUESTS' });
  }
}

class ServiceUnavailableError extends AppError {
  constructor(message = 'Service temporarily unavailable') {
    super(message, { statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
  }
}

module.exports = {
  AppError,
  BadRequestError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  PayloadTooLargeError,
  TooManyRequestsError,
  ServiceUnavailableError,
};
