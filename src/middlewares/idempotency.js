'use strict';

const env = require('../config/env');
const logger = require('../utils/logger');
const IdempotencyKey = require('../database/idempotency-key.model');
const { jsonReplacer } = require('../database/plugins/base.plugin');
const { sha256 } = require('../utils/crypto');
const { AppError, BadRequestError, ConflictError } = require('../utils/errors');

const KEY_FORMAT = /^[A-Za-z0-9_.:-]{8,128}$/;
const DUPLICATE_KEY = 11000;

/**
 * Idempotency for unsafe requests (requirements Module 7: duplicate order protection).
 *
 * The client sends `Idempotency-Key: <unique value>`. The first request inserts a "processing"
 * record (atomic thanks to a unique index, so it also holds across API instances); when the
 * handler succeeds, its response is stored and any retry with the same key and payload receives
 * the stored response with `Idempotent-Replayed: true`, instead of executing again.
 *
 *  - same key + different payload  -> 422 IDEMPOTENCY_KEY_REUSED
 *  - same key while still running  -> 409 IDEMPOTENCY_IN_PROGRESS (retry later)
 *  - failed requests (non-2xx) release the key so the client can retry
 *
 * @param {string} scope logical operation name, e.g. "orders.create"
 * @param {{required?: boolean}} opts
 */
function idempotent(scope, { required = true } = {}) {
  return async function idempotency(req, res, next) {
    const key = req.get('idempotency-key');
    if (!key) {
      if (required) {
        throw new BadRequestError('Idempotency-Key header is required for this operation', {
          code: 'IDEMPOTENCY_KEY_REQUIRED',
          errors: [{ field: 'Idempotency-Key', message: 'Required header', location: 'headers' }],
        });
      }
      return next();
    }
    if (!KEY_FORMAT.test(key)) {
      throw new BadRequestError('Idempotency-Key must be 8-128 characters of [A-Za-z0-9_.:-]', {
        code: 'INVALID_IDEMPOTENCY_KEY',
      });
    }

    const filter = { organizationId: req.tenantId || null, user: req.user.id, scope, key };
    const requestHash = sha256(JSON.stringify({ path: req.baseUrl + req.path, body: req.body ?? null }));

    let record;
    try {
      record = await IdempotencyKey.create({
        ...filter,
        requestHash,
        expiresAt: new Date(Date.now() + env.IDEMPOTENCY_TTL_HOURS * 3600 * 1000),
      });
    } catch (err) {
      if (err.code !== DUPLICATE_KEY) throw err;
      const existing = await IdempotencyKey.findOne(filter).lean();
      if (!existing) throw new ConflictError('Please retry the request', { code: 'RETRYABLE_CONFLICT' });
      if (existing.requestHash !== requestHash) {
        throw new AppError('Idempotency-Key was already used with a different request payload', {
          statusCode: 422,
          code: 'IDEMPOTENCY_KEY_REUSED',
        });
      }
      if (existing.status !== 'completed') {
        throw new ConflictError('A request with this Idempotency-Key is still being processed', {
          code: 'IDEMPOTENCY_IN_PROGRESS',
        });
      }
      res.setHeader('Idempotent-Replayed', 'true');
      return res.status(existing.statusCode).json(existing.responseBody);
    }

    const sendJson = res.json.bind(res);
    res.json = (body) => {
      const statusCode = res.statusCode;
      const persist =
        statusCode >= 200 && statusCode < 300
          ? IdempotencyKey.updateOne(
              { _id: record._id },
              {
                $set: {
                  status: 'completed',
                  statusCode,
                  responseBody: JSON.parse(JSON.stringify(body, jsonReplacer)),
                },
              },
            )
          : IdempotencyKey.deleteOne({ _id: record._id });
      persist
        .catch((err) => logger.error({ err, scope }, 'Failed to persist idempotency record'))
        .finally(() => sendJson(body));
      return res;
    };
    return next();
  };
}

module.exports = { idempotent };
