import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROLE_PERMISSIONS,
  hasAnyPermission,
  hasPermission,
  isValidRoleCode,
  resolveEffectivePermissions,
  resolveMultiRolePermissions,
} from './rbac';

test('PRD 3.2: Owner has full permissions including sensitive controls', () => {
  const ownerPerms = DEFAULT_ROLE_PERMISSIONS.owner;
  assert.equal(hasPermission(ownerPerms, 'users.manage'), true);
  assert.equal(hasPermission(ownerPerms, 'settings.manage'), true);
  assert.equal(hasPermission(ownerPerms, 'audit.view'), true);
  assert.equal(hasPermission(ownerPerms, 'finance.journal_manual'), true);
});

test('PRD 3.2: Admin does NOT automatically get sensitive user-management or settings permissions', () => {
  const adminPerms = DEFAULT_ROLE_PERMISSIONS.admin;
  assert.equal(hasPermission(adminPerms, 'products.manage'), true);
  assert.equal(hasPermission(adminPerms, 'users.manage'), false);
  assert.equal(hasPermission(adminPerms, 'settings.manage'), false);
  assert.equal(hasPermission(adminPerms, 'audit.view'), false);
});

test('PRD 3.2: Kasir can access POS & limited reports/inventory but cannot manage recipes, HPP, or finance', () => {
  const kasirPerms = DEFAULT_ROLE_PERMISSIONS.kasir;
  assert.equal(hasPermission(kasirPerms, 'pos.access'), true);
  assert.equal(hasPermission(kasirPerms, 'pos.shift'), true);
  assert.equal(hasPermission(kasirPerms, 'products.view'), true);
  assert.equal(hasPermission(kasirPerms, 'products.manage'), false);
  assert.equal(hasPermission(kasirPerms, 'recipes.view'), false);
  assert.equal(hasPermission(kasirPerms, 'hpp.view'), false);
  assert.equal(hasPermission(kasirPerms, 'finance.view'), false);
  assert.equal(hasPermission(kasirPerms, 'pos.refund'), false);
});

test('PRD 3.2: Granular per-user overrides allow Owner to restrict or expand permissions independently of role name', () => {
  const restrictedAdmin = resolveEffectivePermissions(DEFAULT_ROLE_PERMISSIONS.admin, [
    { permissionCode: 'finance.manage', granted: false },
    { permissionCode: 'users.manage', granted: true },
  ]);

  assert.equal(hasPermission(restrictedAdmin, 'finance.manage'), false);
  assert.equal(hasPermission(restrictedAdmin, 'users.manage'), true);

  const authorizedKasir = resolveEffectivePermissions(DEFAULT_ROLE_PERMISSIONS.kasir, [
    { permissionCode: 'pos.refund', granted: true },
  ]);
  assert.equal(hasPermission(authorizedKasir, 'pos.refund'), true);
});

test('hasAnyPermission checks array membership accurately', () => {
  const perms = DEFAULT_ROLE_PERMISSIONS.inventory_staff;
  assert.equal(hasAnyPermission(perms, ['pos.access', 'inventory.opname']), true);
  assert.equal(hasAnyPermission(perms, ['pos.access', 'finance.manage']), false);
  assert.equal(isValidRoleCode('inventory_staff'), true);
  assert.equal(isValidRoleCode('superadmin'), false);
});

test('PRD 8.1: resolveMultiRolePermissions unions multiple roles and applies user overrides', () => {
  const combined = resolveMultiRolePermissions(['kasir', 'inventory_staff'], [
    { permissionCode: 'inventory.opname', granted: false },
  ]);
  assert.equal(hasPermission(combined, 'pos.access'), true);
  assert.equal(hasPermission(combined, 'inventory.manage'), true);
  assert.equal(hasPermission(combined, 'inventory.opname'), false);
});
