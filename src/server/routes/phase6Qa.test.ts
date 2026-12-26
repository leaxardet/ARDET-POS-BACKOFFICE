import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb, getDb, withTransaction } from '../../db/database.ts';
import { getJakartaDateIso } from '../../lib/masterData.ts';
import { hashPassword } from '../../lib/security.ts';
import type { AnalyticsResponse } from '../../types/analytics.ts';
import { auditRouter } from './audit.ts';
import { authRouter } from './auth.ts';
import { dashboardRouter } from './dashboard.ts';
import { financeRouter } from './finance.ts';
import { hppRouter } from './hpp.ts';
import { inventoryOpsRouter } from './inventoryOps.ts';
import { masterInventoryRouter } from './masterInventory.ts';
import { masterProductsRouter } from './masterProducts.ts';
import { masterRecipesRouter } from './masterRecipes.ts';
import { masterSuppliersRouter } from './masterSuppliers.ts';
import { posRouter } from './pos.ts';
import { purchasingOpsRouter } from './purchasingOps.ts';
import { reportsRouter } from './reports.ts';
import { settingsRouter } from './settings.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';
let ownerToken = '';
let managerToken = '';
let kasirToken = '';
let inventoryToken = '';
let todayYmd = '';

async function apiFetch<T = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; data: T }> {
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
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

before(async () => {
  previousDbEnv = process.env['GAVII_DB_PATH'];
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase6-qa-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'qa.db');
  closeDb();

  todayYmd = getJakartaDateIso();
  const db = getDb();

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/audit', auditRouter);
  app.use('/api/master', masterProductsRouter);
  app.use('/api/master', masterInventoryRouter);
  app.use('/api/master/suppliers', masterSuppliersRouter);
  app.use('/api/master/recipes', masterRecipesRouter);
  app.use('/api/pos', posRouter);
  app.use('/api/inventory', inventoryOpsRouter);
  app.use('/api/purchasing', purchasingOpsRouter);
  app.use('/api/hpp', hppRouter);
  app.use('/api/finance', financeRouter);
  app.use('/api/reports', reportsRouter);

  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setupRes = await apiFetch<{ token: string }>('/api/auth/setup-owner', {
    method: 'POST',
    body: {
      fullName: 'Owner QA',
      username: 'owner.qa6',
      email: 'owner.qa6@gavii.id',
      password: 'Password123!',
    },
  });
  assert.equal(setupRes.status, 201);
  ownerToken = setupRes.data.token;

  const managerRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('manager') as { id: number };
  const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
  const invRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('inventory_staff') as { id: number };
  const now = new Date().toISOString();

  withTransaction(db, () => {
    const createUser = (username: string, email: string, fullName: string, roleId: number) => {
      const info = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(username, email, fullName, hashPassword('QaPass123!'), roleId, now, now);
      db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
      ).run(Number(info.lastInsertRowid), roleId, now);
    };
    createUser('mgr.qa6', 'mgr.qa6@gavii.id', 'Manager QA', managerRole.id);
    createUser('kasir.qa6', 'kasir.qa6@gavii.id', 'Kasir QA', kasirRole.id);
    createUser('inv.qa6', 'inv.qa6@gavii.id', 'Gudang QA', invRole.id);
  });

  managerToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'mgr.qa6', password: 'QaPass123!' },
    })
  ).data.token;
  kasirToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.qa6', password: 'QaPass123!' },
    })
  ).data.token;
  inventoryToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'inv.qa6', password: 'QaPass123!' },
    })
  ).data.token;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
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

describe('Fase 6 · Quality Assurance (Black-Box, Akurasi HPP/Stok/Jurnal & UAT)', () => {
  it('validates Weighted Average HPP, Stok Awal (3101) vs Opname (5201) reclassification, idempotency, negative-stock rollback, and full GL-to-Analytics reconciliation', async () => {
    const db = getDb();

    // Disable tax for exact integer tracing
    const settingsRes = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { tax_enabled: 'false', tax_rate_percent: '0' } },
    });
    assert.equal(settingsRes.status, 200);

    const accountsRes = await apiFetch<{ accounts: Array<{ id: number; code: string }> }>('/api/finance/accounts', {
      token: ownerToken,
    });
    assert.equal(accountsRes.status, 200);
    const accByCode = new Map(accountsRes.data.accounts.map((a) => [a.code, a.id]));

    const cashRes = await apiFetch<{ cashAccounts: Array<{ id: number; code: string }> }>(
      '/api/finance/cash-accounts',
      { token: ownerToken },
    );
    const bankAccId = cashRes.data.cashAccounts.find((c) => c.code === 'BANK-UTAMA')!.id;

    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    const gramId = unitsRes.data.units.find((u) => u.code === 'g')!.id;
    const kgId = unitsRes.data.units.find((u) => u.code === 'kg')!.id;
    const pcsId = unitsRes.data.units.find((u) => u.code === 'pcs')!.id;

    // Create supplier, ingredients, category, product, and active recipe
    const supRes = await apiFetch<{ id: number }>('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'SUP-QA', name: 'Roastery QA', phone: '08120000111' },
    });
    assert.equal(supRes.status, 201);

    const beanRes = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'QA-BEAN', name: 'Beans QA', category: 'Biji Kopi', baseUnitId: gramId, minimumStock: 200 },
    });
    assert.equal(beanRes.status, 201);

    const cupRes = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'QA-CUP', name: 'Cup QA', category: 'Kemasan', baseUnitId: pcsId, minimumStock: 50 },
    });
    assert.equal(cupRes.status, 201);

    const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Signature QA' },
    });
    assert.equal(catRes.status, 201);

    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catRes.data.id,
        sku: 'QA-ESPRESSO',
        name: 'Espresso QA',
        sellingPriceIdr: 25000,
        hasVariants: false,
      },
    });
    assert.equal(prodRes.status, 201);

    const recipeRes = await apiFetch('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prodRes.data.id,
        items: [
          { ingredientId: beanRes.data.id, quantity: 20, unitId: gramId },
          { ingredientId: cupRes.data.id, quantity: 1, unitId: pcsId },
        ],
      },
    });
    assert.equal(recipeRes.status, 201);

    // 1. Stok Awal (+) for Beans: 1000g @ Rp 200 = Rp 200.000 (posts Dr 1201 / Cr 3101 -> ZERO impact on P&L!)
    const initBean = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: beanRes.data.id,
        movementType: 'initial',
        quantity: 1000,
        unitId: gramId,
        unitCostIdr: 200,
        notes: 'Stok awal biji kopi QA',
      },
    });
    assert.equal(initBean.status, 201);

    const pnlAfterInit = await apiFetch<{ totalCogsIdr: number; netProfitIdr: number }>(
      `/api/reports/profit-loss?startDate=${todayYmd}&endDate=${todayYmd}`,
      { token: ownerToken },
    );
    assert.equal(pnlAfterInit.data.totalCogsIdr, 0);
    assert.equal(pnlAfterInit.data.netProfitIdr, 0);

    // 2. PO Purchase batch #2 with unit conversion (2 kg @ Rp 260.000/kg = 2000g @ Rp 260 = Rp 520.000)
    // Weighted Average = (1000*200 + 2000*260) / 3000 = 720.000 / 3000 = Rp 240/g (exact!)
    const poRes = await apiFetch<{ order: { id: number; items: Array<{ id: number }> } }>('/api/purchasing/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        supplierId: supRes.data.id,
        status: 'ordered',
        paidAmountIdr: 0,
        items: [{ ingredientId: beanRes.data.id, quantityOrdered: 2, unitId: kgId, unitPriceIdr: 260000 }],
      },
    });
    assert.equal(poRes.status, 201);

    const grRes = await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}/receive`, {
      method: 'POST',
      token: inventoryToken,
      body: { items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 2 }] },
    });
    assert.equal(grRes.status, 201);

    const beanRow = db
      .prepare('SELECT current_stock, avg_cost_milli_idr FROM ingredients WHERE id = ?')
      .get(beanRes.data.id) as { current_stock: number; avg_cost_milli_idr: number };
    assert.equal(beanRow.current_stock, 3000);
    assert.equal(beanRow.avg_cost_milli_idr, 240000);

    // 3. Demonstrate exact UAT finding: Cup seeded with zero cost first, then increased from 0 via Stock Opname -> credits 5201
    db.prepare('UPDATE ingredients SET avg_cost_milli_idr = 1000000 WHERE id = ?').run(cupRes.data.id); // Rp 1.000/pcs
    const opRes = await apiFetch('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: {
        notes: 'Simulasi stok baru via opname',
        items: [{ ingredientId: cupRes.data.id, physicalStock: 100, reason: 'stok baru opname' }],
      },
    });
    assert.equal(opRes.status, 201);

    const pnlAfterOpname = await apiFetch<{ totalCogsIdr: number; netProfitIdr: number }>(
      `/api/reports/profit-loss?startDate=${todayYmd}&endDate=${todayYmd}`,
      { token: ownerToken },
    );
    // Surplus 100 * 1.000 = 100.000 credited to 5201 => HPP = -100.000, Laba Bersih = +100.000
    assert.equal(pnlAfterOpname.data.totalCogsIdr, -100000);
    assert.equal(pnlAfterOpname.data.netProfitIdr, 100000);

    // Reclassify surplus from 5201 -> 3101 Modal Pemilik via manual journal (fixes negative HPP!)
    const reclassRes = await apiFetch('/api/finance/journals/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryDate: todayYmd,
        description: 'Reklasifikasi stok awal cup dari 5201 ke 3101',
        lines: [
          { accountId: accByCode.get('5201')!, debitIdr: 100000, creditIdr: 0 },
          { accountId: accByCode.get('3101')!, debitIdr: 0, creditIdr: 100000 },
        ],
      },
    });
    assert.equal(reclassRes.status, 201);

    // Verify HPP live per cup: 20g * Rp 240 + 1 * Rp 1.000 = Rp 4.800 + Rp 1.000 = Rp 5.800
    const hppRes = await apiFetch<{ items: Array<{ productId: number; hppIdr: number }> }>('/api/hpp/overview', {
      token: ownerToken,
    });
    const espHpp = hppRes.data.items.find((i) => i.productId === prodRes.data.id)!;
    assert.equal(espHpp.hppIdr, 5800);

    // 4. Open shift, test idempotent POS sale (3 cups = 75.000, HPP = 17.400)
    const shiftRes = await apiFetch<{ shift: { id: number } }>('/api/pos/shifts/open', {
      method: 'POST',
      token: kasirToken,
      body: { openingCashIdr: 100000, notes: 'Shift QA' },
    });
    assert.equal(shiftRes.status, 201);

    const idemKey = crypto.randomUUID();
    const saleBody = {
      clientRequestId: idemKey,
      cashSessionId: shiftRes.data.shift.id,
      discountIdr: 0,
      paymentMethod: 'cash',
      cashReceivedIdr: 100000,
      items: [{ productId: prodRes.data.id, quantity: 3 }],
    };
    const sale1 = await apiFetch<{ sale: { id: number; totalIdr: number } }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: saleBody,
    });
    assert.equal(sale1.status, 201);
    assert.equal(sale1.data.sale.totalIdr, 75000);

    // Duplicate idempotent submit must NOT create a second sale or journal
    const saleDup = await apiFetch<{ sale: { id: number } }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: saleBody,
    });
    assert.equal(saleDup.data.sale.id, sale1.data.sale.id);
    const salesCount = (db.prepare('SELECT COUNT(*) AS cnt FROM sales').get() as { cnt: number }).cnt;
    assert.equal(salesCount, 1);

    // 5. Negative-stock rejection (attempt to sell 200 cups when only 97 left) leaves zero orphan rows
    const journalsBefore = (db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt;
    const movsBefore = (db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements').get() as { cnt: number }).cnt;
    const overSell = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: crypto.randomUUID(),
        cashSessionId: shiftRes.data.shift.id,
        discountIdr: 0,
        paymentMethod: 'cash',
        cashReceivedIdr: 5000000,
        items: [{ productId: prodRes.data.id, quantity: 200 }],
      },
    });
    assert.equal(overSell.status, 409);
    assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt, journalsBefore);
    assert.equal((db.prepare('SELECT COUNT(*) AS cnt FROM stock_movements').get() as { cnt: number }).cnt, movsBefore);

    // Pay supplier PO partially (Rp 200.000 via BANK-UTAMA)
    const payPo = await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { addPaymentIdr: 200000, cashAccountId: bankAccId },
    });
    assert.equal(payPo.status, 200);

    // 6. Full financial identities + exact Fase 5 analytics reconciliation
    const tb = await apiFetch<{ isBalanced: boolean; totalDebitIdr: number; totalCreditIdr: number }>(
      `/api/reports/trial-balance?startDate=${todayYmd}&endDate=${todayYmd}`,
      { token: ownerToken },
    );
    assert.equal(tb.data.isBalanced, true);
    assert.equal(tb.data.totalDebitIdr, tb.data.totalCreditIdr);

    const pnl = await apiFetch<{
      netRevenueIdr: number;
      totalCogsIdr: number;
      grossProfitIdr: number;
      netProfitIdr: number;
    }>(`/api/reports/profit-loss?startDate=${todayYmd}&endDate=${todayYmd}`, { token: ownerToken });
    assert.equal(pnl.data.netRevenueIdr, 75000);
    assert.equal(pnl.data.totalCogsIdr, 17400);
    assert.equal(pnl.data.grossProfitIdr, 57600);
    assert.equal(pnl.data.netProfitIdr, 57600);

    const bs = await apiFetch<{
      isBalanced: boolean;
      totalAssetsIdr: number;
      totalLiabilitiesAndEquityIdr: number;
      currentEarningsIdr: number;
    }>(`/api/reports/balance-sheet?endDate=${todayYmd}`, { token: ownerToken });
    assert.equal(bs.data.isBalanced, true);
    assert.equal(bs.data.totalAssetsIdr, bs.data.totalLiabilitiesAndEquityIdr);
    assert.equal(bs.data.currentEarningsIdr, 57600);

    const analytics = await apiFetch<AnalyticsResponse>(
      `/api/dashboard/analytics?preset=custom&startDate=${todayYmd}&endDate=${todayYmd}`,
      { token: ownerToken },
    );
    assert.equal(analytics.status, 200);
    assert.equal(analytics.data.financial?.totals.netRevenueIdr, pnl.data.netRevenueIdr);
    assert.equal(analytics.data.financial?.totals.totalCogsIdr, pnl.data.totalCogsIdr);
    assert.equal(analytics.data.financial?.totals.netProfitIdr, pnl.data.netProfitIdr);
  });

  it('enforces black-box 401/403 security boundaries, input validation, backup integrity, and audit logging', async () => {
    // 1. Unauthenticated 401 across all phases
    const protectedEndpoints = [
      '/api/pos/shifts',
      '/api/inventory/movements',
      '/api/purchasing/orders',
      '/api/hpp/overview',
      '/api/finance/accounts',
      '/api/reports/profit-loss',
      '/api/dashboard/analytics',
      '/api/audit',
    ];
    for (const ep of protectedEndpoints) {
      const res = await apiFetch(ep);
      assert.equal(res.status, 401, `Expected 401 for unauthenticated GET ${ep}`);
    }

    // 2. Role boundary matrix (403)
    assert.equal((await apiFetch('/api/finance/accounts', { token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/purchasing/orders', { token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/hpp/overview', { token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/audit', { token: kasirToken })).status, 403);
    assert.equal(
      (await apiFetch('/api/settings/backup-verify', { method: 'POST', token: kasirToken })).status,
      403,
    );

    assert.equal((await apiFetch('/api/pos/shifts', { token: inventoryToken })).status, 403);
    assert.equal((await apiFetch('/api/finance/accounts', { token: inventoryToken })).status, 403);
    assert.equal((await apiFetch('/api/reports/profit-loss', { token: inventoryToken })).status, 403);
    assert.equal(
      (await apiFetch('/api/settings/backup-verify', { method: 'POST', token: inventoryToken })).status,
      403,
    );

    assert.equal((await apiFetch('/api/reports/profit-loss', { token: managerToken })).status, 403);
    assert.equal(
      (await apiFetch('/api/settings/backup-verify', { method: 'POST', token: managerToken })).status,
      403,
    );

    // 3. Input validation boundary checks (400)
    const badJournal = await apiFetch('/api/finance/journals/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryDate: todayYmd,
        description: 'Unbalanced QA',
        lines: [
          { accountId: 1, debitIdr: 50000, creditIdr: 0 },
          { accountId: 2, debitIdr: 0, creditIdr: 49999 },
        ],
      },
    });
    assert.equal(badJournal.status, 400);

    const negStockMov = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: 1,
        movementType: 'initial',
        quantity: -50,
        unitId: 1,
        unitCostIdr: 100,
        notes: 'Negative qty test',
      },
    });
    assert.equal(negStockMov.status, 400);

    // 4. Backup integrity verification (SQLite + double-entry)
    const verifyRes = await apiFetch<{
      ok: boolean;
      stats: { journalEntries: number; sales: number; doubleEntryOk: boolean };
    }>('/api/settings/backup-verify', {
      method: 'POST',
      token: ownerToken,
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.ok, true);
    assert.equal(verifyRes.data.stats.doubleEntryOk, true);
    assert.ok(verifyRes.data.stats.journalEntries >= 5);
    assert.equal(verifyRes.data.stats.sales, 1);

    // 5. Audit log contains recorded events
    const auditRes = await apiFetch<{ logs: Array<{ action: string }> }>('/api/audit', { token: ownerToken });
    assert.equal(auditRes.status, 200);
    assert.ok(auditRes.data.logs.some((l) => l.action === 'POS_SALE_CREATED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'STOCK_OPNAME_COMPLETED'));
    assert.ok(auditRes.data.logs.some((l) => l.action === 'DATABASE_INTEGRITY_CHECK'));
  });
});
