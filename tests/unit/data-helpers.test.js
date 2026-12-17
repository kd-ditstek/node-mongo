'use strict';

const jwt = require('jsonwebtoken');
const mongoose = require('../../src/database/mongoose');
const env = require('../../src/config/env');
const { toCents, fromCents } = require('../../src/database/schema-types');
const { jsonReplacer } = require('../../src/database/plugins/base.plugin');
const { toPage, escapeRegex } = require('../../src/utils/pagination');
const { signAccessToken } = require('../../src/modules/auth/token.service');

describe('money helpers', () => {
  test('integer-cent arithmetic avoids floating point drift', () => {
    expect(toCents('19.99') * 3).toBe(5997);
    expect(fromCents(toCents('0.1') + toCents('0.2'))).toBe('0.30');
    expect(toCents(mongoose.Types.Decimal128.fromString('12.50'))).toBe(1250);
    expect(toCents(null)).toBe(0);
  });

  test('Decimal128 serialises as a plain string in API responses', () => {
    const body = {
      price: mongoose.Types.Decimal128.fromString('10.50'),
      nested: [{ total: mongoose.Types.Decimal128.fromString('3.00') }],
    };
    expect(JSON.parse(JSON.stringify(body, jsonReplacer))).toEqual({ price: '10.50', nested: [{ total: '3.00' }] });
  });
});

describe('pagination', () => {
  test('whitelists sort fields and adds a stable _id tie-breaker', () => {
    expect(toPage({ page: 3, limit: 10, sortBy: 'price', sortOrder: 'asc' }, ['price'])).toEqual({
      page: 3,
      limit: 10,
      skip: 20,
      sort: { price: 1, _id: 1 },
    });
    expect(toPage({ sortBy: 'passwordHash' }, ['createdAt']).sort).toEqual({ createdAt: -1, _id: -1 });
  });

  test('regex input is escaped (no ReDoS / operator injection through search)', () => {
    expect(escapeRegex('a.*(b)+[c]')).toBe('a\\.\\*\\(b\\)\\+\\[c\\]');
    expect(new RegExp(escapeRegex('.*')).test('anything')).toBe(false);
  });
});

describe('access tokens', () => {
  test('carry type, organization and session claims, and are bound to issuer/audience', () => {
    const token = signAccessToken('u1', 'o1', 's1');
    const claims = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      algorithms: ['HS256'],
    });
    expect(claims).toMatchObject({ sub: 'u1', org: 'o1', sid: 's1', typ: 'access' });
    expect(() => jwt.verify(token, env.JWT_ACCESS_SECRET, { audience: 'other-api' })).toThrow();
  });
});
