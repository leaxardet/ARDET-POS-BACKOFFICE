import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb } from '../../db/database.ts';
import { auditRouter } from './audit.ts';
import { authRouter } from './auth.ts';
import { dashboardRouter } from './dashboard.ts';
import { settingsRouter } from './settings.ts';
import { usersRouter } from './users.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';
let ownerToken = '';
let kasirToken = '';

async function apiFetch<T = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T; raw?: Buffer }> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['Authorization'] = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/octet-stream')) {
    const ab = await res.arrayBuffer();
    return { status: res.status, data: {} as T, raw: Buffer.from(ab) };
  }
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

before(async () => {
  previousDbEnv = process.env['GAVII_DB_PATH'];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase1-int-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
  closeDb();

  const app = express();
  app.use(express.json({ limit: '20mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/audit-logs', auditRouter);
  app.use('/api/settings', settingsRouter);

  server = http.createServer(app);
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

describe('Phase 1 Foundation HTTP Integration Tests', () => {
  it('handles bootstrap status, one-time Owner setup lock, login, RBAC, permission overrides, audit pagination, settings, and backup/restore APIs', async () => {
    // 1. Fresh DB requires owner setup
    const bootBefore = await apiFetch<{ needsOwnerSetup: boolean }>('/api/auth/bootstrap-status');
    assert.equal(bootBefore.status, 200);
    assert.equal(bootBefore.data.needsOwnerSetup, true);

    // 2. Unauthenticated access rejected
    assert.equal((await apiFetch('/api/auth/me')).status, 401);
    assert.equal((await apiFetch('/api/users')).status, 401);

    // 3. Setup Owner succeeds once and locks afterwards
    const setupRes = await apiFetch<{ token: string; user: { roleCode: string } }>('/api/auth/setup-owner', {
      method: 'POST',
      body: {
        fullName: 'Owner Fase 1',
        username: 'owner.p1',
        email: 'owner.p1@gavii.id',
        password: 'Password123!',
      },
    });
    assert.equal(setupRes.status, 201);
    assert.equal(setupRes.data.user.roleCode, 'owner');
    ownerToken = setupRes.data.token;

    const bootAfter = await apiFetch<{ needsOwnerSetup: boolean }>('/api/auth/bootstrap-status');
    assert.equal(bootAfter.data.needsOwnerSetup, false);

    const dupSetup = await apiFetch('/api/auth/setup-owner', {
      method: 'POST',
      body: {
        fullName: 'Rogue Owner',
        username: 'rogue',
        email: 'rogue@gavii.id',
        password: 'Password123!',
      },
    });
    assert.equal(dupSetup.status, 409);

    // 4. Create Kasir user via /api/users & verify RBAC + granular permission override
    const createKasir = await apiFetch<{ id: number }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Kasir Fase 1',
        username: 'kasir.p1',
        email: 'kasir.p1@gavii.id',
        password: 'KasirPass123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(createKasir.status, 201);

    const kasirLogin = await apiFetch<{ token: string; user: { permissions: string[] } }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.p1', password: 'KasirPass123!' },
    });
    assert.equal(kasirLogin.status, 200);
    kasirToken = kasirLogin.data.token;
    assert.equal(kasirLogin.data.user.permissions.includes('pos.access'), true);
    assert.equal(kasirLogin.data.user.permissions.includes('users.view'), false);

    // Kasir blocked from admin endpoints (GET /api/settings is readable with dashboard.view, mutations require settings.manage)
    assert.equal((await apiFetch('/api/users', { token: kasirToken })).status, 403);
    assert.equal(
      (
        await apiFetch('/api/settings', {
          method: 'PATCH',
          token: kasirToken,
          body: { settings: { outlet_name: 'Hijack' } },
        })
      ).status,
      403,
    );
    assert.equal((await apiFetch('/api/settings/backup-verify', { method: 'POST', token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/audit-logs', { token: kasirToken })).status, 403);

    // Owner grants audit.view override to kasir -> immediately effective on /api/auth/me and /api/audit-logs
    const ovRes = await apiFetch(`/api/users/${createKasir.data.id}/permissions`, {
      method: 'PUT',
      token: ownerToken,
      body: { overrides: [{ permissionCode: 'audit.view', granted: true }] },
    });
    assert.equal(ovRes.status, 200);

    const kasirMe = await apiFetch<{ user: { permissions: string[] } }>('/api/auth/me', { token: kasirToken });
    assert.equal(kasirMe.data.user.permissions.includes('audit.view'), true);
    const kasirAudit = await apiFetch<{ logs: unknown[]; totalCount: number }>('/api/audit-logs?page=1&pageSize=5', {
      token: kasirToken,
    });
    assert.equal(kasirAudit.status, 200);
    assert.ok(kasirAudit.data.totalCount >= 2);

    // 5. Settings update + Backup Verify + Download + Restore roundtrip
    const setRes = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { outlet_name: 'Gavii Uji Fase 1' } },
    });
    assert.equal(setRes.status, 200);

    const verifyRes = await apiFetch<{
      ok: boolean;
      stats: { users: number; accounts: number; cashAccounts: number; journalEntries: number; doubleEntryOk: boolean };
    }>('/api/settings/backup-verify', { method: 'POST', token: ownerToken });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.ok, true);
    assert.equal(verifyRes.data.stats.users, 2);
    assert.equal(verifyRes.data.stats.accounts, 21);
    assert.equal(verifyRes.data.stats.cashAccounts, 3);
    assert.equal(verifyRes.data.stats.doubleEntryOk, true);

    const dlRes = await apiFetch('/api/settings/backup-download', { token: ownerToken });
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.raw && dlRes.raw.byteLength > 4096);

    const restoreRes = await apiFetch<{
      restoredUsers: number;
      restoredAccounts: number;
      doubleEntryOk: boolean;
      sessionStillValid: boolean;
    }>('/api/settings/backup-restore', {
      method: 'POST',
      token: ownerToken,
      body: { fileName: 'roundtrip.db', fileBase64: dlRes.raw.toString('base64') },
    });
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.restoredUsers, 2);
    assert.equal(restoreRes.data.restoredAccounts, 21);
    assert.equal(restoreRes.data.doubleEntryOk, true);
    assert.equal(restoreRes.data.sessionStillValid, true);
  });

  it('enforces login failure lockout (429) on repeated invalid passwords', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 6; i += 1) {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { identifier: 'nonexistent.user', password: 'WrongPassword!' },
      });
      lastStatus = res.status;
    }
    assert.equal(lastStatus, 429);
  });
});
