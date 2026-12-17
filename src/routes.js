'use strict';

/** Every API module router, mounted under API_PREFIX + basePath. */
module.exports = [
  require('./modules/auth/auth.routes'),
  require('./modules/organizations/organization.routes'),
  require('./modules/users/user.routes'),
  require('./modules/roles/role.routes'),
  require('./modules/permissions/permission.routes'),
  require('./modules/categories/category.routes'),
  require('./modules/products/product.routes'),
  require('./modules/warehouses/warehouse.routes'),
  require('./modules/inventory/inventory.routes'),
  require('./modules/orders/order.routes'),
  require('./modules/files/file.routes'),
  require('./modules/notifications/notification.routes'),
  require('./modules/audit-logs/audit-log.routes'),
  require('./modules/webhooks/webhook.routes'),
  require('./modules/reports/report.routes'),
  require('./modules/admin/admin.routes'),
];
