'use strict';

const multer = require('multer');
const mongoose = require('mongoose');
const { normalize, errorHandler } = require('../../src/middlewares/error-handler');
const { NotFoundError, ValidationError } = require('../../src/utils/errors');
const { TenantContextError } = require('../../src/database/plugins/tenant.plugin');
const requestContext = require('../../src/utils/request-context');

function mockRes() {
  return {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

describe('error normalisation', () => {
  test('maps MongoDB / Mongoose errors to HTTP semantics', () => {
    const dup = Object.assign(new Error('E11000'), {
      code: 11000,
      keyPattern: { organizationId: 1, sku: 1 },
      keyValue: { sku: 'A' },
    });
    expect(normalize(dup).statusCode).toBe(409);
    expect(normalize(dup).errors.map((e) => e.field)).toEqual(['sku']); // tenant key never leaks
    expect(normalize(Object.assign(new Error('Document failed validation'), { code: 121 })).statusCode).toBe(409);
    expect(normalize(new mongoose.Error.CastError('ObjectId', 'nope', '_id')).statusCode).toBe(400);
    const invalid = new mongoose.Error.ValidationError();
    invalid.addError(
      'price',
      new mongoose.Error.ValidatorError({ path: 'price', message: 'Path `price` is required.' }),
    );
    expect(normalize(invalid).statusCode).toBe(422);
    expect(normalize(new multer.MulterError('LIMIT_FILE_SIZE')).statusCode).toBe(413);
    expect(normalize(Object.assign(new Error('bad json'), { type: 'entity.parse.failed' })).statusCode).toBe(400);
    expect(normalize(new Error('boom'))).toBeNull();
  });

  test('tenant isolation failures are explicit 400s', () => {
    const err = normalize(new TenantContextError('Product'));
    expect(err.statusCode).toBe(400);
    expect(err.code).toBe('ORGANIZATION_CONTEXT_REQUIRED');
  });

  test('responds with the standard error envelope including the request id', () => {
    const res = mockRes();
    requestContext.run({ requestId: 'req_test_123' }, () =>
      errorHandler(new ValidationError([{ field: 'email', message: 'Valid email is required' }]), {}, res, () => {}),
    );
    expect(res.statusCode).toBe(422);
    expect(res.body).toEqual({
      success: false,
      message: 'Validation failed',
      code: 'VALIDATION_ERROR',
      errors: [{ field: 'email', message: 'Valid email is required' }],
      requestId: 'req_test_123',
    });
  });

  test('unknown errors become a 500 without leaking internals', () => {
    const res = mockRes();
    errorHandler(new Error('db password is hunter2'), {}, res, () => {});
    expect(res.statusCode).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('hunter2');
  });

  test('operational errors keep their status and code', () => {
    const res = mockRes();
    errorHandler(new NotFoundError('User'), {}, res, () => {});
    expect(res.statusCode).toBe(404);
    expect(res.body.message).toBe('User not found');
  });
});
