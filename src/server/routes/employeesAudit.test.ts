import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb, getDb } from '../../db/database.ts';
import { auditRouter } from './audit.ts';
import { authRouter } from './auth.ts';
import { usersRouter } from './users.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';

async function apiFetch<T = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'GaviiApp' };
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

function buildApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/audit-logs', auditRouter);
  return app;
}

describe('Karyawan & Akses Comprehensive Audit Integration Tests', () => {
  before(async () => {
    previousDbEnv = process.env['GAVII_DB_PATH'];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-emp-audit-'));
    process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'audit.db');
    closeDb();

    server = http.createServer(buildApp());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    closeDb();
    if (previousDbEnv === undefined) {
      delete process.env['GAVII_DB_PATH'];
    } else {
      process.env['GAVII_DB_PATH'] = previousDbEnv;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('covers full lifecycle: RBAC, validations, specific 409s, multi-role, session revocation, self-lockout & secondary-owner protections, permission override guards, and audit logs', async () => {
    // 1. Setup primary Owner
    const ownerSetup = await apiFetch<{ token: string; user: { id: number; roleCode: string } }>(
      '/api/auth/setup-owner',
      {
        method: 'POST',
        body: {
          fullName: 'Owner Utama',
          username: 'owner.utama',
          email: 'owner@gavii.test',
          password: 'OwnerPassword123!',
        },
      },
    );
    assert.equal(ownerSetup.status, 201);
    const ownerToken = ownerSetup.data.token;
    const ownerId = ownerSetup.data.user.id;

    // 2. Unauthenticated blocked
    assert.equal((await apiFetch('/api/users')).status, 401);
    assert.equal((await apiFetch('/api/users/roles')).status, 401);

    // 3. Input validation rules return clear 400 errors
    const shortName = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'A',
        username: 'valid.user',
        email: 'a@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(shortName.status, 400);

    const spaceUsername = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Santoso',
        username: 'budi santoso',
        email: 'budi@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(spaceUsername.status, 400);
    assert.match(spaceUsername.data.error, /spasi|huruf/i);

    const badEmail = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Santoso',
        username: 'budi.kasir',
        email: 'budi-not-email',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(badEmail.status, 400);

    const shortPass = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Santoso',
        username: 'budi.kasir',
        email: 'budi@gavii.test',
        password: '123',
        roleCode: 'kasir',
      },
    });
    assert.equal(shortPass.status, 400);

    const badRole = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Santoso',
        username: 'budi.kasir',
        email: 'budi@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'super_admin_invalid',
      },
    });
    assert.equal(badRole.status, 400);

    // 4. Create multi-role user (Kasir + Inventory Staff)
    const createBudi = await apiFetch<{ id: number; message: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Santoso',
        username: 'Budi.Kasir',
        email: 'BUDI@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
        roleCodes: ['kasir', 'inventory_staff'],
      },
    });
    assert.equal(createBudi.status, 201);
    const budiId = createBudi.data.id;

    // 5. Duplicate errors are specific (username vs email vs both)
    const dupUserOnly = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Kedua',
        username: 'budi.kasir',
        email: 'budi2@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(dupUserOnly.status, 409);
    assert.match(dupUserOnly.data.error, /Username "@budi\.kasir"/);
    assert.doesNotMatch(dupUserOnly.data.error, /email/i);

    const dupEmailOnly = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Email',
        username: 'budi.email',
        email: 'budi@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(dupEmailOnly.status, 409);
    assert.match(dupEmailOnly.data.error, /Email "budi@gavii\.test"/);
    assert.doesNotMatch(dupEmailOnly.data.error, /username/i);

    const dupBoth = await apiFetch<{ error: string }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Budi Duplikat',
        username: 'budi.kasir',
        email: 'budi@gavii.test',
        password: 'ValidPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(dupBoth.status, 409);
    assert.match(dupBoth.data.error, /Username .* dan email/i);

    // 6. Budi can log in and gets UNION of kasir + inventory_staff permissions, blocked from /api/users
    const budiLogin = await apiFetch<{
      token: string;
      user: { username: string; permissions: string[]; roles: Array<{ code: string }> };
    }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'budi.kasir', password: 'ValidPassword123!' },
    });
    assert.equal(budiLogin.status, 200);
    assert.equal(budiLogin.data.user.username, 'budi.kasir');
    assert.equal(budiLogin.data.user.roles.length, 2);
    assert.ok(budiLogin.data.user.permissions.includes('pos.access'));
    assert.ok(budiLogin.data.user.permissions.includes('inventory.opname'));
    assert.equal(budiLogin.data.user.permissions.includes('users.view'), false);
    assert.equal((await apiFetch('/api/users', { token: budiLogin.data.token })).status, 403);
    assert.equal((await apiFetch('/api/users/roles', { token: budiLogin.data.token })).status, 403);

    // 7. PATCH validation: explicitly invalid fullName returns 400 (not silently ignored!)
    const badPatchName = await apiFetch<{ error: string }>(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { fullName: 'X' },
    });
    assert.equal(badPatchName.status, 400);

    const badPatchActive = await apiFetch<{ error: string }>(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: 'false' },
    });
    assert.equal(badPatchActive.status, 400);

    // 8. Role change revokes active session
    const roleChange = await apiFetch(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { fullName: 'Budi Manager', roleCode: 'manager', roleCodes: ['manager'] },
    });
    assert.equal(roleChange.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: budiLogin.data.token })).status, 401);

    // 9. Password reset revokes session and new password works
    const budiRelogin = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'budi@gavii.test', password: 'ValidPassword123!' },
    });
    assert.equal(budiRelogin.status, 200);

    const resetPw = await apiFetch(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { newPassword: 'NewStrongPassword99!' },
    });
    assert.equal(resetPw.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: budiRelogin.data.token })).status, 401);
    assert.equal(
      (
        await apiFetch('/api/auth/login', {
          method: 'POST',
          body: { identifier: 'budi.kasir', password: 'ValidPassword123!' },
        })
      ).status,
      401,
    );
    const budiNewLogin = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'budi.kasir', password: 'NewStrongPassword99!' },
    });
    assert.equal(budiNewLogin.status, 200);

    // 10. Granular permission duplicate entries rejected with 400 (instead of 500 PK violation!)
    const dupOverride = await apiFetch<{ error: string }>(`/api/users/${budiId}/permissions`, {
      method: 'PUT',
      token: ownerToken,
      body: {
        overrides: [
          { permissionCode: 'audit.view', granted: true },
          { permissionCode: 'audit.view', granted: false },
        ],
      },
    });
    assert.equal(dupOverride.status, 400);
    assert.match(dupOverride.data.error, /duplikasi/i);

    // 11. Delegated Admin with users.manage override CANNOT escalate privileges, create/edit Owner, or drop own users.manage
    const createAdmin = await apiFetch<{ id: number }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Admin Delegasi',
        username: 'admin.del',
        email: 'admin.del@gavii.test',
        password: 'AdminPassword123!',
        roleCode: 'admin',
      },
    });
    assert.equal(createAdmin.status, 201);
    const adminId = createAdmin.data.id;

    const grantManage = await apiFetch(`/api/users/${adminId}/permissions`, {
      method: 'PUT',
      token: ownerToken,
      body: { overrides: [{ permissionCode: 'users.manage', granted: true }] },
    });
    assert.equal(grantManage.status, 200);

    const adminLogin = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'admin.del', password: 'AdminPassword123!' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken = adminLogin.data.token;

    // Cannot create owner
    assert.equal(
      (
        await apiFetch('/api/users', {
          method: 'POST',
          token: adminToken,
          body: {
            fullName: 'Fake Owner',
            username: 'fake.owner',
            email: 'fake@gavii.test',
            password: 'ValidPassword123!',
            roleCode: 'owner',
          },
        })
      ).status,
      403,
    );
    // Cannot modify owner
    assert.equal(
      (
        await apiFetch(`/api/users/${ownerId}`, {
          method: 'PATCH',
          token: adminToken,
          body: { fullName: 'Hacked Owner' },
        })
      ).status,
      403,
    );
    // Cannot grant permission admin doesn't own (settings.manage)
    assert.equal(
      (
        await apiFetch(`/api/users/${budiId}/permissions`, {
          method: 'PUT',
          token: adminToken,
          body: { overrides: [{ permissionCode: 'settings.manage', granted: true }] },
        })
      ).status,
      403,
    );
    // Cannot drop own users.manage by clearing override back to inherit
    const selfDrop = await apiFetch<{ error: string }>(`/api/users/${adminId}/permissions`, {
      method: 'PUT',
      token: adminToken,
      body: { overrides: [] },
    });
    assert.equal(selfDrop.status, 400);
    assert.match(selfDrop.data.error, /users\.manage/);

    // Cannot self-deactivate
    assert.equal(
      (
        await apiFetch(`/api/users/${ownerId}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { isActive: false },
        })
      ).status,
      400,
    );
    // Cannot remove last active owner role
    assert.equal(
      (
        await apiFetch(`/api/users/${ownerId}`, {
          method: 'PATCH',
          token: ownerToken,
          body: { roleCode: 'admin', roleCodes: ['admin'] },
        })
      ).status,
      400,
    );

    // 12. Secondary Owner role IS recognized as owner actor
    const secOwnerCreate = await apiFetch<{ id: number }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Partner Owner',
        username: 'partner.owner',
        email: 'partner@gavii.test',
        password: 'PartnerPassword123!',
        roleCode: 'manager',
        roleCodes: ['manager', 'owner'],
      },
    });
    assert.equal(secOwnerCreate.status, 201);
    const partnerLogin = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'partner.owner', password: 'PartnerPassword123!' },
    });
    assert.equal(partnerLogin.status, 200);
    // Secondary owner CAN grant settings.manage
    const partnerGrant = await apiFetch(`/api/users/${budiId}/permissions`, {
      method: 'PUT',
      token: partnerLogin.data.token,
      body: { overrides: [{ permissionCode: 'settings.manage', granted: true }] },
    });
    assert.equal(partnerGrant.status, 200);

    // 13. Deactivate & Reactivate Budi
    const deactivate = await apiFetch(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });
    assert.equal(deactivate.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: budiNewLogin.data.token })).status, 401);
    assert.equal(
      (
        await apiFetch('/api/auth/login', {
          method: 'POST',
          body: { identifier: 'budi.kasir', password: 'NewStrongPassword99!' },
        })
      ).status,
      403,
    );
    const reactivate = await apiFetch(`/api/users/${budiId}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: true },
    });
    assert.equal(reactivate.status, 200);
    assert.equal(
      (
        await apiFetch('/api/auth/login', {
          method: 'POST',
          body: { identifier: 'budi.kasir', password: 'NewStrongPassword99!' },
        })
      ).status,
      200,
    );

    // 14. Verify audit logs recorded all actions
    const auditRes = await apiFetch<{ logs: Array<{ action: string }> }>(
      '/api/audit-logs?page=1&pageSize=50',
      { token: ownerToken },
    );
    assert.equal(auditRes.status, 200);
    const actions = new Set(auditRes.data.logs.map((l) => l.action));
    assert.ok(actions.has('USER_CREATED'));
    assert.ok(actions.has('USER_UPDATED'));
    assert.ok(actions.has('PERMISSIONS_UPDATED'));
  });

  it('works cleanly on an isolated copy of the live data/gavii.db schema (live DB remains untouched)', async () => {
    const liveDbPath = path.resolve(process.cwd(), 'data', 'gavii.db');
    if (!fs.existsSync(liveDbPath)) return;

    const copyPath = path.join(tmpDir, 'live-copy.db');
    fs.copyFileSync(liveDbPath, copyPath);
    for (const suffix of ['-wal', '-shm']) {
      if (fs.existsSync(liveDbPath + suffix)) {
        fs.copyFileSync(liveDbPath + suffix, copyPath + suffix);
      }
    }
    const prevPath = process.env['GAVII_DB_PATH'];
    process.env['GAVII_DB_PATH'] = copyPath;
    closeDb();

    try {
      const db = getDb();
      const ownerRow = db
        .prepare(
          `SELECT u.id, u.username, r.code
           FROM users u INNER JOIN roles r ON r.id = u.role_id
           WHERE r.code = 'owner' AND u.is_active = 1 LIMIT 1`,
        )
        .get() as { id: number; username: string; code: string } | undefined;
      if (!ownerRow) {
        return;
      }

      // Mint temporary session strictly inside the /tmp copy
      const { generateSessionToken, hashSessionToken } = await import('../../lib/security.ts');
      const token = generateSessionToken();
      const tokenHash = hashSessionToken(token);
      const now = new Date().toISOString();
      const exp = new Date(Date.now() + 3600_000).toISOString();
      db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').run(
        tokenHash,
        ownerRow.id,
        exp,
        now,
      );

      const listBefore = await apiFetch<{ users: Array<{ username: string }> }>('/api/users', { token });
      assert.equal(listBefore.status, 200);
      assert.ok(listBefore.data.users.length >= 1);

      const createRes = await apiFetch<{ id: number }>('/api/users', {
        method: 'POST',
        token,
        body: {
          fullName: 'Tes Karyawan Audit',
          username: 'tes.audit.tmp',
          email: 'tes.audit.tmp@gavii.test',
          password: 'AuditTempPassword123!',
          roleCode: 'kasir',
        },
      });
      assert.equal(createRes.status, 201);

      const listAfter = await apiFetch<{ users: Array<{ id: number; username: string }> }>('/api/users', {
        token,
      });
      assert.equal(listAfter.status, 200);
      assert.ok(listAfter.data.users.some((u) => u.username === 'tes.audit.tmp'));

      const patchRes = await apiFetch(`/api/users/${createRes.data.id}`, {
        method: 'PATCH',
        token,
        body: { fullName: 'Tes Karyawan Diedit', isActive: false },
      });
      assert.equal(patchRes.status, 200);
    } finally {
      closeDb();
      process.env['GAVII_DB_PATH'] = prevPath;
    }
  });
});
