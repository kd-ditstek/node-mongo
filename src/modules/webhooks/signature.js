'use strict';

const { hmacSha256, safeEqual } = require('../../utils/crypto');

/**
 * Webhook signatures (Stripe-style):
 *   X-Webhook-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, `${t}.${rawBody}`)>
 * Receivers must verify the signature over the raw body and reject old timestamps (replay protection).
 */
function sign(secret, rawBody, timestamp = Math.floor(Date.now() / 1000)) {
  return { timestamp, header: `t=${timestamp},v1=${hmacSha256(secret, `${timestamp}.${rawBody}`)}` };
}

function verify(secret, rawBody, header, { toleranceSeconds = 300, now = Date.now() } = {}) {
  const parts = Object.fromEntries(
    String(header || '')
      .split(',')
      .map((p) => p.split('=').map((s) => s.trim())),
  );
  const t = Number(parts.t);
  if (!t || !parts.v1) return false;
  if (Math.abs(now / 1000 - t) > toleranceSeconds) return false;
  return safeEqual(parts.v1, hmacSha256(secret, `${t}.${rawBody}`));
}

module.exports = { sign, verify };
