#!/usr/bin/env node
'use strict';

/**
 * "Build" for a plain Node.js service: syntax-checks every source file, verifies the application
 * and worker modules load and the OpenAPI document can be generated. Fails fast in CI.
 */
process.env.NODE_ENV ??= 'production';
process.env.JWT_ACCESS_SECRET ??= 'build-verification-only-secret-1234567890abcdef';
process.env.ENCRYPTION_KEY ??= 'f'.repeat(64);
process.env.MONGODB_URI ??= 'mongodb://127.0.0.1:27017/build-check';
process.env.LOG_LEVEL = 'silent';
process.env.DOCS_ENABLED = 'true';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const files = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
})(path.join(root, 'src'));

for (const file of files) execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
console.log(`Syntax OK (${files.length} files)`);

const { createApp } = require('../src/app');
require('../src/queues/processors');
createApp();
const spec = require('../src/docs/openapi').buildSpec();
const ops = Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0);
console.log(`Application loads; OpenAPI spec has ${ops} operations`);
process.exit(0);
