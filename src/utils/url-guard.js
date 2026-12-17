'use strict';

const dns = require('node:dns/promises');
const net = require('node:net');
const env = require('../config/env');
const { BadRequestError } = require('./errors');

/** Address ranges an outbound request must never reach (SSRF protection). */
const blocked = new net.BlockList();
[
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // includes cloud metadata 169.254.169.254
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].forEach(([addr, prefix]) => blocked.addSubnet(addr, prefix, 'ipv4'));
[
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
].forEach(([addr, prefix]) => blocked.addSubnet(addr, prefix, 'ipv6'));

function isPrivateAddress(address) {
  const family = net.isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (family === 'ipv6' && address.toLowerCase().startsWith('::ffff:')) {
    return blocked.check(address.slice(7), 'ipv4');
  }
  return blocked.check(address, family);
}

/**
 * Validates an outbound URL: http(s) only (https in production), no credentials, and the
 * hostname must not resolve to a private, loopback or link-local address unless explicitly allowed.
 */
async function assertSafeUrl(raw, { allowPrivate = env.WEBHOOK_ALLOW_PRIVATE_URLS } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new BadRequestError('Invalid URL', { errors: [{ field: 'url', message: 'Invalid URL' }] });
  }
  const allowed = env.isProduction ? ['https:'] : ['https:', 'http:'];
  if (!allowed.includes(url.protocol)) {
    throw new BadRequestError(`URL must use ${allowed.join(' or ')}`, {
      errors: [{ field: 'url', message: 'Unsupported protocol' }],
    });
  }
  if (url.username || url.password) {
    throw new BadRequestError('URL must not contain credentials', {
      errors: [{ field: 'url', message: 'Credentials are not allowed in the URL' }],
    });
  }
  if (allowPrivate) return url;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(host)
    ? [host]
    : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addresses.length) {
    throw new BadRequestError('URL host could not be resolved', {
      errors: [{ field: 'url', message: 'Host cannot be resolved' }],
    });
  }
  if (addresses.some(isPrivateAddress)) {
    throw new BadRequestError('URL resolves to a private or reserved address', {
      errors: [{ field: 'url', message: 'Private addresses are not allowed' }],
    });
  }
  return url;
}

module.exports = { assertSafeUrl, isPrivateAddress };
