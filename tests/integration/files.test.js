'use strict';

const fs = require('node:fs');
const path = require('node:path');
const h = require('../helpers');
const env = require('../../src/config/env');

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

describe('File management', () => {
  let org;
  let manager;
  let employee;

  beforeAll(async () => {
    await h.resetDatabase();
    org = await h.createOrganization();
    manager = await h.actor({ organization: org, role: 'manager' });
    employee = await h.actor({ organization: org, role: 'employee' });
  });
  afterAll(async () => {
    fs.rmSync(path.resolve(env.rootDir, env.STORAGE_LOCAL_PATH), { recursive: true, force: true });
    await h.closeResources();
  });

  test('upload, list, download and delete a file', async () => {
    const up = await employee.api
      .post('/api/v1/files')
      .field('entityKind', 'product')
      .field('entityId', '42')
      .attach('file', PNG, { filename: '../../etc/logo.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect(up.body.data).toMatchObject({
      originalName: 'logo.png',
      mimeType: 'image/png',
      size: PNG.length,
      entity: { kind: 'product', id: '42' },
    });
    expect(up.body.data).not.toHaveProperty('storageKey');
    expect(up.body.data).not.toHaveProperty('storageDriver');
    expect(up.body.data.checksum).toMatch(/^[0-9a-f]{64}$/);
    const id = up.body.data.id;

    const list = await employee.api.get('/api/v1/files?entityKind=product&entityId=42');
    expect(list.body.data.map((f) => f.id)).toEqual([id]);

    const down = await employee.api
      .get(`/api/v1/files/${id}/download`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(down.status).toBe(200);
    expect(down.headers['content-type']).toBe('image/png');
    expect(down.headers['content-disposition']).toContain('attachment; filename="logo.png"');
    expect(Buffer.compare(down.body, PNG)).toBe(0);

    // Other members can see an organization file but not delete it; uploaders and managers can.
    const colleague = await h.actor({ organization: org, role: 'employee' });
    expect((await colleague.api.delete(`/api/v1/files/${id}`)).status).toBe(403);
    expect((await manager.api.delete(`/api/v1/files/${id}`)).status).toBe(200);
    expect((await employee.api.get(`/api/v1/files/${id}`)).status).toBe(404);

    const own = await employee.api
      .post('/api/v1/files')
      .attach('file', PNG, { filename: 'own.png', contentType: 'image/png' });
    expect((await employee.api.delete(`/api/v1/files/${own.body.data.id}`)).status).toBe(200);
  });

  test('rejects content that does not match the declared type', async () => {
    const res = await employee.api
      .post('/api/v1/files')
      .attach('file', Buffer.from('<?php system($_GET["c"]); ?>'), { filename: 'shell.png', contentType: 'image/png' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('FILE_TYPE_MISMATCH');
  });

  test('rejects disallowed types and oversized files', async () => {
    const exe = await employee.api
      .post('/api/v1/files')
      .attach('file', Buffer.from('MZ....'), { filename: 'tool.exe', contentType: 'application/x-msdownload' });
    expect(exe.status).toBe(400);
    expect(exe.body.code).toBe('UNSUPPORTED_FILE_TYPE');

    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 10)]);
    const tooBig = await employee.api
      .post('/api/v1/files')
      .attach('file', big, { filename: 'big.png', contentType: 'image/png' });
    expect(tooBig.status).toBe(413);

    const missing = await employee.api.post('/api/v1/files').field('entityKind', 'product');
    expect(missing.status).toBe(400);
  });

  test('private files are only visible to their uploader and file managers', async () => {
    const up = await employee.api
      .post('/api/v1/files')
      .field('visibility', 'private')
      .attach('file', Buffer.from('a,b\n1,2\n'), { filename: 'data.csv', contentType: 'text/csv' });
    expect(up.status).toBe(201);
    const other = await h.actor({ organization: org, role: 'employee' });
    expect((await other.api.get(`/api/v1/files/${up.body.data.id}`)).status).toBe(404);
    expect((await manager.api.get(`/api/v1/files/${up.body.data.id}`)).status).toBe(200);
  });

  test('files of another organization are invisible', async () => {
    const up = await employee.api
      .post('/api/v1/files')
      .attach('file', PNG, { filename: 'mine.png', contentType: 'image/png' });
    const otherOrg = await h.createOrganization();
    const stranger = await h.actor({ organization: otherOrg, role: 'org_admin' });
    expect((await stranger.api.get(`/api/v1/files/${up.body.data.id}`)).status).toBe(404);
    expect((await stranger.api.get(`/api/v1/files/${up.body.data.id}/download`)).status).toBe(404);
  });

  test('customers cannot upload', async () => {
    const customer = await h.actor({ organization: org, role: 'customer' });
    expect(
      (await customer.api.post('/api/v1/files').attach('file', PNG, { filename: 'a.png', contentType: 'image/png' }))
        .status,
    ).toBe(403);
  });
});
