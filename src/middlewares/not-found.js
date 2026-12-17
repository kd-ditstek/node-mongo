'use strict';

const { NotFoundError } = require('../utils/errors');

module.exports = function notFound(req, res, next) {
  next(new NotFoundError(`Route ${req.method} ${req.path}`, { code: 'ROUTE_NOT_FOUND' }));
};
