'use strict';

const crypto = require('node:crypto');
const env = require('../config/env');

const ALGO = 'aes-256-gcm';

/** Cryptographically random URL-safe token. */
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** One-way hash for tokens stored at rest (refresh, reset, activation). */
function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

/** Symmetric encryption for secrets we must be able to read back (e.g. webhook secrets). */
function encrypt(plain, keyHex = env.ENCRYPTION_KEY) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, Buffer.from(keyHex, 'hex'), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), enc.toString('base64')].join(':');
}

function decrypt(payload, keyHex = env.ENCRYPTION_KEY) {
  const [version, iv, tag, data] = String(payload).split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unsupported ciphertext format');
  const decipher = crypto.createDecipheriv(ALGO, Buffer.from(keyHex, 'hex'), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** HMAC-SHA256 signature in hex. */
function hmacSha256(secret, payload) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/** Constant-time string comparison. */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

module.exports = { randomToken, sha256, encrypt, decrypt, hmacSha256, safeEqual };
