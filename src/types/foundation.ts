import type { PermissionCode, RoleCode } from '../lib/rbac.ts';

export interface UserRoleBadge {
  code: RoleCode;
  name: string;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  fullName: string;
  roleCode: RoleCode;
  roleName: string;
  roles?: UserRoleBadge[];
  isActive: boolean;
  permissions: PermissionCode[];
}

export interface RoleItem {
  id: number;
  code: RoleCode;
  name: string;
  description: string;
}

export interface PermissionItem {
  id: number;
  code: PermissionCode;
  module: string;
  label: string;
  description: string;
  sensitive: boolean;
}

export interface ManagedUser {
  id: number;
  username: string;
  email: string;
  fullName: string;
  isActive: boolean;
  roleCode: RoleCode;
  roleName: string;
  roles?: UserRoleBadge[];
  overrides: Array<{ permissionCode: PermissionCode; granted: boolean }>;
  effectivePermissions: PermissionCode[];
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogItem {
  id: number;
  actorId: number | null;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  before: unknown;
  after: unknown;
  createdAt: string;
}

export interface FoundationSummary {
  stats: {
    totalUsers: number;
    activeUsers: number;
    roleCount: number;
    auditCount: number;
    userPermissionCount: number;
    productCount?: number;
    categoryCount?: number;
    ingredientCount?: number;
    supplierCount?: number;
    recipeCount?: number;
    todaySalesCount?: number;
    todayRevenueIdr?: number | null;
    isPersonalPosScope?: boolean;
    openShiftsCount?: number;
    lowStockCount?: number;
    todayMovementsCount?: number;
    pendingPoCount?: number;
  };
  settings: Record<string, string>;
  recentLogs: Array<{
    id: number;
    actor_name: string;
    actor_role: string;
    action: string;
    entity_type: string;
    summary: string;
    created_at: string;
  }>;
}

export type ActiveRoute =
  | 'dashboard'
  | 'pos'
  | 'products'
  | 'recipes'
  | 'inventory'
  | 'purchasing'
  | 'hpp'
  | 'finance'
  | 'reports'
  | 'employees'
  | 'audit'
  | 'settings';
