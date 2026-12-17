'use strict';

const multer = require('multer');
const mongoose = require('../database/mongoose');
const env = require('../config/env');
const logger = require('../utils/logger');
const { failure } = require('../utils/response');
const {
  AppError,
  BadRequestError,
  ConflictError,
  ValidationError,
  PayloadTooLargeError,
  ServiceUnavailableError,
} = require('../utils/errors');

const MONGO_DUPLICATE_KEY = 11000;
const MONGO_DOCUMENT_VALIDATION_FAILED = 121;
const MONGO_WRITE_CONFLICT = 112;

/** Fields of a duplicate key error, without the tenant column (an internal detail). */
function duplicateFields(err) {
  const fields = Object.keys(err.keyValue || err.keyPattern || {}).filter((f) => f !== 'organizationId');
  return fields.length ? fields : ['value'];
}

/** Maps library errors (Mongoose, MongoDB driver, Multer, body-parser) to application errors. */
function normalize(err) {
  if (err instanceof AppError) return err;

  if (err instanceof mongoose.Error.ValidationError) {
    return new ValidationError(
      Object.values(err.errors).map((e) => ({ field: e.path, message: e.message.replace(/^Path /, '') })),
    );
  }
  if (err instanceof mongoose.Error.CastError) {
    return new BadRequestError(`Invalid value for ${err.path}`, {
      errors: [{ field: err.path, message: `Invalid ${err.kind}` }],
    });
  }
  if (err instanceof mongoose.Error.VersionError) {
    return new ConflictError('The record was modified concurrently, please retry', { code: 'RETRYABLE_CONFLICT' });
  }
  if (err instanceof mongoose.Error.StrictModeError) return new BadRequestError(err.message);

  const code = err.code ?? err.cause?.code;
  if (code === MONGO_DUPLICATE_KEY) {
    const fields = duplicateFields(err.cause?.code ? err.cause : err);
    return new ConflictError('A record with the same value already exists', {
      code: 'DUPLICATE',
      errors: fields.map((field) => ({ field, message: `${field} must be unique` })),
    });
  }
  if (code === MONGO_DOCUMENT_VALIDATION_FAILED) {
    return new ConflictError('The operation would violate a data integrity rule', { code: 'INTEGRITY_VIOLATION' });
  }
  if (code === MONGO_WRITE_CONFLICT || err.errorLabels?.includes?.('TransientTransactionError')) {
    return new ConflictError('The resource is busy, please retry', { code: 'RETRYABLE_CONFLICT' });
  }
  if (['MongoNetworkError', 'MongoServerSelectionError', 'MongoNotConnectedError'].includes(err.name)) {
    return new ServiceUnavailableError('Database is temporarily unavailable');
  }

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') return new PayloadTooLargeError('File exceeds the maximum allowed size');
    if (err.code === 'LIMIT_FILE_COUNT') return new BadRequestError('Too many files in one request');
    if (err.code === 'LIMIT_UNEXPECTED_FILE') return new BadRequestError(`Unexpected file field "${err.field}"`);
    return new BadRequestError(`Upload error: ${err.message}`);
  }

  // body-parser / express.json errors
  if (err.type === 'entity.parse.failed') return new BadRequestError('Malformed JSON request body');
  if (err.type === 'entity.too.large') return new PayloadTooLargeError('Request body too large');
  if (err.status && err.status >= 400 && err.status < 500 && err.expose) {
    return new AppError(err.message, { statusCode: err.status, code: 'BAD_REQUEST' });
  }

  return null; // unknown / programmer error
}

function errorHandler(err, req, res, next) {
  const appErr = normalize(err);

  if (!appErr) {
    logger.error({ err }, 'Unhandled error');
    return failure(res, {
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      // Internal details are shown only on a developer machine, never in test / staging / production.
      message: env.NODE_ENV === 'development' ? err.message || 'Internal server error' : 'Internal server error',
    });
  }

  const level = appErr.statusCode >= 500 ? 'error' : 'debug';
  logger[level]({ err: appErr.statusCode >= 500 ? err : undefined, code: appErr.code }, appErr.message);

  if (appErr.statusCode === 429 && appErr.retryAfter) res.setHeader('Retry-After', appErr.retryAfter);
  return failure(res, {
    statusCode: appErr.statusCode,
    code: appErr.code,
    message: appErr.message,
    errors: appErr.errors,
  });
}

module.exports = { errorHandler, normalize };
