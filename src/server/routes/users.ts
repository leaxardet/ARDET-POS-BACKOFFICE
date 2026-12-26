import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  DEFAULT_ROLE_PERMISSIONS,
  isValidPermissionCode,
  isValidRoleCode,
  resolveEffectivePermissions,
  type PermissionCode,
  type RoleCode,
} from '../../lib/rbac.ts';
import {
  hashPassword,
  validateEmail,
  validatePasswordStrength,
  validateUsername,
} from '../../lib/security.ts';
import { recordAuditLog } from '../audit.ts';
import {
  loadUserWithEffectivePermissions,
  requireAuth,
  requirePermission,
} from '../authMiddleware.ts';
import type { AuthenticatedUser, AuthRequest } from '../authMiddleware.ts';

export const usersRouter = Router();

function isOwnerActor(actor: AuthenticatedUser): boolean {
  return actor.roleCode === 'owner' || (actor.roles?.some((r) => r.code === 'owner') ?? false);
}

function actorCoversPermissions(
  actor: AuthenticatedUser,
  requiredPermissions: readonly PermissionCode[],
): boolean {
  if (isOwnerActor(actor)) return true;
  return requiredPermissions.every((perm) => actor.permissions.includes(perm));
}

function collectDefaultPermissionsForRoles(roleCodes: readonly RoleCode[]): PermissionCode[] {
  const perms = new Set<PermissionCode>();
  for (const code of roleCodes) {
    for (const p of DEFAULT_ROLE_PERMISSIONS[code] ?? []) {
      perms.add(p);
    }
  }
  return Array.from(perms);
}

function parseRoleSelection(
  primaryInput: unknown,
  extraListInput: unknown,
): { ok: true; primary: RoleCode; roleCodes: RoleCode[] } | { ok: false; error: string } {
  if (!isValidRoleCode(primaryInput)) {
    return { ok: false, error: 'Role utama tidak valid.' };
  }
  const unique: RoleCode[] = [primaryInput];
  if (extraListInput !== undefined) {
    if (!Array.isArray(extraListInput)) {
      return { ok: false, error: 'Daftar role tambahan tidak valid.' };
    }
    for (const item of extraListInput) {
      if (!isValidRoleCode(item)) {
        return { ok: false, error: 'Terdapat kode role tambahan yang tidak valid.' };
      }
      if (!unique.includes(item)) {
        unique.push(item);
      }
    }
  }
  return { ok: true, primary: primaryInput, roleCodes: unique };
}

usersRouter.use(requireAuth);

usersRouter.get('/roles', requirePermission('users.view'), (_req, res) => {
  try {
    const db = getDb();
    const roles = db.prepare('SELECT id, code, name, description FROM roles ORDER BY id ASC').all() as Array<{
      id: number;
      code: RoleCode;
      name: string;
      description: string;
    }>;

    const permissions = db
      .prepare('SELECT id, code, module, label, description, sensitive FROM permissions ORDER BY id ASC')
      .all() as Array<{
      id: number;
      code: PermissionCode;
      module: string;
      label: string;
      description: string;
      sensitive: number;
    }>;

    const rolePermRows = db
      .prepare(
        `SELECT r.code AS roleCode, p.code AS permCode
         FROM role_permissions rp
         INNER JOIN roles r ON r.id = rp.role_id
         INNER JOIN permissions p ON p.id = rp.permission_id`,
      )
      .all() as Array<{ roleCode: RoleCode; permCode: PermissionCode }>;

    const defaultPermissionsByRole: Record<string, PermissionCode[]> = {};
    for (const role of roles) {
      defaultPermissionsByRole[role.code] = [];
    }
    for (const row of rolePermRows) {
      defaultPermissionsByRole[row.roleCode]?.push(row.permCode);
    }

    res.json({
      roles,
      permissions: permissions.map((p) => ({ ...p, sensitive: p.sensitive === 1 })),
      defaultPermissionsByRole,
    });
  } catch (error) {
    console.error('Failed to fetch roles & permissions:', error);
    res.status(500).json({ error: 'Gagal memuat daftar role dan permission.' });
  }
});

usersRouter.get('/', requirePermission('users.view'), (_req, res) => {
  try {
    const db = getDb();
    const userRows = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.is_active, u.created_at, u.updated_at,
                r.id AS role_id, r.code AS role_code, r.name AS role_name
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         ORDER BY u.id ASC`,
      )
      .all() as Array<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      is_active: number;
      created_at: string;
      updated_at: string;
      role_id: number;
      role_code: RoleCode;
      role_name: string;
    }>;

    const userRoleRows = db
      .prepare(
        `SELECT ur.user_id, r.id AS role_id, r.code AS role_code, r.name AS role_name
         FROM user_roles ur
         INNER JOIN roles r ON r.id = ur.role_id
         ORDER BY ur.is_primary DESC, r.id ASC`,
      )
      .all() as Array<{ user_id: number; role_id: number; role_code: RoleCode; role_name: string }>;

    const rolePermsRows = db
      .prepare(
        `SELECT rp.role_id, p.code
         FROM role_permissions rp
         INNER JOIN permissions p ON p.id = rp.permission_id`,
      )
      .all() as Array<{ role_id: number; code: PermissionCode }>;

    const userOverrideRows = db
      .prepare(
        `SELECT up.user_id, p.code AS permissionCode, up.granted
         FROM user_permissions up
         INNER JOIN permissions p ON p.id = up.permission_id`,
      )
      .all() as Array<{ user_id: number; permissionCode: PermissionCode; granted: number }>;

    const userRolesMap = new Map<number, Array<{ id: number; code: RoleCode; name: string }>>();
    for (const row of userRoleRows) {
      const list = userRolesMap.get(row.user_id) ?? [];
      list.push({ id: row.role_id, code: row.role_code, name: row.role_name });
      userRolesMap.set(row.user_id, list);
    }

    const rolePermsMap = new Map<number, PermissionCode[]>();
    for (const row of rolePermsRows) {
      const list = rolePermsMap.get(row.role_id) ?? [];
      list.push(row.code);
      rolePermsMap.set(row.role_id, list);
    }

    const overridesMap = new Map<number, Array<{ permissionCode: PermissionCode; granted: boolean }>>();
    for (const row of userOverrideRows) {
      const list = overridesMap.get(row.user_id) ?? [];
      list.push({ permissionCode: row.permissionCode, granted: row.granted === 1 });
      overridesMap.set(row.user_id, list);
    }

    const users = userRows.map((u) => {
      const assignedRoles = userRolesMap.get(u.id) ?? [
        { id: u.role_id, code: u.role_code, name: u.role_name },
      ];
      const combinedRolePerms = new Set<PermissionCode>();
      for (const r of assignedRoles) {
        for (const p of rolePermsMap.get(r.id) ?? []) {
          combinedRolePerms.add(p);
        }
      }
      const overrides = overridesMap.get(u.id) ?? [];
      const effectivePermissions = resolveEffectivePermissions(Array.from(combinedRolePerms), overrides);
      return {
        id: u.id,
        username: u.username,
        email: u.email,
        fullName: u.full_name,
        isActive: u.is_active === 1,
        roleCode: assignedRoles[0].code,
        roleName: assignedRoles[0].name,
        roles: assignedRoles.map((r) => ({ code: r.code, name: r.name })),
        overrides,
        effectivePermissions,
        createdAt: u.created_at,
        updatedAt: u.updated_at,
      };
    });

    res.json({ users });
  } catch (error) {
    console.error('Failed to list users:', error);
    res.status(500).json({ error: 'Gagal memuat daftar pengguna.' });
  }
});

usersRouter.post('/', requirePermission('users.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { fullName, username, email, password, roleCode, roleCodes } = req.body ?? {};

    const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
    const cleanUsername = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    if (cleanName.length < 2) {
      res.status(400).json({ error: 'Nama lengkap minimal 2 karakter.' });
      return;
    }

    const uCheck = validateUsername(cleanUsername);
    if (!uCheck.valid) {
      res.status(400).json({ error: uCheck.error });
      return;
    }

    const eCheck = validateEmail(cleanEmail);
    if (!eCheck.valid) {
      res.status(400).json({ error: eCheck.error });
      return;
    }

    const pCheck = validatePasswordStrength(rawPassword);
    if (!pCheck.valid) {
      res.status(400).json({ error: pCheck.error });
      return;
    }

    const parsedRoles = parseRoleSelection(roleCode, roleCodes);
    if (!parsedRoles.ok) {
      res.status(400).json({ error: parsedRoles.error });
      return;
    }

    if (parsedRoles.roleCodes.includes('owner') && !isOwnerActor(actor)) {
      res.status(403).json({ error: 'Hanya Owner yang dapat membuat akun dengan role Owner.' });
      return;
    }

    const requiredPerms = collectDefaultPermissionsForRoles(parsedRoles.roleCodes);
    if (!actorCoversPermissions(actor, requiredPerms)) {
      res.status(403).json({
        error: 'Anda tidak memiliki seluruh izin bawaan untuk menetapkan kombinasi role tersebut.',
      });
      return;
    }

    const db = getDb();
    const existingUsername = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = ?')
      .get(cleanUsername);
    const existingEmail = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = ?')
      .get(cleanEmail);
    if (existingUsername && existingEmail) {
      res.status(409).json({
        error: `Username "@${cleanUsername}" dan email "${cleanEmail}" sudah digunakan.`,
      });
      return;
    }
    if (existingUsername) {
      res.status(409).json({ error: `Username "@${cleanUsername}" sudah digunakan. Gunakan username lain.` });
      return;
    }
    if (existingEmail) {
      res.status(409).json({ error: `Email "${cleanEmail}" sudah digunakan oleh akun lain.` });
      return;
    }

    const roleRows = db.prepare('SELECT id, code, name FROM roles').all() as Array<{
      id: number;
      code: RoleCode;
      name: string;
    }>;
    const roleMap = new Map(roleRows.map((r) => [r.code, r]));
    const primaryRole = roleMap.get(parsedRoles.primary);
    if (!primaryRole) {
      res.status(400).json({ error: 'Role tidak ditemukan.' });
      return;
    }
    for (const code of parsedRoles.roleCodes) {
      if (!roleMap.has(code)) {
        res.status(400).json({ error: `Role "${code}" tidak ditemukan di sistem.` });
        return;
      }
    }

    const passwordHash = hashPassword(rawPassword);
    const now = new Date().toISOString();

    const newUserId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(cleanUsername, cleanEmail, cleanName, passwordHash, primaryRole.id, actor.id, now, now);

      const id = Number(info.lastInsertRowid);

      const insertUserRole = db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const code of parsedRoles.roleCodes) {
        const r = roleMap.get(code);
        if (!r) continue;
        insertUserRole.run(id, r.id, code === parsedRoles.primary ? 1 : 0, actor.id, now);
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: id,
        summary: `Membuat akun ${cleanName} (@${cleanUsername}) dengan role ${parsedRoles.roleCodes
          .map((c) => roleMap.get(c)?.name ?? c)
          .join(' + ')}`,
        after: {
          username: cleanUsername,
          email: cleanEmail,
          roleCode: parsedRoles.primary,
          roleCodes: parsedRoles.roleCodes,
          isActive: true,
        },
      });

      return id;
    });

    res.status(201).json({ id: newUserId, message: 'Akun pengguna berhasil dibuat.' });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    if (/UNIQUE constraint failed/i.test(errMsg)) {
      res.status(409).json({ error: 'Username atau email sudah digunakan oleh akun lain.' });
      return;
    }
    console.error('Create user failed:', error);
    res.status(500).json({ error: 'Gagal membuat akun pengguna.' });
  }
});

usersRouter.patch('/:id', requirePermission('users.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const targetId = Number(req.params['id']);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'ID pengguna tidak valid.' });
      return;
    }

    const db = getDb();
    const target = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.is_active, r.code AS role_code, r.name AS role_name
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(targetId) as
      | {
          id: number;
          username: string;
          email: string;
          full_name: string;
          is_active: number;
          role_code: RoleCode;
          role_name: string;
        }
      | undefined;

    if (!target) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }

    const currentRoleRows = db
      .prepare(
        `SELECT r.code
         FROM user_roles ur
         INNER JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = ?
         ORDER BY ur.is_primary DESC, r.id ASC`,
      )
      .all(target.id) as Array<{ code: RoleCode }>;
    const currentRoleCodes: RoleCode[] =
      currentRoleRows.length > 0 ? currentRoleRows.map((r) => r.code) : [target.role_code];

    const targetIsOwner = currentRoleCodes.includes('owner');
    if (targetIsOwner && !isOwnerActor(actor)) {
      res.status(403).json({ error: 'Hanya Owner yang dapat mengubah akun Owner.' });
      return;
    }

    if (!isOwnerActor(actor)) {
      const targetLoaded = loadUserWithEffectivePermissions(db, target.id);
      const targetPerms = targetLoaded?.permissions ?? collectDefaultPermissionsForRoles(currentRoleCodes);
      if (!actorCoversPermissions(actor, targetPerms)) {
        res.status(403).json({
          error: 'Anda tidak dapat mengubah akun yang memiliki izin lebih tinggi dari akun Anda.',
        });
        return;
      }
    }

    const { fullName, roleCode, roleCodes, isActive, newPassword } = req.body ?? {};
    let nextName = target.full_name;
    if (fullName !== undefined) {
      const trimmedName = typeof fullName === 'string' ? fullName.trim() : '';
      if (trimmedName.length < 2) {
        res.status(400).json({ error: 'Nama lengkap minimal 2 karakter.' });
        return;
      }
      nextName = trimmedName;
    }

    if (isActive !== undefined && typeof isActive !== 'boolean') {
      res.status(400).json({ error: 'Status aktif akun tidak valid.' });
      return;
    }

    let nextPrimaryRole: RoleCode = target.role_code;
    let nextRoleCodes: RoleCode[] = currentRoleCodes;
    const updatingRoles = roleCode !== undefined || roleCodes !== undefined;

    if (updatingRoles) {
      const primaryCandidate = roleCode !== undefined ? roleCode : target.role_code;
      const parsedRoles = parseRoleSelection(primaryCandidate, roleCodes);
      if (!parsedRoles.ok) {
        res.status(400).json({ error: parsedRoles.error });
        return;
      }
      if (parsedRoles.roleCodes.includes('owner') && !isOwnerActor(actor)) {
        res.status(403).json({ error: 'Hanya Owner yang dapat menetapkan role Owner.' });
        return;
      }
      const requiredPerms = collectDefaultPermissionsForRoles(parsedRoles.roleCodes);
      if (!actorCoversPermissions(actor, requiredPerms)) {
        res.status(403).json({
          error: 'Anda tidak dapat mempromosikan akun ke kombinasi role tersebut karena melebihi izin Anda.',
        });
        return;
      }
      nextPrimaryRole = parsedRoles.primary;
      nextRoleCodes = parsedRoles.roleCodes;

      if (target.id === actor.id) {
        const selfOverrideRows = db
          .prepare(
            `SELECT p.code AS permissionCode, up.granted
             FROM user_permissions up
             INNER JOIN permissions p ON p.id = up.permission_id
             WHERE up.user_id = ?`,
          )
          .all(actor.id) as Array<{ permissionCode: PermissionCode; granted: number }>;
        const nextSelfPerms = resolveEffectivePermissions(
          collectDefaultPermissionsForRoles(nextRoleCodes),
          selfOverrideRows.map((o) => ({ permissionCode: o.permissionCode, granted: o.granted === 1 })),
        );
        if (!nextSelfPerms.includes('users.manage')) {
          res.status(400).json({
            error: 'Anda tidak dapat mengubah role sendiri karena akan mencabut izin users.manage.',
          });
          return;
        }
      }
    }

    const nextActive = typeof isActive === 'boolean' ? isActive : target.is_active === 1;

    if (target.id === actor.id && !nextActive) {
      res.status(400).json({ error: 'Anda tidak dapat menonaktifkan akun Anda sendiri.' });
      return;
    }

    if (targetIsOwner && (!nextRoleCodes.includes('owner') || !nextActive)) {
      const activeOwners = db
        .prepare(
          `SELECT COUNT(DISTINCT u.id) AS cnt
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           INNER JOIN roles r ON r.id = COALESCE(ur.role_id, u.role_id)
           WHERE r.code = 'owner' AND u.is_active = 1 AND u.id != ?`,
        )
        .get(target.id) as { cnt: number };

      if (activeOwners.cnt === 0) {
        res.status(400).json({ error: 'Minimal harus ada satu Owner aktif di dalam sistem.' });
        return;
      }
    }

    let nextPasswordHash: string | null = null;
    if (typeof newPassword === 'string' && newPassword.length > 0) {
      const pCheck = validatePasswordStrength(newPassword);
      if (!pCheck.valid) {
        res.status(400).json({ error: pCheck.error });
        return;
      }
      nextPasswordHash = hashPassword(newPassword);
    }

    const roleRows = db.prepare('SELECT id, code, name FROM roles').all() as Array<{
      id: number;
      code: RoleCode;
      name: string;
    }>;
    const roleMap = new Map(roleRows.map((r) => [r.code, r]));
    const primaryRoleRow = roleMap.get(nextPrimaryRole)!;
    const now = new Date().toISOString();

    const rolesChanged =
      currentRoleCodes.length !== nextRoleCodes.length ||
      currentRoleCodes.some((code, idx) => code !== nextRoleCodes[idx]);

    withTransaction(db, () => {
      if (nextPasswordHash) {
        db.prepare(
          `UPDATE users SET full_name = ?, role_id = ?, is_active = ?, password_hash = ?, updated_at = ? WHERE id = ?`,
        ).run(nextName, primaryRoleRow.id, nextActive ? 1 : 0, nextPasswordHash, now, target.id);
      } else {
        db.prepare(`UPDATE users SET full_name = ?, role_id = ?, is_active = ?, updated_at = ? WHERE id = ?`).run(
          nextName,
          primaryRoleRow.id,
          nextActive ? 1 : 0,
          now,
          target.id,
        );
      }

      if (updatingRoles) {
        db.prepare('DELETE FROM user_roles WHERE user_id = ?').run(target.id);
        const insertUserRole = db.prepare(
          `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const code of nextRoleCodes) {
          const r = roleMap.get(code);
          if (!r) continue;
          insertUserRole.run(target.id, r.id, code === nextPrimaryRole ? 1 : 0, actor.id, now);
        }
      }

      if (!nextActive || nextPasswordHash !== null || rolesChanged) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'USER_UPDATED',
        entityType: 'user',
        entityId: target.id,
        summary: `Memperbarui akun @${target.username} (${nextRoleCodes.join('+')}, ${nextActive ? 'Aktif' : 'Nonaktif'}${nextPasswordHash ? ', password direset' : ''})`,
        before: {
          fullName: target.full_name,
          roleCode: target.role_code,
          roleCodes: currentRoleCodes,
          isActive: target.is_active === 1,
        },
        after: {
          fullName: nextName,
          roleCode: nextPrimaryRole,
          roleCodes: nextRoleCodes,
          isActive: nextActive,
          passwordReset: Boolean(nextPasswordHash),
        },
      });
    });

    res.json({ message: 'Data pengguna berhasil diperbarui.' });
  } catch (error) {
    console.error('Update user failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui pengguna.' });
  }
});

usersRouter.put('/:id/permissions', requirePermission('users.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const targetId = Number(req.params['id']);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'ID pengguna tidak valid.' });
      return;
    }

    const { overrides } = req.body ?? {};
    if (!Array.isArray(overrides)) {
      res.status(400).json({ error: 'Format override permission harus berupa daftar.' });
      return;
    }

    const seenPermissionCodes = new Set<PermissionCode>();
    for (const item of overrides) {
      if (!item || !isValidPermissionCode(item.permissionCode) || typeof item.granted !== 'boolean') {
        res.status(400).json({ error: 'Terdapat kode permission atau nilai status yang tidak valid.' });
        return;
      }
      if (seenPermissionCodes.has(item.permissionCode)) {
        res.status(400).json({
          error: `Terdapat duplikasi izin "${item.permissionCode}" dalam permintaan.`,
        });
        return;
      }
      seenPermissionCodes.add(item.permissionCode);
      if (item.granted && !isOwnerActor(actor) && !actor.permissions.includes(item.permissionCode)) {
        res.status(403).json({
          error: `Anda tidak dapat memberikan izin "${item.permissionCode}" yang tidak Anda miliki.`,
        });
        return;
      }
    }

    const db = getDb();
    const target = db
      .prepare(
        `SELECT u.id, u.username, r.code AS role_code
         FROM users u
         INNER JOIN roles r ON r.id = u.role_id
         WHERE u.id = ?`,
      )
      .get(targetId) as { id: number; username: string; role_code: RoleCode } | undefined;

    if (!target) {
      res.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }

    const targetRoles = db
      .prepare(
        `SELECT r.code FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      )
      .all(target.id) as Array<{ code: RoleCode }>;
    const targetIsOwner = target.role_code === 'owner' || targetRoles.some((r) => r.code === 'owner');

    if (targetIsOwner && !isOwnerActor(actor)) {
      res.status(403).json({ error: 'Hanya Owner yang dapat mengubah izin akun Owner.' });
      return;
    }

    if (!isOwnerActor(actor)) {
      const targetLoaded = loadUserWithEffectivePermissions(db, target.id);
      if (targetLoaded && !actorCoversPermissions(actor, targetLoaded.permissions)) {
        res.status(403).json({
          error: 'Anda tidak dapat mengubah izin akun yang memiliki hak lebih tinggi dari akun Anda.',
        });
        return;
      }
    }

    if (target.id === actor.id) {
      const selfRoleCodes: RoleCode[] =
        targetRoles.length > 0 ? targetRoles.map((r) => r.code) : [target.role_code];
      const nextSelfPerms = resolveEffectivePermissions(
        collectDefaultPermissionsForRoles(selfRoleCodes),
        overrides as Array<{ permissionCode: PermissionCode; granted: boolean }>,
      );
      if (!nextSelfPerms.includes('users.manage')) {
        res.status(400).json({ error: 'Anda tidak dapat mencabut izin users.manage dari diri sendiri.' });
        return;
      }
    }

    const permRows = db.prepare('SELECT id, code FROM permissions').all() as Array<{
      id: number;
      code: PermissionCode;
    }>;
    const permIdByCode = new Map(permRows.map((p) => [p.code, p.id]));

    const previousOverrides = db
      .prepare(
        `SELECT p.code AS permissionCode, up.granted
         FROM user_permissions up
         INNER JOIN permissions p ON p.id = up.permission_id
         WHERE up.user_id = ?`,
      )
      .all(target.id) as Array<{ permissionCode: PermissionCode; granted: number }>;

    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare('DELETE FROM user_permissions WHERE user_id = ?').run(target.id);

      const insertStmt = db.prepare(`
        INSERT INTO user_permissions (user_id, permission_id, granted, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?)
      `);

      for (const item of overrides as Array<{ permissionCode: PermissionCode; granted: boolean }>) {
        const permId = permIdByCode.get(item.permissionCode);
        if (!permId) continue;
        insertStmt.run(target.id, permId, item.granted ? 1 : 0, actor.id, now);
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PERMISSIONS_UPDATED',
        entityType: 'user_permissions',
        entityId: target.id,
        summary: `Memperbarui permission granular untuk @${target.username} (${overrides.length} pengecualian)`,
        before: previousOverrides.map((p) => ({
          permissionCode: p.permissionCode,
          granted: p.granted === 1,
        })),
        after: overrides,
      });
    });

    res.json({ message: 'Izin granular pengguna berhasil diperbarui.' });
  } catch (error) {
    console.error('Update user permissions failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui permission pengguna.' });
  }
});
