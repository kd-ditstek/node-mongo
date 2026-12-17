'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { File } = require('../../database/models');
const storage = require('../../services/storage');
const audit = require('../audit-logs/audit.service');
const fileType = require('../../utils/file-type');
const { getTenantId } = require('../../utils/tenant-context');
const { can } = require('../../middlewares/authorize');
const { IMAGE_TYPES } = require('../../middlewares/upload');
const { paginate, escapeRegex } = require('../../utils/pagination');
const { BadRequestError, ForbiddenError, NotFoundError } = require('../../utils/errors');
const logger = require('../../utils/logger');

const EXTENSIONS = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'text/csv': '.csv',
  'text/plain': '.txt',
  'application/json': '.json',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

/** Strips paths and control characters from client-supplied names. */
function sanitizeName(name) {
  const base = path
    .basename(String(name || 'file'))
    .replace(/[\u0000-\u001f\u007f"\\/<>:|?*]/g, '_')
    .trim();
  return (base || 'file').slice(0, 255);
}

/** Private files are visible to their uploader and to users allowed to manage all files. */
function visibilityFilter(user) {
  if (can(user, 'files:delete')) return {};
  return { $or: [{ visibility: 'organization' }, { uploadedBy: user.id }] };
}

/**
 * Stores a buffer and records its metadata. Used by HTTP uploads and by background jobs
 * (e.g. generated report exports). Storage keys are random and never exposed to clients:
 * content is only reachable through the authenticated download endpoint.
 */
async function store({ userId, buffer, originalName, mimeType, visibility = 'organization', entity, metadata }) {
  const organizationId = getTenantId();
  const now = new Date();
  const key = [
    `org-${organizationId}`,
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    `${crypto.randomUUID()}${EXTENSIONS[mimeType] || ''}`,
  ].join('/');
  const driver = storage.driver();
  await driver.put(key, buffer, { contentType: mimeType });

  try {
    const file = await File.create({
      uploadedBy: userId,
      originalName: sanitizeName(originalName),
      mimeType,
      size: buffer.length,
      checksum: crypto.createHash('sha256').update(buffer).digest('hex'),
      storageDriver: driver.name,
      storageKey: key,
      visibility,
      entity,
      metadata,
    });
    await audit.record({
      action: audit.ACTIONS.CREATE,
      entity: 'file',
      entityId: file._id,
      userId,
      metadata: { name: file.originalName, mimeType, size: file.size },
    });
    return file;
  } catch (err) {
    await driver.delete(key).catch(() => {}); // never leave orphaned objects behind
    throw err;
  }
}

/** Validates one multer file (presence, size, real content type) and stores it. */
async function upload(user, file, fields = {}, { imagesOnly = false } = {}) {
  if (!file) {
    throw new BadRequestError('No file uploaded', { errors: [{ field: 'file', message: 'File is required' }] });
  }
  if (file.size === 0) throw new BadRequestError('Uploaded file is empty', { code: 'EMPTY_FILE' });
  if (imagesOnly && !IMAGE_TYPES.includes(file.mimetype)) {
    throw new BadRequestError(`File type ${file.mimetype} is not an image`, { code: 'UNSUPPORTED_FILE_TYPE' });
  }
  if (!fileType.matchesDeclaredType(file.buffer, file.mimetype)) {
    throw new BadRequestError(`Content of "${sanitizeName(file.originalname)}" does not match its declared type`, {
      code: 'FILE_TYPE_MISMATCH',
    });
  }
  return store({
    userId: user.id,
    buffer: file.buffer,
    originalName: file.originalname,
    mimeType: file.mimetype,
    visibility: fields.visibility,
    entity: fields.entity,
    metadata: fields.metadata,
  });
}

/** Multiple files: every file is validated first, so one bad file rejects the whole batch. */
async function uploadMany(user, uploaded, fields = {}) {
  if (!uploaded?.length) {
    throw new BadRequestError('No files uploaded', {
      errors: [{ field: 'files', message: 'At least one file is required' }],
    });
  }
  for (const f of uploaded) {
    if (f.size === 0 || !fileType.matchesDeclaredType(f.buffer, f.mimetype)) {
      throw new BadRequestError(`Content of "${sanitizeName(f.originalname)}" does not match its declared type`, {
        code: 'FILE_TYPE_MISMATCH',
      });
    }
  }
  const stored = [];
  for (const f of uploaded) stored.push(await upload(user, f, fields));
  return stored;
}

async function list(user, query) {
  const filter = { ...visibilityFilter(user) };
  if (query.entityKind) filter['entity.kind'] = query.entityKind;
  if (query.entityId) filter['entity.id'] = query.entityId;
  if (query.mimeType) filter.mimeType = query.mimeType;
  if (query.search) filter.originalName = new RegExp(escapeRegex(query.search), 'i');
  return paginate(File, filter, query, {
    sortable: ['createdAt', 'size', 'originalName'],
    populate: { path: 'uploadedBy', select: 'firstName lastName email' },
  });
}

async function get(user, id) {
  const file = await File.findOne({ _id: id, ...visibilityFilter(user) });
  if (!file) throw new NotFoundError('File');
  return file;
}

/** Returns metadata plus a readable stream of the content (access already validated by get()). */
async function download(user, id) {
  const meta = await get(user, id);
  const file = await File.findById(meta._id).select('+storageDriver +storageKey').lean();
  try {
    const stream = await storage.driver(file.storageDriver).get(file.storageKey);
    return { file: meta, stream };
  } catch (err) {
    logger.error({ err, fileId: id }, 'Stored file content is missing');
    throw new NotFoundError('File content');
  }
}

async function updateMetadata(user, id, data) {
  const file = await get(user, id);
  if (!can(user, 'files:delete') && String(file.uploadedBy) !== user.id) throw new NotFoundError('File');
  const changes = { ...data };
  if (changes.originalName) changes.originalName = sanitizeName(changes.originalName);
  Object.assign(file, changes);
  await file.save();
  await audit.record({
    action: audit.ACTIONS.UPDATE,
    entity: 'file',
    entityId: id,
    metadata: { fields: Object.keys(changes) },
  });
  return file;
}

/** Uploaders can delete their own files; files:delete holders can delete any file. */
async function remove(user, id, { force = false } = {}) {
  const meta = force ? await File.findById(id) : await get(user, id);
  if (!meta) throw new NotFoundError('File');
  if (!force && !can(user, 'files:delete') && String(meta.uploadedBy) !== user.id) {
    throw new ForbiddenError('Only the uploader or a file manager can delete this file');
  }
  const file = await File.findById(meta._id).select('+storageDriver +storageKey').lean();
  await File.deleteOne({ _id: meta._id });
  await storage
    .driver(file.storageDriver)
    .delete(file.storageKey)
    .catch((err) => logger.error({ err, fileId: id }, 'Failed to delete stored object'));
  await audit.record({
    action: audit.ACTIONS.DELETE,
    entity: 'file',
    entityId: id,
    metadata: { name: meta.originalName },
  });
}

module.exports = { store, upload, uploadMany, list, get, download, updateMetadata, remove, sanitizeName };
