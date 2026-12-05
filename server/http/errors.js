/**
 * Typed HTTP error hierarchy mapped cleanly by server/app.js.
 */
export class HttpError extends Error {
  constructor(statusCode, message, { code = null, details = null } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    if (code) this.code = code;
    if (details) this.details = details;
  }
}

export class BadRequestError extends HttpError {
  constructor(message = 'Bad request', opts) {
    super(400, message, { code: 'BAD_REQUEST', ...opts });
  }
}

export class UnauthorizedError extends HttpError {
  constructor(message = 'Unauthorized', opts) {
    super(401, message, { code: 'UNAUTHORIZED', ...opts });
  }
}

export class ForbiddenError extends HttpError {
  constructor(message = 'Forbidden', opts) {
    super(403, message, { code: 'FORBIDDEN', ...opts });
  }
}

export class NotFoundError extends HttpError {
  constructor(message = 'Not found', opts) {
    super(404, message, { code: 'NOT_FOUND', ...opts });
  }
}

export class ConflictError extends HttpError {
  constructor(message = 'Conflict', opts) {
    super(409, message, { code: 'CONFLICT', ...opts });
  }
}

export class PayloadTooLargeError extends HttpError {
  constructor(message = 'Payload too large', opts) {
    super(413, message, { code: 'PAYLOAD_TOO_LARGE', ...opts });
  }
}

export function isHttpError(err) {
  return err instanceof HttpError || (typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600);
}
