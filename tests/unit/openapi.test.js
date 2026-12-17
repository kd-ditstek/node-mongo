'use strict';

const { createApp } = require('../../src/app');
const { buildSpec } = require('../../src/docs/openapi');
const { PERMISSIONS } = require('../../src/modules/permissions/permissions.catalog');

describe('OpenAPI specification', () => {
  createApp(); // registers every route
  const spec = buildSpec();
  const operations = Object.entries(spec.paths).flatMap(([path, ops]) =>
    Object.entries(ops).map(([method, op]) => ({ path, method, op })),
  );

  test('documents every module', () => {
    expect(spec.openapi).toBe('3.0.3');
    expect(operations.length).toBeGreaterThan(80);
    const tags = spec.tags.map((t) => t.name);
    expect(tags).toEqual(
      expect.arrayContaining([
        'Auth',
        'Users',
        'Organizations',
        'Orders',
        'Webhooks',
        'Reports',
        'Files',
        'Audit Logs',
        'Inventory',
        'Warehouses',
        'Categories',
      ]),
    );
  });

  test('every operation has a summary and a unique operationId', () => {
    const ids = new Set();
    for (const { op, path, method } of operations) {
      expect(op.summary).toBeTruthy();
      expect(ids.has(op.operationId)).toBe(false);
      ids.add(op.operationId);
      expect(path.startsWith('/api/v1/')).toBe(true);
      expect(['get', 'post', 'put', 'patch', 'delete']).toContain(method);
    }
  });

  test('only explicitly public auth endpoints are unauthenticated', () => {
    const publicOps = operations.filter(({ op }) => !op.security).map(({ path }) => path);
    expect(publicOps.every((p) => p.startsWith('/api/v1/auth/'))).toBe(true);
    expect(publicOps.length).toBeGreaterThan(5);
  });

  test('referenced permissions exist in the catalogue', () => {
    const referenced = operations.flatMap(({ op }) =>
      [...(op.description || '').matchAll(/`([a-z_-]+:[a-z_]+)`/g)].map((m) => m[1]),
    );
    expect(referenced.length).toBeGreaterThan(50);
    referenced.forEach((p) => expect(Object.keys(PERMISSIONS)).toContain(p));
  });
});
