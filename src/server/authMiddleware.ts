import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../db/database.ts';
import {
  hasAnyPermission,
  hasPermission,
  resolveEffectivePermissions,
  type PermissionCode,
  type RoleCode,
  type UserPermissionOverride,
} from '../lib/rbac.ts';
import { hashSessionToken } from '../lib/security.ts';

export interface UserRoleBadge {
  code: RoleCode;
  name: string;
}

export interface AuthenticatedUser {
  id: number;
  username: string;
  email: string;
  fullName: string;
  roleCode: RoleCode;
  roleName: string;
  roles: UserRoleBadge[];
  isActive: boolean;
  permissions: PermissionCode[];
}

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  authTokenHash?: string;
}

export const SESSION_COOKIE_NAME = 'gavii_session';

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

function isSafeCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.get('x-requested-with') !== 'GaviiApp') {
    return false;
  }
  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const expectedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
      if (!expectedHost || originHost !== expectedHost) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export function loadUserWithEffectivePermissions(
  db: DatabaseSync,
  userId: number,
): AuthenticatedUser | null {
  const userRow = db
    .prepare(
      `
      SELECT u.id, u.username, u.email, u.full_name, u.is_active,
             r.id AS role_id, r.code AS role_code, r.name AS role_name
      FROM users u
      INNER JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `,
    )
    .get(userId) as
    | {
        id: number;
        username: string;
        email: string;
        full_name: string;
        is_active: number;
        role_id: number;
        role_code: RoleCode;
        role_name: string;
      }
    | undefined;

  if (!userRow || userRow.is_active !== 1) {
    return null;
  }

  const assignedRoleRows = db
    .prepare(
      `
      SELECT r.id, r.code, r.name
      FROM user_roles ur
      INNER JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = ?
      ORDER BY ur.is_primary DESC, r.id ASC
    `,
    )
    .all(userRow.id) as Array<{ id: number; code: RoleCode; name: string }>;

  const effectiveRoles =
    assignedRoleRows.length > 0
      ? assignedRoleRows
      : [{ id: userRow.role_id, code: userRow.role_code, name: userRow.role_name }];

  const roleIds = effectiveRoles.map((r) => r.id);
  const placeholders = roleIds.map(() => '?').join(', ');

  const rolePerms = db
    .prepare(
      `
      SELECT DISTINCT p.code
      FROM role_permissions rp
      INNER JOIN permissions p ON p.id = rp.permission_id
      WHERE rp.role_id IN (${placeholders})
    `,
    )
    .all(...roleIds) as Array<{ code: PermissionCode }>;

  const userOverrideRows = db
    .prepare(
      `
      SELECT p.code AS permissionCode, up.granted
      FROM user_permissions up
      INNER JOIN permissions p ON p.id = up.permission_id
      WHERE up.user_id = ?
    `,
    )
    .all(userRow.id) as Array<{ permissionCode: PermissionCode; granted: number }>;

  const overrides: UserPermissionOverride[] = userOverrideRows.map((row) => ({
    permissionCode: row.permissionCode,
    granted: row.granted === 1,
  }));

  const effectivePermissions = resolveEffectivePermissions(
    rolePerms.map((rp) => rp.code),
    overrides,
  );

  return {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email,
    fullName: userRow.full_name,
    roleCode: effectiveRoles[0].code,
    roleName: effectiveRoles[0].name,
    roles: effectiveRoles.map((r) => ({ code: r.code, name: r.name })),
    isActive: userRow.is_active === 1,
    permissions: effectivePermissions,
  };
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let rawToken = '';
  let usedCookie = false;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      rawToken = cookies[SESSION_COOKIE_NAME].trim();
      usedCookie = true;
    }
  }

  if (!rawToken) {
    res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
    return;
  }

  if (usedCookie && !isSafeCookieMutation(req)) {
    res.status(403).json({ error: 'Permintaan tidak lolos validasi keamanan sesi.' });
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  const db = getDb();

  const sessionRow = db
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as { user_id: number; expires_at: string } | undefined;

  if (!sessionRow) {
    res.status(401).json({ error: 'Sesi sudah berakhir atau tidak valid. Silakan masuk kembali.' });
    return;
  }

  if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    res.status(401).json({ error: 'Sesi telah kedaluwarsa. Silakan masuk kembali.' });
    return;
  }

  const user = loadUserWithEffectivePermissions(db, sessionRow.user_id);
  if (!user) {
    res.status(403).json({ error: 'Akun tidak aktif atau tidak ditemukan.' });
    return;
  }

  req.authUser = user;
  req.authTokenHash = tokenHash;
  next();
}

export function requirePermission(permission: PermissionCode) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Autentikasi diperlukan.' });
      return;
    }

    if (!hasPermission(req.authUser.permissions, permission)) {
      res.status(403).json({
        error: `Akses ditolak. Diperlukan izin "${permission}".`,
      });
      return;
    }

    next();
  };
}

export function requireAnyPermission(permissions: readonly PermissionCode[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Autentikasi diperlukan.' });
      return;
    }

    if (!hasAnyPermission(req.authUser.permissions, permissions)) {
      res.status(403).json({
        error: `Akses ditolak. Diperlukan salah satu izin: ${permissions.join(', ')}.`,
      });
      return;
    }

    next();
  };
}
