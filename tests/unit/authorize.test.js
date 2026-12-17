'use strict';

const { authorize, can } = require('../../src/middlewares/authorize');

const run = (mw, user) => {
  let error;
  mw({ user }, {}, (err) => {
    error = err;
  });
  return error;
};

describe('authorize middleware', () => {
  const customer = { id: 1, permissions: ['orders:create', 'products:read'], isSuperAdmin: false };
  const root = { id: 2, permissions: [], isSuperAdmin: true };

  test('allows when any listed permission is held', () => {
    expect(run(authorize('orders:read', 'orders:create'), customer)).toBeUndefined();
  });

  test('denies with 403 when no permission matches', () => {
    expect(run(authorize('users:read'), customer).statusCode).toBe(403);
  });

  test('requires authentication', () => {
    expect(run(authorize('users:read'), undefined).statusCode).toBe(401);
  });

  test('super admin bypasses permission checks', () => {
    expect(run(authorize('anything:at_all'), root)).toBeUndefined();
    expect(can(root, 'users:delete')).toBe(true);
    expect(can(customer, 'users:delete')).toBe(false);
  });
});
