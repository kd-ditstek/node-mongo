'use strict';

const { password, email, listQuery, booleanString } = require('../../src/validators/common');

describe('validators', () => {
  test('password policy', () => {
    expect(password.safeParse('Str0ng!Pass').success).toBe(true);
    for (const weak of ['short1!', 'alllowercase1!', 'ALLUPPER1!', 'NoDigits!!', 'NoSymbol123']) {
      expect(password.safeParse(weak).success).toBe(false);
    }
  });

  test('email is trimmed and lower-cased', () => {
    expect(email.parse('  John@Example.COM ')).toBe('john@example.com');
    expect(email.safeParse('not-an-email').success).toBe(false);
  });

  test('list query coerces, applies defaults and whitelists sort fields', () => {
    const q = listQuery(['createdAt', 'name']);
    expect(q.parse({})).toEqual({ page: 1, limit: 20, sortOrder: 'desc' });
    expect(q.parse({ page: '3', limit: '50', sortBy: 'name', sortOrder: 'asc' })).toMatchObject({
      page: 3,
      limit: 50,
      sortBy: 'name',
    });
    expect(q.safeParse({ limit: '1000' }).success).toBe(false);
    expect(q.safeParse({ sortBy: 'password_hash' }).success).toBe(false);
  });

  test('boolean query strings', () => {
    expect(booleanString.parse('true')).toBe(true);
    expect(booleanString.parse('0')).toBe(false);
    expect(booleanString.safeParse('maybe').success).toBe(false);
  });
});
