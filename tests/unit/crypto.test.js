'use strict';

const { encrypt, decrypt, sha256, randomToken, hmacSha256, safeEqual } = require('../../src/utils/crypto');

describe('crypto utilities', () => {
  test('encrypt/decrypt round-trips and uses a fresh IV each time', () => {
    const a = encrypt('whsec_secret');
    const b = encrypt('whsec_secret');
    expect(a).not.toEqual(b);
    expect(decrypt(a)).toBe('whsec_secret');
    expect(a).not.toContain('whsec_secret');
  });

  test('tampered ciphertext is rejected (authenticated encryption)', () => {
    const [v, iv, tag, data] = encrypt('value').split(':');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 0xff;
    expect(() => decrypt([v, iv, tag, flipped.toString('base64')].join(':'))).toThrow();
  });

  test('decrypting with another key fails', () => {
    expect(() => decrypt(encrypt('value'), 'b'.repeat(64))).toThrow();
  });

  test('tokens are random, url-safe and hashes are deterministic', () => {
    const t = randomToken(32);
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken(32)).not.toBe(t);
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  test('hmac and constant-time comparison', () => {
    const sig = hmacSha256('k', 'payload');
    expect(safeEqual(sig, hmacSha256('k', 'payload'))).toBe(true);
    expect(safeEqual(sig, hmacSha256('k2', 'payload'))).toBe(false);
    expect(safeEqual('short', 'longer-value')).toBe(false);
  });
});
