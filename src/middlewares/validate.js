'use strict';

const { ValidationError } = require('../utils/errors');

function toFieldErrors(zodError, location) {
  return zodError.issues.map((issue) => ({
    field: issue.path.length ? issue.path.join('.') : location,
    message: issue.message,
    location,
  }));
}

/**
 * Validates and coerces request input with zod schemas. Parsed values are exposed on
 * req.validated.{body,query,params}; unknown body keys are stripped.
 */
function validate(schemas = {}) {
  return (req, res, next) => {
    req.validated = req.validated || {};
    const errors = [];
    for (const location of ['params', 'query', 'body']) {
      const schema = schemas[location];
      if (!schema) continue;
      const input = location === 'body' ? (req.body ?? {}) : req[location];
      const result = schema.safeParse(input);
      if (result.success) req.validated[location] = result.data;
      else errors.push(...toFieldErrors(result.error, location));
    }
    if (errors.length) return next(new ValidationError(errors));
    return next();
  };
}

module.exports = { validate, toFieldErrors };
