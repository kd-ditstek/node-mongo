'use strict';

const mongoose = require('mongoose');
const env = require('../config/env');
const { basePlugin } = require('./plugins/base.plugin');

/**
 * The single configured Mongoose instance. Every model file requires this module (not 'mongoose'
 * directly) so global settings and plugins are guaranteed to be registered before any model compiles.
 */

// Every query inside `connection.transaction(fn)` automatically joins the transaction's session
// (no need to thread `{ session }` through every call). See database/transaction.js.
mongoose.set('transactionAsyncLocalStorage', true);
// Unknown filter keys are rejected by schema casting rather than silently matching.
mongoose.set('strictQuery', true);
// Operator injection (`{ "$gt": "" }` in a body or query string) is prevented upstream: every input
// is parsed by a zod schema into primitive types, and Express uses the flat "simple" query parser.
mongoose.set('autoIndex', env.MONGODB_AUTO_INDEX);
mongoose.set('autoCreate', true);
if (env.MONGODB_DEBUG) mongoose.set('debug', true);

mongoose.plugin(basePlugin);

module.exports = mongoose;
