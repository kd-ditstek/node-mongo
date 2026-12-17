'use strict';

/**
 * Single source of truth for permissions and system roles (requirements Module 3).
 *
 * Permission keys follow `resource:action`. Route definitions reference these keys, the role
 * service validates custom roles against them, and the seeder syncs the system roles below.
 *
 * Super Admin is not an organization role: it is the explicit, audited `isSuperAdmin` flag on a
 * user (requirements Module 4: "Super Admin access must be explicit and controlled"). Super admins
 * implicitly hold every permission, including the platform-only ones.
 */
const PERMISSIONS = {
  'organizations:read': 'View organization details',
  'organizations:update': 'Update own organization settings',
  'organizations:manage': 'Create, update and change status of any organization (platform)',
  'users:read': 'View organization users',
  'users:create': 'Create users / add existing users to the organization',
  'users:update': 'Update users, their roles and account status',
  'users:delete': 'Remove users from the organization',
  'roles:read': 'View roles and permissions',
  'roles:manage': 'Create, update and delete custom roles',
  'categories:read': 'View categories',
  'categories:manage': 'Create, update and delete categories',
  'products:read': 'View products',
  'products:manage': 'Create, update and delete products',
  'warehouses:read': 'View warehouses',
  'warehouses:manage': 'Create, update and delete warehouses',
  'inventory:read': 'View inventory levels and stock movements',
  'inventory:manage': 'Add, adjust, transfer, reserve and release stock',
  'orders:create': 'Place orders',
  'orders:read_own': 'View own orders',
  'orders:read': 'View all orders of the organization',
  'orders:manage': 'Update order status and cancel any order',
  'files:read': 'View and download files',
  'files:upload': 'Upload files',
  'files:delete': 'Delete any file of the organization',
  'notifications:send': 'Send notifications to users',
  'notifications:manage': 'Manage notification templates and view delivery history',
  'audit:read': 'View audit logs',
  'webhooks:manage': 'Manage webhook endpoints and deliveries',
  'reports:read': 'View and export reports',
  'queues:monitor': 'View and retry background jobs (platform)',
};

/** Permissions only a super admin can exercise. Organization roles can never contain them. */
const PLATFORM_PERMISSIONS = ['organizations:manage', 'queues:monitor'];

const ALL = Object.keys(PERMISSIONS);
const ORG_ALL = ALL.filter((p) => !PLATFORM_PERMISSIONS.includes(p));

const ROLES = {
  org_admin: {
    name: 'Organization Admin',
    description: 'Full control over one organization',
    permissions: ORG_ALL,
  },
  manager: {
    name: 'Manager',
    description: 'Manages catalogue, warehouses, inventory, orders and reports',
    permissions: [
      'organizations:read',
      'users:read',
      'roles:read',
      'categories:read',
      'categories:manage',
      'products:read',
      'products:manage',
      'warehouses:read',
      'warehouses:manage',
      'inventory:read',
      'inventory:manage',
      'orders:read',
      'orders:manage',
      'files:read',
      'files:upload',
      'files:delete',
      'notifications:send',
      'audit:read',
      'reports:read',
    ],
  },
  employee: {
    name: 'Employee',
    description: 'Day-to-day operations staff',
    permissions: [
      'organizations:read',
      'categories:read',
      'products:read',
      'warehouses:read',
      'inventory:read',
      'orders:read',
      'files:read',
      'files:upload',
    ],
  },
  customer: {
    name: 'Customer',
    description: 'End customer who can browse products and place orders',
    permissions: ['categories:read', 'products:read', 'orders:create', 'orders:read_own'],
  },
};

const DEFAULT_CUSTOMER_ROLE = 'customer';
const ORG_ADMIN_ROLE = 'org_admin';

module.exports = { PERMISSIONS, PLATFORM_PERMISSIONS, ALL, ORG_ALL, ROLES, DEFAULT_CUSTOMER_ROLE, ORG_ADMIN_ROLE };
