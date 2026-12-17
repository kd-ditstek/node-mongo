'use strict';

/** In-memory list of route definitions collected by utils/router.js, consumed by the OpenAPI builder. */
const routes = [];

module.exports = {
  add(route) {
    routes.push(route);
  },
  all() {
    return routes;
  },
};
