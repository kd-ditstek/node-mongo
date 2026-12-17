'use strict';

const { connection } = require('./connection');
const logger = require('../utils/logger');

/**
 * Runs `fn` inside a MongoDB multi-document transaction.
 *
 *  - Every Mongoose operation awaited inside `fn` joins the transaction automatically
 *    (mongoose `transactionAsyncLocalStorage`), so services don't thread sessions around.
 *  - Transient errors (write conflicts between concurrent transactions, primary elections) and
 *    unknown commit results are retried by the driver's `withTransaction` loop. `fn` may therefore
 *    run more than once: it must not perform non-database side effects directly.
 *  - Side effects belong in `tx.afterCommit(cb)`: callbacks run once, only after a successful commit
 *    (never after a rollback), and their failures are logged, never thrown, because the data is
 *    already committed.
 *
 * Requires a replica set (see docker-compose.yml); standalone servers reject transactions.
 *
 * @template T
 * @param {(tx: {session: import('mongoose').ClientSession, afterCommit: (cb: () => any) => void}) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withTransaction(fn) {
  let hooks = [];
  let result;
  await connection.transaction(async (session) => {
    hooks = []; // reset on every retry attempt
    result = await fn({ session, afterCommit: (cb) => hooks.push(cb) });
  });
  for (const hook of hooks) {
    try {
      await hook();
    } catch (err) {
      logger.error({ err }, 'afterCommit hook failed');
    }
  }
  return result;
}

module.exports = { withTransaction };
