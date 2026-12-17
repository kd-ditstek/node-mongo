'use strict';

const multer = require('multer');
const env = require('../config/env');
const { BadRequestError } = require('../utils/errors');

/**
 * Multer configured for in-memory uploads with size, count and declared-type limits.
 * Content is additionally verified against magic bytes in the files service, so a client cannot
 * bypass the allow-list by lying about Content-Type.
 *
 * @param {{field?: string, multiple?: boolean, maxFiles?: number, maxSizeMb?: number, allowedTypes?: string[]}} opts
 */
function upload({
  field = 'file',
  multiple = false,
  maxFiles = env.UPLOAD_MAX_FILES,
  maxSizeMb = env.UPLOAD_MAX_FILE_SIZE_MB,
  allowedTypes = env.UPLOAD_ALLOWED_TYPES,
} = {}) {
  const instance = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: Math.floor(maxSizeMb * 1024 * 1024),
      files: multiple ? maxFiles : 1,
      fields: 20,
      fieldSize: 64 * 1024,
    },
    fileFilter: (req, file, cb) => {
      if (!allowedTypes.includes(file.mimetype)) {
        return cb(new BadRequestError(`File type ${file.mimetype} is not allowed`, { code: 'UNSUPPORTED_FILE_TYPE' }));
      }
      return cb(null, true);
    },
  });
  return multiple ? instance.array(field, maxFiles) : instance.single(field);
}

/** Only image types: used by product images. */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

module.exports = { upload, IMAGE_TYPES };
