import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  closeDb,
  getDb,
  restoreDatabaseFromBuffer,
  verifyDatabaseIntegrity,
  verifyDoubleEntryIntegrity,
} from '../../db/database.ts';
import { LoginRateLimiter } from '../../lib/rateLimit.ts';
import { auditRouter } from './audit.ts';
import { authRouter } from './auth.ts';
import { inventoryOpsRouter } from './inventoryOps.ts';
import { masterInventoryRouter } from './masterInventory.ts';
import { masterProductsRouter } from './masterProducts.ts';
import { masterRecipesRouter } from './masterRecipes.ts';
import { posRouter } from './pos.ts';
import { settingsRouter } from './settings.ts';
import { usersRouter } from './users.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';

async function apiFetch<T = Record<string, unknown>>(
  pathname: string,
  options: {
    method?: string;
    token?: string;
    userAgent?: string;
    body?: unknown;
    rawBody?: string;
    contentType?: string;
  } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'X-Requested-With': 'GaviiApp' };
  if (options.token) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.userAgent) headers['User-Agent'] = options.userAgent;
  if (options.rawBody !== undefined) {
    headers['Content-Type'] = options.contentType ?? 'application/json';
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.rawBody !== undefined ? options.rawBody : options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T };
}

function buildApp() {
  const app = express();
  app.use('/api/settings/backup-restore', (req, res, next) => {
    const hasAuthHeader = typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ');
    const hasSessionCookie = typeof req.headers.cookie === 'string' && req.headers.cookie.includes('gavii_session=');
    if (!hasAuthHeader && !hasSessionCookie) {
      res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk terlebih dahulu.' });
      return;
    }
    express.json({ limit: '20mb' })(req, res, next);
  });
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/users', usersRouter);
  app.use('/api/audit-logs', auditRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/master', masterProductsRouter);
  app.use('/api/master', masterInventoryRouter);
  app.use('/api/master/recipes', masterRecipesRouter);
  app.use('/api/pos', posRouter);
  app.use('/api/inventory', inventoryOpsRouter);
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const errObj = err as { type?: string; status?: number } | null;
    if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
      res.status(413).json({ error: 'Ukuran data yang dikirim melebihi batas maksimal server.' });
      return;
    }
    if (errObj?.type === 'entity.parse.failed' || (err instanceof SyntaxError && errObj?.status === 400)) {
      res.status(400).json({ error: 'Format data JSON tidak valid.' });
      return;
    }
    res.status(500).json({ error: 'Terjadi kesalahan internal pada server.' });
  });
  return app;
}

describe('Deep Database/Backend Audit & Multi-Device Concurrency Suite', () => {
  before(async () => {
    previousDbEnv = process.env['GAVII_DB_PATH'];
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-multidevice-'));
    process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'multidevice.db');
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

  it('handles 1 account across 3 devices, concurrent POS shift/sales/stock races, session revocations, and backend hardening', async () => {
    // --- 0. Bootstrap Owner + Catalog + Recipe + Stock ---
    const ownerSetup = await apiFetch<{ token: string; user: { id: number } }>('/api/auth/setup-owner', {
      method: 'POST',
      body: {
        fullName: 'Owner Audit',
        username: 'owner.audit',
        email: 'owner.audit@gavii.test',
        password: 'OwnerPassword123!',
      },
    });
    assert.equal(ownerSetup.status, 201);
    const ownerToken = ownerSetup.data.token;

    // Create cashier 1 (multi-device subject) and cashier 2 (cross-account collision check)
    const rolesRes = await apiFetch<{ roles: Array<{ id: number; code: string }> }>('/api/users/roles', {
      token: ownerToken,
    });
    const ownerRoleId = rolesRes.data.roles.find((r) => r.code === 'owner')!.id;

    const c1 = await apiFetch<{ id: number }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Kasir Multi',
        username: 'kasir.multi',
        email: 'kasir.multi@gavii.test',
        password: 'KasirPassword123!',
        roleCode: 'kasir',
      },
    });
    assert.equal(c1.status, 201);

    const c2 = await apiFetch<{ id: number }>('/api/users', {
      method: 'POST',
      token: ownerToken,
      body: {
        fullName: 'Kasir Dua',
        username: 'kasir.dua',
        email: 'kasir.dua@gavii.test',
        password: 'KasirPassword456!',
        roleCode: 'kasir',
      },
    });
    assert.equal(c2.status, 201);

    // Seed category, unit, ingredient, product, recipe, initial stock (enough for 3 cups)
    const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Kopi', description: 'Menu kopi', sortOrder: 1 },
    });
    assert.equal(catRes.status, 201);

    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    const gramUnitId = unitsRes.data.units.find((u) => u.code === 'g')!.id;

    const ingRes = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'BEAN-01',
        name: 'Biji Kopi House',
        category: 'Kopi',
        baseUnitId: gramUnitId,
        minimumStock: 20,
        referenceCostIdr: 300,
      },
    });
    assert.equal(ingRes.status, 201);

    const stockRes = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: ownerToken,
      body: {
        ingredientId: ingRes.data.id,
        movementType: 'initial',
        quantity: 60, // 3 cups x 20g = 60g exact
        unitId: gramUnitId,
        unitCostIdr: 300,
        notes: 'Stok awal test multi-device',
      },
    });
    assert.equal(stockRes.status, 201);

    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catRes.data.id,
        sku: 'LATTE-01',
        name: 'Kopi Latte',
        sellingPriceIdr: 25000,
        hasVariants: false,
      },
    });
    assert.equal(prodRes.status, 201);

    const recRes = await apiFetch('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prodRes.data.id,
        items: [{ ingredientId: ingRes.data.id, quantity: 20, unitId: gramUnitId }],
      },
    });
    assert.equal(recRes.status, 201);

    // Ensure allow_negative_stock = false
    const setNeg = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { allow_negative_stock: false } },
    });
    assert.equal(setNeg.status, 200);

    // --- 1. Multi-Device Login (1 account on 3 concurrent devices) ---
    const [devA, devB, devC] = await Promise.all([
      apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        userAgent: 'GaviiDesktop/1.0',
        body: { identifier: 'kasir.multi', password: 'KasirPassword123!' },
      }),
      apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        userAgent: 'GaviiTablet/1.0',
        body: { identifier: 'kasir.multi', password: 'KasirPassword123!' },
      }),
      apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        userAgent: 'GaviiMobile/1.0',
        body: { identifier: 'kasir.multi', password: 'KasirPassword123!' },
      }),
    ]);

    assert.equal(devA.status, 200);
    assert.equal(devB.status, 200);
    assert.equal(devC.status, 200);
    assert.notEqual(devA.data.token, devB.data.token);
    assert.notEqual(devB.data.token, devC.data.token);

    const sessionCount = (
      getDb().prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ?').get(c1.data.id) as { cnt: number }
    ).cnt;
    assert.equal(sessionCount, 3, 'Expected 3 independent active sessions for the same account');

    // --- 2. Logout on Device A keeps Device B & Device C alive ---
    const logoutA = await apiFetch('/api/auth/logout', { method: 'POST', token: devA.data.token });
    assert.equal(logoutA.status, 200);

    const [meA, meB, meC] = await Promise.all([
      apiFetch('/api/auth/me', { token: devA.data.token }),
      apiFetch('/api/auth/me', { token: devB.data.token }),
      apiFetch('/api/auth/me', { token: devC.data.token }),
    ]);
    assert.equal(meA.status, 401);
    assert.equal(meB.status, 200);
    assert.equal(meC.status, 200);

    // --- 3. Concurrent Shift Open from Device B & C (only 1 succeeds!) ---
    const [openB, openC] = await Promise.all([
      apiFetch<{ shift?: { id: number; sessionCode: string } }>('/api/pos/shifts/open', {
        method: 'POST',
        token: devB.data.token,
        body: { openingCashIdr: 200000, notes: 'Buka dari Tablet' },
      }),
      apiFetch<{ shift?: { id: number; sessionCode: string } }>('/api/pos/shifts/open', {
        method: 'POST',
        token: devC.data.token,
        body: { openingCashIdr: 200000, notes: 'Buka dari HP' },
      }),
    ]);
    const openStatuses = [openB.status, openC.status].sort((a, b) => a - b);
    assert.deepEqual(openStatuses, [201, 409]);

    const activeShift = openB.status === 201 ? openB.data.shift! : openC.data.shift!;
    // Partial unique index check: DB itself rejects a second open shift for the same user
    assert.throws(() => {
      getDb()
        .prepare(
          `INSERT INTO cash_sessions (session_code, user_id, user_name, status, opening_cash_idr, notes, opened_at)
           VALUES ('SHF-DUP-CHECK', ?, 'Kasir Multi', 'open', 100000, '', ?)`,
        )
        .run(c1.data.id, new Date().toISOString());
    }, /UNIQUE constraint failed/);

    // Device C sees the exact same active shift opened by Device B
    const currentC = await apiFetch<{ shift: { id: number; sessionCode: string } }>(
      '/api/pos/shifts/current',
      { token: devC.data.token },
    );
    assert.equal(currentC.status, 200);
    assert.equal(currentC.data.shift.id, activeShift.id);

    // --- 4. Concurrent Duplicate Idempotency (same clientRequestId from Device B & C) ---
    const sharedReqId = 'req-idem-shared-001';
    const [idemB, idemC] = await Promise.all([
      apiFetch<{ sale: { id: number; receiptNumber: string }; duplicatePrevented?: boolean }>('/api/pos/sales', {
        method: 'POST',
        token: devB.data.token,
        body: {
          clientRequestId: sharedReqId,
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
      apiFetch<{ sale: { id: number; receiptNumber: string }; duplicatePrevented?: boolean }>('/api/pos/sales', {
        method: 'POST',
        token: devC.data.token,
        body: {
          clientRequestId: sharedReqId,
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
    ]);
    assert.ok([200, 201].includes(idemB.status));
    assert.ok([200, 201].includes(idemC.status));
    assert.equal(idemB.data.sale.id, idemC.data.sale.id, 'Duplicate request must resolve to the same sale');
    assert.equal(
      (getDb().prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(ingRes.data.id) as { current_stock: number }).current_stock,
      40, // 60 - 20 = 40g (deducted ONCE!)
    );

    // Cross-account clientRequestId collision must return 409 (no receipt leak)
    const c2Login = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.dua', password: 'KasirPassword456!' },
    });
    assert.equal(c2Login.status, 200);
    const crossCol = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: c2Login.data.token,
      body: {
        clientRequestId: sharedReqId,
        paymentMethod: 'cash',
        amountTenderedIdr: 30000,
        items: [{ productId: prodRes.data.id, quantity: 1 }],
      },
    });
    assert.equal(crossCol.status, 409);

    // --- 5. Concurrent Valid Sales from Device B & C (distinct clientRequestIds, exact stock remaining 40g = 2 cups) ---
    const [saleB, saleC] = await Promise.all([
      apiFetch<{ sale: { receiptNumber: string } }>('/api/pos/sales', {
        method: 'POST',
        token: devB.data.token,
        body: {
          clientRequestId: 'req-concurrent-B',
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
      apiFetch<{ sale: { receiptNumber: string } }>('/api/pos/sales', {
        method: 'POST',
        token: devC.data.token,
        body: {
          clientRequestId: 'req-concurrent-C',
          cashSessionId: activeShift.id,
          paymentMethod: 'qris',
          amountTenderedIdr: 25000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
    ]);
    assert.equal(saleB.status, 201);
    assert.equal(saleC.status, 201);
    assert.notEqual(saleB.data.sale.receiptNumber, saleC.data.sale.receiptNumber);
    assert.equal(
      (getDb().prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(ingRes.data.id) as { current_stock: number }).current_stock,
      0, // 40 - 20 - 20 = 0g exact
    );

    // --- 6. Concurrent Stock Exhaustion Race (0g left, both try to buy 1 cup) ---
    const [raceB, raceC] = await Promise.all([
      apiFetch('/api/pos/sales', {
        method: 'POST',
        token: devB.data.token,
        body: {
          clientRequestId: 'req-race-B',
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
      apiFetch('/api/pos/sales', {
        method: 'POST',
        token: devC.data.token,
        body: {
          clientRequestId: 'req-race-C',
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
    ]);
    assert.equal(raceB.status, 409);
    assert.equal(raceC.status, 409);

    // Top up 20g (1 cup only) and race Device B vs Device C -> exactly 1 wins (201), 1 gets 409!
    const topup = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: ownerToken,
      body: {
        ingredientId: ingRes.data.id,
        movementType: 'adjustment_in',
        quantity: 20,
        unitId: gramUnitId,
        notes: 'Tambah 1 porsi untuk uji race',
      },
    });
    assert.equal(topup.status, 201);

    const [lastCupB, lastCupC] = await Promise.all([
      apiFetch('/api/pos/sales', {
        method: 'POST',
        token: devB.data.token,
        body: {
          clientRequestId: 'req-lastcup-B',
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
      apiFetch('/api/pos/sales', {
        method: 'POST',
        token: devC.data.token,
        body: {
          clientRequestId: 'req-lastcup-C',
          cashSessionId: activeShift.id,
          paymentMethod: 'cash',
          amountTenderedIdr: 30000,
          items: [{ productId: prodRes.data.id, quantity: 1 }],
        },
      }),
    ]);
    assert.deepEqual([lastCupB.status, lastCupC.status].sort((a, b) => a - b), [201, 409]);
    assert.equal(
      (getDb().prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(ingRes.data.id) as { current_stock: number }).current_stock,
      0,
    );

    // --- 7. Concurrent Double-Close Shift & Post-Close Sale Rejection ---
    // Total cash sales in shift: 3 * 25000 = 75000; opening 200000 => expected 275000
    const [closeB, closeC] = await Promise.all([
      apiFetch(`/api/pos/shifts/${activeShift.id}/close`, {
        method: 'POST',
        token: devB.data.token,
        body: { actualCashIdr: 275000, notes: 'Tutup dari Tablet' },
      }),
      apiFetch(`/api/pos/shifts/${activeShift.id}/close`, {
        method: 'POST',
        token: devC.data.token,
        body: { actualCashIdr: 275000, notes: 'Tutup dari HP' },
      }),
    ]);
    assert.deepEqual([closeB.status, closeC.status].sort((a, b) => a - b), [200, 409]);

    const afterCloseSale = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: devC.data.token,
      body: {
        clientRequestId: 'req-after-close',
        cashSessionId: activeShift.id,
        paymentMethod: 'cash',
        amountTenderedIdr: 30000,
        items: [{ productId: prodRes.data.id, quantity: 1 }],
      },
    });
    assert.equal(afterCloseSale.status, 400);

    // --- 8. Self Password Change on Device B revokes Device C ONLY ---
    const changePwB = await apiFetch('/api/auth/change-password', {
      method: 'POST',
      token: devB.data.token,
      body: { currentPassword: 'KasirPassword123!', newPassword: 'KasirPasswordNew99!' },
    });
    assert.equal(changePwB.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: devB.data.token })).status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: devC.data.token })).status, 401);

    // Re-login Device C with new password, then Owner deactivates -> ALL devices revoked
    const reLoginC = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.multi', password: 'KasirPasswordNew99!' },
    });
    assert.equal(reLoginC.status, 200);

    const deactivate = await apiFetch(`/api/users/${c1.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });
    assert.equal(deactivate.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: devB.data.token })).status, 401);
    assert.equal((await apiFetch('/api/auth/me', { token: reLoginC.data.token })).status, 401);

    // --- 9. Settings, Audit, Error Handler, Limit & Backup Hardening ---
    const nullSetting = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { receipt_address: null } },
    });
    assert.equal(nullSetting.status, 400);

    const objSetting = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { receipt_tagline: { nested: true } } },
    });
    assert.equal(objSetting.status, 400);

    const emptyTax = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { tax_rate_percent: '' } },
    });
    assert.equal(emptyTax.status, 400);

    // Logo redaction in audit_logs (tiny valid PNG data URL)
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const saveLogo = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { receipt_logo_data_url: tinyPng } },
    });
    assert.equal(saveLogo.status, 200);
    const logoAuditRow = getDb()
      .prepare(`SELECT after_json FROM audit_logs WHERE action = 'SETTINGS_UPDATED' ORDER BY id DESC LIMIT 1`)
      .get() as { after_json: string };
    assert.equal(logoAuditRow.after_json.includes('data:image/png;base64'), false, 'Logo base64 must be redacted in audit_logs');
    assert.equal(logoAuditRow.after_json.includes('[Logo tersimpan:'), true);

    // Corrupted JSON in audit_logs must NOT crash GET /api/audit-logs
    getDb()
      .prepare(
        `INSERT INTO audit_logs (actor_id, actor_name, actor_role, action, entity_type, summary, before_json, after_json, created_at)
         VALUES (NULL, 'Corrupt Test', 'system', 'TEST_CORRUPT', 'system', 'Test malformed json', '{bad-json', NULL, ?)`,
      )
      .run(new Date().toISOString());
    const auditList = await apiFetch('/api/audit-logs?pageSize=20', { token: ownerToken });
    assert.equal(auditList.status, 200);

    // Non-numeric limit on price history must NOT return 500
    const priceHist = await apiFetch('/api/master/products/price-history?limit=abc', { token: ownerToken });
    assert.equal(priceHist.status, 200);

    // Malformed JSON body returns 400 instead of 500
    const badJson = await apiFetch('/api/auth/login', {
      method: 'POST',
      rawBody: '{"identifier": bad}',
    });
    assert.equal(badJson.status, 400);

    // Oversized body on regular endpoint returns 413 instead of 500
    const hugeBody = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      rawBody: JSON.stringify({ settings: { outlet_name: 'x'.repeat(1_200_000) } }),
    });
    assert.equal(hugeBody.status, 413);

    // Unauthenticated backup-restore rejected immediately with 401
    const unauthRestore = await apiFetch('/api/settings/backup-restore', {
      method: 'POST',
      body: { fileBase64: 'invalid' },
    });
    assert.equal(unauthRestore.status, 401);

    // Corrupt backup payload rejected cleanly with 400
    const badRestore = await apiFetch('/api/settings/backup-restore', {
      method: 'POST',
      token: ownerToken,
      body: { fileBase64: Buffer.from('not a sqlite db').toString('base64'), fileName: 'bad.db' },
    });
    assert.equal(badRestore.status, 400);

    // Secondary owner role recognized during restore validation
    const backupTmp = path.join(tmpDir, 'secondary-owner-backup.db');
    getDb()
      .prepare(`INSERT INTO user_roles (user_id, role_id, assigned_at) VALUES (?, ?, ?)`)
      .run(c2.data.id, ownerRoleId, new Date().toISOString());
    // Temporarily verify backup containing only secondary owner passes restore validation
    getDb().prepare(`UPDATE users SET is_active = 0 WHERE id = ?`).run(ownerSetup.data.user.id);
    getDb().prepare('VACUUM INTO ?').run(backupTmp);
    const secondaryOwnerBuf = fs.readFileSync(backupTmp);
    // Restore original active owner DB state via restoreDatabaseFromBuffer
    const restoredSec = restoreDatabaseFromBuffer(secondaryOwnerBuf);
    assert.equal(restoredSec.doubleEntryOk, true);

    // Restore original active owner status after check
    getDb().prepare(`UPDATE users SET is_active = 1 WHERE id = ?`).run(ownerSetup.data.user.id);

    // Rate limiter memory bound check
    const limiter = new LoginRateLimiter(5, 1000, 10);
    for (let i = 0; i < 25; i++) {
      limiter.recordFailure(`ip:${i}`, 1000);
    }
    limiter.recordFailure('ip:fresh', 5000);
    assert.equal(limiter.check('ip:0', 5000).allowed, true);

    // --- 10. Final Database & Double-Entry Integrity Verification ---
    const db = getDb();
    assert.equal(verifyDatabaseIntegrity(db).ok, true);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(verifyDoubleEntryIntegrity(db).ok, true);
  });
});
