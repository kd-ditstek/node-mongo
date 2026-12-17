#!/usr/bin/env node
'use strict';

/**
 * Creates the configured S3 bucket if it does not exist (local S3-compatible storage).
 * In production, provision buckets with your infrastructure tooling instead.
 */
const { CreateBucketCommand, HeadBucketCommand } = require('@aws-sdk/client-s3');
const env = require('../src/config/env');

async function main() {
  if (env.STORAGE_DRIVER !== 's3') {
    console.log(`STORAGE_DRIVER=${env.STORAGE_DRIVER}: nothing to initialise`);
    return;
  }
  const { client } = require('../src/services/storage').driver('s3');
  try {
    await client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }));
    console.log(`Bucket "${env.S3_BUCKET}" already exists`);
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }));
    console.log(`Bucket "${env.S3_BUCKET}" created`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
