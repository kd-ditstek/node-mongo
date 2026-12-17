'use strict';

const argon2 = require('argon2');
const env = require('../config/env');

// OWASP recommended argon2id baseline; lighter in tests to keep the suite fast.
const OPTIONS = env.isTest
  ? { type: argon2.argon2id, memoryCost: 1024, timeCost: 1, parallelism: 1 }
  : { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

function hash(plain) {
  return argon2.hash(plain, OPTIONS);
}

async function verify(hashValue, plain) {
  try {
    return await argon2.verify(hashValue, plain);
  } catch {
    return false;
  }
}

/** Pre-computed hash used to equalise timing when the user does not exist (prevents user enumeration). */
let dummyHash;
async function verifyDummy(plain) {
  dummyHash ??= await hash('dummy-password-for-timing');
  await verify(dummyHash, plain);
  return false;
}

module.exports = { hash, verify, verifyDummy };
