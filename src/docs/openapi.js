'use strict';

const { z } = require('zod');
const env = require('../config/env');
const registry = require('./registry');
const pkg = require('../../package.json');

const toJson = (schema) => z.toJSONSchema(schema, { target: 'openapi-3.0', unrepresentable: 'any', io: 'input' });

/** Express "/users/:id" -> OpenAPI "/users/{id}" */
const toOpenApiPath = (p) => p.replace(/:(\w+)/g, '{$1}');

function parametersFrom(schema, location) {
  if (!schema) return [];
  const json = toJson(schema);
  const required = new Set(json.required || []);
  return Object.entries(json.properties || {}).map(([name, s]) => ({
    name,
    in: location,
    required: location === 'path' ? true : required.has(name) && s.default === undefined,
    description: s.description,
    schema: { ...s, description: undefined },
  }));
}

const errorResponse = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
});

const ORG_HEADER = {
  name: 'X-Organization-Id',
  in: 'header',
  required: false,
  description: 'Active organization for this request (defaults to the organization in the access token).',
  schema: { type: 'string', pattern: '^[0-9a-fA-F]{24}$' },
};

function buildOperation(route) {
  const headers = [];
  if (!route.public) headers.push(ORG_HEADER);
  if (route.idempotency) {
    headers.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      description: 'Unique key per logical operation; retries with the same key return the original response.',
      schema: { type: 'string', minLength: 8, maxLength: 128 },
    });
  }

  const op = {
    tags: [route.tag],
    summary: route.summary,
    description: [
      route.description,
      route.permission ? `**Required permission:** \`${[].concat(route.permission).join('` or `')}\`` : null,
      route.superAdmin ? '**Super admin only.**' : null,
    ]
      .filter(Boolean)
      .join('\n\n'),
    operationId: `${route.method}${route.path.replace(/[/:{}-](\w)?/g, (_, c) => (c ? c.toUpperCase() : ''))}`,
    parameters: [...parametersFrom(route.params, 'path'), ...parametersFrom(route.query, 'query'), ...headers],
    responses: {
      [route.status || 200]: route.produces
        ? {
            description: 'Success',
            content: Object.fromEntries(
              route.produces.map((t) => [
                t,
                {
                  schema:
                    t === 'application/json'
                      ? { $ref: '#/components/schemas/SuccessResponse' }
                      : { type: 'string', format: 'binary' },
                },
              ]),
            ),
          }
        : {
            description: 'Success',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' } } },
          },
      ...(route.params || route.query || route.body ? { 422: errorResponse('Validation failed') } : {}),
    },
  };

  if (!route.public) {
    op.security = [{ bearerAuth: [] }];
    op.responses[401] = errorResponse('Authentication required');
    if (route.permission || route.superAdmin) op.responses[403] = errorResponse('Insufficient permissions');
  }
  if (route.params) op.responses[404] = errorResponse('Not found');
  if (route.idempotency) op.responses[409] = errorResponse('Request with this key is still in progress');

  if (route.multipart) {
    const fileSchema = { type: 'string', format: 'binary' };
    op.requestBody = {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: [route.multipart.field],
            properties: {
              [route.multipart.field]: route.multipart.multiple ? { type: 'array', items: fileSchema } : fileSchema,
              ...(route.body ? toJson(route.body).properties : {}),
            },
          },
        },
      },
    };
  } else if (route.body) {
    op.requestBody = { required: true, content: { 'application/json': { schema: toJson(route.body) } } };
  }
  return op;
}

function buildSpec() {
  const paths = {};
  for (const route of registry.all()) {
    const p = `${env.API_PREFIX}${toOpenApiPath(route.path)}`;
    paths[p] ??= {};
    paths[p][route.method] = buildOperation(route);
  }

  const tags = [...new Set(registry.all().map((r) => r.tag))].map((name) => ({ name }));

  return {
    openapi: '3.0.3',
    info: {
      title: `${env.APP_NAME} API`,
      version: pkg.version,
      description: [
        'Enterprise Node.js + MongoDB backend starter.',
        '',
        '**Authentication:** call `POST /auth/login`, then click *Authorize* and paste the `accessToken`.',
        '',
        '**Multi-tenancy:** every request runs in one organization: the one in the access token, or the one named by the `X-Organization-Id` header (the caller must be a member; super admins may target any organization).',
        '',
        'Success: `{ success, message, data, meta }`. Errors: `{ success: false, message, code, errors, requestId }`.',
        '',
        'Money values are decimal strings (e.g. `"19.99"`). Ids are 24-character hex strings.',
      ].join('\n'),
    },
    servers: [{ url: env.APP_URL, description: env.NODE_ENV }],
    tags,
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Meta: {
          type: 'object',
          properties: {
            requestId: { type: 'string', example: 'req_5f1c2b7e-...' },
            timestamp: { type: 'string', format: 'date-time' },
            page: { type: 'integer' },
            limit: { type: 'integer' },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
        SuccessResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            message: { type: 'string', example: 'Data retrieved successfully' },
            data: { nullable: true },
            meta: { $ref: '#/components/schemas/Meta' },
          },
        },
        ErrorResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            message: { type: 'string', example: 'Validation failed' },
            code: { type: 'string', example: 'VALIDATION_ERROR' },
            errors: {
              type: 'array',
              items: {
                type: 'object',
                properties: { field: { type: 'string' }, message: { type: 'string' }, location: { type: 'string' } },
              },
            },
            requestId: { type: 'string', example: 'req_5f1c2b7e-...' },
          },
        },
      },
    },
  };
}

module.exports = { buildSpec };
