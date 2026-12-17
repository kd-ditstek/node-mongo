'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');

/**
 * Per-request context (request id, client ip, authenticated user) available anywhere
 * in the call chain without threading `req` through every function.
 */
const storage = new AsyncLocalStorage();

function run(context, fn) {
  return storage.run(context, fn);
}

function get() {
  return storage.getStore() || {};
}

function set(values) {
  const store = storage.getStore();
  if (store) Object.assign(store, values);
}

module.exports = { run, get, set, storage };
