'use strict';

const mongoose = require('../../database/mongoose');
const { tenantPlugin } = require('../../database/plugins/tenant.plugin');

const { Schema } = mongoose;

/** File metadata. Content lives in the storage driver (local disk or S3-compatible). */
const fileSchema = new Schema(
  {
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    originalName: { type: String, required: true, maxlength: 255 },
    mimeType: { type: String, required: true, maxlength: 150 },
    size: { type: Number, required: true, min: 0 },
    checksum: { type: String, required: true },
    storageDriver: { type: String, enum: ['local', 's3'], required: true, select: false, hidden: true },
    storageKey: { type: String, required: true, select: false, hidden: true },
    visibility: { type: String, enum: ['private', 'organization'], default: 'organization' },
    // Optional link to the record the file belongs to, e.g. { kind: 'product', id: '...' }.
    entity: {
      kind: { type: String, maxlength: 100 },
      id: { type: String, maxlength: 64 },
    },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);

fileSchema.plugin(tenantPlugin);

fileSchema.index({ organizationId: 1, createdAt: -1 });
fileSchema.index({ organizationId: 1, 'entity.kind': 1, 'entity.id': 1 });
fileSchema.index({ organizationId: 1, uploadedBy: 1 });

module.exports = mongoose.models.File || mongoose.model('File', fileSchema);
