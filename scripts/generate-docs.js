#!/usr/bin/env node
'use strict';

/**
 * Generates docs/openapi.json and a Postman v2.1 collection (docs/postman/collection.json)
 * from the route registry, so API docs and the collection never drift from the code.
 */
process.env.NODE_ENV ??= 'development';
process.env.JWT_ACCESS_SECRET ??= 'docs-generation-only-secret-value-1234567890';
process.env.ENCRYPTION_KEY ??= '0'.repeat(64);
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/docs-generation';
process.env.LOG_LEVEL = 'silent';

const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../src/app');
const { buildSpec } = require('../src/docs/openapi');

const EXAMPLES = {
  email: 'admin@acme.test',
  password: 'Password@123',
  currentPassword: 'Password@123',
  newPassword: 'N3w!Password',
  organizationSlug: 'acme',
  firstName: 'Jane',
  lastName: 'Doe',
  name: 'Example',
  sku: 'SKU-001',
  price: 19.99,
  url: 'https://example.com/webhooks',
  refreshToken: '{{refreshToken}}',
  token: '<token-from-email>',
};

/** Builds an example value from a JSON schema. */
function example(schema, key) {
  if (!schema) return undefined;
  if (key && EXAMPLES[key] !== undefined) return EXAMPLES[key];
  if (schema.default !== undefined) return schema.default;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf || schema.oneOf) return example((schema.anyOf || schema.oneOf)[0], key);
  switch (schema.type) {
    case 'object': {
      const out = {};
      for (const [k, s] of Object.entries(schema.properties || {})) {
        if ((schema.required || []).includes(k) || ['items', 'permissions', 'events'].includes(k))
          out[k] = example(s, k);
      }
      return out;
    }
    case 'array':
      return [
        example(schema.items, key === 'permissions' ? 'perm' : undefined) ??
          (key === 'events' ? 'order.created' : 'products:read'),
      ];
    case 'integer':
    case 'number':
      return schema.minimum && schema.minimum > 0 ? schema.minimum : 1;
    case 'boolean':
      return false;
    case 'string':
      if (schema.format === 'email') return 'user@example.com';
      if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
      if (schema.pattern === '^[a-f0-9]{24}$' || schema.pattern === '^[0-9a-fA-F]{24}$')
        return '000000000000000000000000';
      if (schema.format === 'uri') return 'https://example.com';
      return 'string';
    default:
      return undefined;
  }
}

function postmanCollection(spec) {
  const folders = new Map();
  for (const [p, ops] of Object.entries(spec.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const urlPath = p.replace(/\{(\w+)\}/g, ':$1');
      const segments = urlPath.split('/').filter(Boolean);
      const headers = [];
      if (op.parameters?.some((x) => x.name === 'X-Organization-Id')) {
        headers.push({ key: 'X-Organization-Id', value: '{{organizationId}}', disabled: true });
      }
      if (op.parameters?.some((x) => x.name === 'Idempotency-Key')) {
        headers.push({ key: 'Idempotency-Key', value: '{{$guid}}' });
      }
      const item = {
        name: op.summary,
        request: {
          method: method.toUpperCase(),
          header: headers,
          url: {
            raw: `{{baseUrl}}${urlPath}`,
            host: ['{{baseUrl}}'],
            path: segments,
            variable: (op.parameters || [])
              .filter((x) => x.in === 'path')
              .map((x) => ({ key: x.name, value: `{{${x.name}}}` })),
            query: (op.parameters || [])
              .filter((x) => x.in === 'query' && x.required)
              .map((x) => ({ key: x.name, value: String(example(x.schema) ?? '') })),
          },
          description: op.description,
          auth: op.security ? undefined : { type: 'noauth' },
        },
      };
      const json = op.requestBody?.content?.['application/json']?.schema;
      if (json) {
        item.request.header.push({ key: 'Content-Type', value: 'application/json' });
        item.request.body = { mode: 'raw', raw: JSON.stringify(example(json), null, 2) };
      }
      const form = op.requestBody?.content?.['multipart/form-data'];
      if (form) item.request.body = { mode: 'formdata', formdata: [{ key: 'file', type: 'file', src: [] }] };
      if (p.endsWith('/auth/login') || p.endsWith('/auth/refresh')) {
        item.event = [
          {
            listen: 'test',
            script: {
              type: 'text/javascript',
              exec: [
                'const t = pm.response.json().data?.tokens;',
                "if (t) { pm.collectionVariables.set('accessToken', t.accessToken); pm.collectionVariables.set('refreshToken', t.refreshToken); }",
              ],
            },
          },
        ];
      }
      const tag = op.tags[0];
      if (!folders.has(tag)) folders.set(tag, []);
      folders.get(tag).push(item);
    }
  }
  return {
    info: {
      name: spec.info.title,
      description:
        'Generated from the OpenAPI spec by `npm run docs:generate`. Run "Log in" first: tokens are stored automatically.',
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] },
    variable: [
      { key: 'baseUrl', value: 'http://localhost:4100' },
      { key: 'accessToken', value: '' },
      { key: 'refreshToken', value: '' },
      { key: 'organizationId', value: '' },
      { key: 'id', value: '' },
    ],
    item: [...folders.entries()].map(([name, item]) => ({ name, item })),
  };
}

function main() {
  createApp();
  const spec = buildSpec();
  spec.servers = [{ url: 'http://localhost:4100', description: 'Local development' }];
  const root = path.resolve(__dirname, '..');
  fs.mkdirSync(path.join(root, 'docs/postman'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/openapi.json'), `${JSON.stringify(spec, null, 2)}\n`);
  fs.writeFileSync(
    path.join(root, 'docs/postman/collection.json'),
    `${JSON.stringify(postmanCollection(spec), null, 2)}\n`,
  );
  const ops = Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0);
  console.log(`Wrote docs/openapi.json and docs/postman/collection.json (${ops} operations)`);
}

if (require.main === module) {
  main();
  process.exit(0);
}

module.exports = { postmanCollection, example };
