import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb, getDb, withTransaction } from '../../db/database.ts';
import { addDaysYmd } from '../../lib/analytics.ts';
import { getJakartaDateIso } from '../../lib/masterData.ts';
import { hashPassword } from '../../lib/security.ts';
import type { AnalyticsResponse } from '../../types/analytics.ts';
import type { ProfitLossReport, SalesSummaryReport } from '../../types/financial.ts';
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
let kasirAToken = '';
let kasirBToken = '';
let inventoryToken = '';

let todayYmd = '';
let yesterdayYmd = '';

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase5-int-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
  closeDb();

  todayYmd = getJakartaDateIso();
  yesterdayYmd = addDaysYmd(todayYmd, -1);

  const db = getDb();
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/settings', settingsRouter);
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
      fullName: 'Owner Gavii P5',
      username: 'owner.p5',
      email: 'owner.p5@gavii.id',
      password: 'Password123!',
    },
  });
  assert.equal(setupRes.status, 201);
  ownerToken = setupRes.data.token;

  const managerRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('manager') as { id: number };
  const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
  const invRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('inventory_staff') as { id: number };
  const now = new Date().toISOString();

  const createStaff = (username: string, email: string, fullName: string, roleId: number, pass: string) => {
    const info = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(username, email, fullName, hashPassword(pass), roleId, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(info.lastInsertRowid), roleId, now);
  };

  withTransaction(db, () => {
    createStaff('manager.p5', 'manager.p5@gavii.id', 'Manager P5', managerRole.id, 'ManagerPass123!');
    createStaff('kasira.p5', 'kasira.p5@gavii.id', 'Kasir A P5', kasirRole.id, 'KasirPass123!');
    createStaff('kasirb.p5', 'kasirb.p5@gavii.id', 'Kasir B P5', kasirRole.id, 'KasirPass123!');
    createStaff('inv.p5', 'inv.p5@gavii.id', 'Inventory P5', invRole.id, 'InvPass123!');
  });

  managerToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'manager.p5', password: 'ManagerPass123!' },
    })
  ).data.token;
  kasirAToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasira.p5', password: 'KasirPass123!' },
    })
  ).data.token;
  kasirBToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasirb.p5', password: 'KasirPass123!' },
    })
  ).data.token;
  inventoryToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'inv.p5', password: 'InvPass123!' },
    })
  ).data.token;

  // Enable tax 10%
  await apiFetch('/api/settings', {
    method: 'PATCH',
    token: ownerToken,
    body: {
      settings: {
        tax_enabled: 'true',
        tax_rate_percent: '10',
        service_charge_enabled: 'false',
        allow_negative_stock: 'false',
      },
    },
  });

  // Seed Category, Unit, Ingredient, Supplier, Product, Recipe
  const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
    method: 'POST',
    token: ownerToken,
    body: { name: 'Kopi Spesial', sortOrder: 1 },
  });
  assert.equal(catRes.status, 201);

  const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
    token: ownerToken,
  });
  const gramUnit = unitsRes.data.units.find((u) => u.code === 'g')!;
  assert.ok(gramUnit);

  const ingCoffee = await apiFetch<{ id: number }>('/api/master/ingredients', {
    method: 'POST',
    token: ownerToken,
    body: {
      sku: 'BHN-KOPI-P5',
      name: 'Biji Kopi Espresso',
      category: 'Kopi',
      baseUnitId: gramUnit.id,
      minimumStock: 500,
    },
  });
  assert.equal(ingCoffee.status, 201);

  const ingLow = await apiFetch<{ id: number }>('/api/master/ingredients', {
    method: 'POST',
    token: ownerToken,
    body: {
      sku: 'BHN-SYR-P5',
      name: 'Sirup Vanilla',
      category: 'Sirup',
      baseUnitId: gramUnit.id,
      minimumStock: 200,
    },
  });
  assert.equal(ingLow.status, 201);

  // Initial stock: 2000g coffee @ Rp 200/g (= Rp 400.000), 100g syrup (below min 200g -> low stock!)
  await apiFetch('/api/inventory/movements', {
    method: 'POST',
    token: ownerToken,
    body: {
      ingredientId: ingCoffee.data.id,
      movementType: 'initial',
      quantity: 2000,
      unitCostIdr: 200,
      notes: 'Stok awal kopi P5',
    },
  });
  await apiFetch('/api/inventory/movements', {
    method: 'POST',
    token: ownerToken,
    body: {
      ingredientId: ingLow.data.id,
      movementType: 'initial',
      quantity: 100,
      unitCostIdr: 100,
      notes: 'Stok awal sirup menipis P5',
    },
  });

  // Supplier + PO (ordered, unpaid) so purchasing metrics are non-zero
  const supRes = await apiFetch<{ id: number }>('/api/master/suppliers', {
    method: 'POST',
    token: ownerToken,
    body: { code: 'SUP-P5', name: 'Roastery Nusantara P5' },
  });
  assert.equal(supRes.status, 201);

  await apiFetch('/api/purchasing/orders', {
    method: 'POST',
    token: ownerToken,
    body: {
      supplierId: supRes.data.id,
      status: 'ordered',
      items: [
        {
          ingredientId: ingLow.data.id,
          quantityOrdered: 500,
          unitId: gramUnit.id,
          unitPriceIdr: 100,
        },
      ],
    },
  });

  // Product: Kopi Susu @ Rp 30.000, recipe uses 20g coffee (HPP Rp 4.000/cup)
  const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
    method: 'POST',
    token: ownerToken,
    body: {
      categoryId: catRes.data.id,
      sku: 'PRD-KP-P5',
      name: 'Kopi Susu P5',
      sellingPriceIdr: 30_000,
      isAvailable: true,
      hasVariants: false,
    },
  });
  assert.equal(prodRes.status, 201);

  await apiFetch('/api/master/recipes', {
    method: 'POST',
    token: ownerToken,
    body: {
      productId: prodRes.data.id,
      variantId: null,
      effectiveFrom: '2020-01-01T00:00:00.000Z',
      items: [{ ingredientId: ingCoffee.data.id, quantity: 20, unitId: gramUnit.id }],
    },
  });

  // Open shifts for Kasir A and Kasir B
  await apiFetch('/api/pos/shifts/open', {
    method: 'POST',
    token: kasirAToken,
    body: { openingCashIdr: 100_000 },
  });
  await apiFetch('/api/pos/shifts/open', {
    method: 'POST',
    token: kasirBToken,
    body: { openingCashIdr: 100_000 },
  });

  // Kasir A sells 2 cups cash (subtotal 60.000, discount 10.000, net 50.000, tax 5.000, total 55.000, HPP 8.000)
  const saleARes = await apiFetch<{ sale: { id: number } }>('/api/pos/sales', {
    method: 'POST',
    token: kasirAToken,
    body: {
      clientRequestId: 'p5-sale-a-0001',
      items: [{ productId: prodRes.data.id, variantId: null, modifierIds: [], quantity: 2 }],
      discountIdr: 10_000,
      paymentMethod: 'cash',
      cashReceivedIdr: 60_000,
    },
  });
  assert.equal(saleARes.status, 201);

  // Kasir B sells 3 cups QRIS (subtotal 90.000, net 90.000, tax 9.000, total 99.000, HPP 12.000)
  const saleBRes = await apiFetch<{ sale: { id: number } }>('/api/pos/sales', {
    method: 'POST',
    token: kasirBToken,
    body: {
      clientRequestId: 'p5-sale-b-0001',
      items: [{ productId: prodRes.data.id, variantId: null, modifierIds: [], quantity: 3 }],
      discountIdr: 0,
      paymentMethod: 'qris',
    },
  });
  assert.equal(saleBRes.status, 201);

  // Kasir B sells 1 cup that gets refunded on today (while original sale happened yesterday at 14:30 WIB!)
  const saleRefundRes = await apiFetch<{ sale: { id: number } }>('/api/pos/sales', {
    method: 'POST',
    token: kasirBToken,
    body: {
      clientRequestId: 'p5-sale-b-0002',
      items: [{ productId: prodRes.data.id, variantId: null, modifierIds: [], quantity: 1 }],
      discountIdr: 0,
      paymentMethod: 'cash',
      cashReceivedIdr: 50_000,
    },
  });
  assert.equal(saleRefundRes.status, 201);

  const refundRes = await apiFetch(`/api/pos/sales/${saleRefundRes.data.sale.id}/void-refund`, {
    method: 'POST',
    token: ownerToken,
    body: {
      refundType: 'refund',
      reason: 'Pelanggan batal esok hari',
      method: 'cash',
      restoreStock: true,
    },
  });
  assert.equal(refundRes.status, 200);

  // Backdate saleRefund + its payment + its sale journal + its sale_deduction movement to yesterday 14:30 WIB (07:30 UTC)
  const yestIso = `${yesterdayYmd}T07:30:00.000Z`;
  withTransaction(db, () => {
    const rId = saleRefundRes.data.sale.id;
    db.prepare(`UPDATE sales SET created_at = ? WHERE id = ?`).run(yestIso, rId);
    db.prepare(`UPDATE payments SET paid_at = ? WHERE sale_id = ?`).run(yestIso, rId);
    db.prepare(
      `UPDATE stock_movements SET created_at = ? WHERE movement_type = 'sale_deduction' AND reference_id = ?`,
    ).run(yestIso, String(rId));
    db.prepare(
      `UPDATE journal_entries SET entry_date = ? WHERE source_type = 'pos_sale' AND source_ref LIKE ?`,
    ).run(yesterdayYmd, `%${rId}%`);
    // Also accurately target by sale number just in case source_ref uses sale_number
    const sNumRow = db.prepare(`SELECT receipt_number FROM sales WHERE id = ?`).get(rId) as {
      receipt_number: string;
    };
    db.prepare(
      `UPDATE journal_entries SET entry_date = ? WHERE source_type = 'pos_sale' AND source_ref = ?`,
    ).run(yesterdayYmd, sNumRow.receipt_number);
  });

  // Backdate Kasir A's sale to today 10:15 WIB (03:15 UTC) to verify WIB hourly bucketing
  const today1015WibIso = `${todayYmd}T03:15:00.000Z`;
  withTransaction(db, () => {
    db.prepare(`UPDATE sales SET created_at = ? WHERE id = ?`).run(today1015WibIso, saleARes.data.sale.id);
    db.prepare(`UPDATE payments SET paid_at = ? WHERE sale_id = ?`).run(
      today1015WibIso,
      saleARes.data.sale.id,
    );
  });

  // Record an operating expense journal today (Rp 15.000)
  const accountsRes = await apiFetch<{ accounts: Array<{ id: number; code: string }> }>(
    '/api/finance/accounts',
    { token: ownerToken },
  );
  const cashAccsRes = await apiFetch<{ cashAccounts: Array<{ id: number; code: string }> }>(
    '/api/finance/cash-accounts',
    { token: ownerToken },
  );
  const expenseCoa = accountsRes.data.accounts.find((a) => a.code.startsWith('6'))!;
  const defaultCash = cashAccsRes.data.cashAccounts[0]!;
  assert.ok(expenseCoa && defaultCash);

  const expRes = await apiFetch('/api/finance/quick-entry', {
    method: 'POST',
    token: ownerToken,
    body: {
      entryType: 'expense',
      entryDate: todayYmd,
      amountIdr: 15_000,
      cashAccountId: defaultCash.id,
      coaAccountId: expenseCoa.id,
      description: 'Listrik harian P5',
    },
  });
  assert.equal(expRes.status, 201);
});

after(() => {
  if (server) server.close();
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

describe('Fase 5 · Analytics Dashboard API', () => {
  it('reconciles owner analytics identically with Fase 4 sales-summary and profit-loss across presets and cross-day refund', async () => {
    // 1. Custom 2-day window (yesterday + today)
    const [anRes, salesRepRes, pnlRepRes] = await Promise.all([
      apiFetch<AnalyticsResponse>(
        `/api/dashboard/analytics?preset=custom&startDate=${yesterdayYmd}&endDate=${todayYmd}`,
        { token: ownerToken },
      ),
      apiFetch<SalesSummaryReport>(
        `/api/reports/sales-summary?startDate=${yesterdayYmd}&endDate=${todayYmd}`,
        { token: ownerToken },
      ),
      apiFetch<ProfitLossReport>(
        `/api/reports/profit-loss?startDate=${yesterdayYmd}&endDate=${todayYmd}`,
        { token: ownerToken },
      ),
    ]);

    assert.equal(anRes.status, 200);
    assert.ok(anRes.data.sales);
    assert.ok(anRes.data.inventory);
    assert.ok(anRes.data.purchasing);
    assert.ok(anRes.data.financial);

    // Exact rupiah match vs Fase 4 reports
    assert.equal(anRes.data.sales.totals.netSalesIdr, salesRepRes.data.totals.netSalesIdr);
    assert.equal(anRes.data.sales.totals.completedCount, salesRepRes.data.totals.completedCount);
    assert.equal(anRes.data.sales.totals.totalHppIdr, salesRepRes.data.totals.totalHppIdr);
    assert.equal(anRes.data.sales.totals.grossProfitIdr, salesRepRes.data.totals.grossProfitIdr);

    assert.equal(anRes.data.financial.totals.netRevenueIdr, pnlRepRes.data.netRevenueIdr);
    assert.equal(anRes.data.financial.totals.totalCogsIdr, pnlRepRes.data.totalCogsIdr);
    assert.equal(anRes.data.financial.totals.grossProfitIdr, pnlRepRes.data.grossProfitIdr);
    assert.equal(anRes.data.financial.totals.totalExpensesIdr, pnlRepRes.data.totalExpensesIdr);
    assert.equal(anRes.data.financial.totals.netProfitIdr, pnlRepRes.data.netProfitIdr);

    // Expect net sales = 50.000 (A) + 90.000 (B) + 30.000 (B refunded) - 30.000 (refund) = 140.000
    assert.equal(anRes.data.sales.totals.netSalesIdr, 140_000);
    assert.equal(anRes.data.financial.totals.netRevenueIdr, 140_000);
    assert.equal(anRes.data.financial.totals.totalCogsIdr, 20_000); // 8.000 + 12.000
    assert.equal(anRes.data.financial.totals.totalExpensesIdr, 15_000);
    assert.equal(anRes.data.financial.totals.netProfitIdr, 105_000);

    // Daily GL series must sum EXACTLY to P&L totals even with discount & refund contra-revenue
    assert.equal(
      anRes.data.financial.dailySeries.reduce((s, d) => s + d.revenueIdr, 0),
      anRes.data.financial.totals.netRevenueIdr,
    );
    assert.equal(
      anRes.data.financial.dailySeries.reduce((s, d) => s + d.cogsIdr, 0),
      anRes.data.financial.totals.totalCogsIdr,
    );
    assert.equal(
      anRes.data.financial.dailySeries.reduce((s, d) => s + d.expenseIdr, 0),
      anRes.data.financial.totals.totalExpensesIdr,
    );
    assert.equal(
      anRes.data.financial.dailySeries.reduce((s, d) => s + d.netProfitIdr, 0),
      anRes.data.financial.totals.netProfitIdr,
    );

    // Check yesterday-only (immutability before today's refund!)
    const yestAn = await apiFetch<AnalyticsResponse>(
      `/api/dashboard/analytics?preset=custom&startDate=${yesterdayYmd}&endDate=${yesterdayYmd}`,
      { token: ownerToken },
    );
    assert.equal(yestAn.status, 200);
    assert.equal(yestAn.data.sales!.totals.netSalesIdr, 30_000);
    assert.equal(yestAn.data.sales!.totals.completedCount, 1);
    assert.equal(yestAn.data.sales!.totals.totalHppIdr, 4_000);

    // Check today-only (includes cross-day refund of -30.000 net and -4.000 HPP)
    const todayAn = await apiFetch<AnalyticsResponse>('/api/dashboard/analytics?preset=today', {
      token: ownerToken,
    });
    assert.equal(todayAn.status, 200);
    assert.equal(todayAn.data.sales!.totals.netSalesIdr, 110_000); // 50k + 90k - 30k
    assert.equal(todayAn.data.sales!.totals.totalHppIdr, 16_000); // 8k + 12k - 4k
    assert.equal(todayAn.data.sales!.hourlySeries.length, 24);
    // Kasir A's sale at 03:15 UTC = 10:15 WIB must land in hour 10
    assert.equal(todayAn.data.sales!.hourlySeries[10]!.txCount, 1);
    assert.equal(todayAn.data.sales!.hourlySeries[10]!.netSalesIdr, 50_000);

    // Check 7d & 30d zero-filled daily continuity
    const sevenAn = await apiFetch<AnalyticsResponse>('/api/dashboard/analytics?preset=7d', {
      token: ownerToken,
    });
    assert.equal(sevenAn.status, 200);
    assert.equal(sevenAn.data.sales!.dailySeries.length, 7);
    assert.equal(sevenAn.data.financial!.dailySeries.length, 7);
    assert.equal(sevenAn.data.inventory!.dailyMovementSeries.length, 7);

    // Check low-stock detection (Sirup Vanilla: 100g <= min 200g)
    assert.equal(sevenAn.data.inventory!.totals.lowStockCount, 1);
    assert.equal(sevenAn.data.inventory!.lowStockItems[0]!.sku, 'BHN-SYR-P5');
    assert.equal(sevenAn.data.purchasing!.totals.pendingPoCount, 1);
    assert.equal(sevenAn.data.purchasing!.totals.totalPoValueIdr, 50_000);
  });

  it('enforces strict RBAC scoping across manager, kasir (personal scope), and inventory_staff', async () => {
    // Manager: outlet sales + gross profit + inventory + purchasing, NO GL financial section
    const mgrRes = await apiFetch<AnalyticsResponse>('/api/dashboard/analytics?preset=7d', {
      token: managerToken,
    });
    assert.equal(mgrRes.status, 200);
    assert.equal(mgrRes.data.scope.isPersonalSalesScope, false);
    assert.equal(mgrRes.data.scope.canViewFinancial, false);
    assert.ok(mgrRes.data.sales);
    assert.equal(mgrRes.data.sales.totals.netSalesIdr, 140_000);
    assert.equal(mgrRes.data.sales.totals.grossProfitIdr, 120_000);
    assert.ok(mgrRes.data.inventory);
    assert.ok(mgrRes.data.inventory.totals.totalValuationIdr !== null);
    assert.ok(mgrRes.data.purchasing);
    assert.equal(mgrRes.data.financial, null);

    // Kasir A: strictly personal sales only, NO profit/HPP/inventory/purchasing/financial
    const kasirRes = await apiFetch<AnalyticsResponse>('/api/dashboard/analytics?preset=7d', {
      token: kasirAToken,
    });
    assert.equal(kasirRes.status, 200);
    assert.equal(kasirRes.data.scope.isPersonalSalesScope, true);
    assert.equal(kasirRes.data.scope.canViewProfit, false);
    assert.equal(kasirRes.data.scope.canViewFinancial, false);
    assert.equal(kasirRes.data.scope.canViewInventory, false);
    assert.equal(kasirRes.data.scope.canViewPurchasing, false);
    assert.ok(kasirRes.data.sales);
    assert.equal(kasirRes.data.sales.totals.completedCount, 1);
    assert.equal(kasirRes.data.sales.totals.netSalesIdr, 50_000); // NOT 140.000!
    assert.equal(kasirRes.data.sales.totals.totalHppIdr, null);
    assert.equal(kasirRes.data.sales.totals.grossProfitIdr, null);
    assert.equal(kasirRes.data.inventory, null);
    assert.equal(kasirRes.data.purchasing, null);
    assert.equal(kasirRes.data.financial, null);

    // Inventory Staff: inventory (with cost/valuation) + purchasing, NO sales/financial
    const invRes = await apiFetch<AnalyticsResponse>('/api/dashboard/analytics?preset=7d', {
      token: inventoryToken,
    });
    assert.equal(invRes.status, 200);
    assert.equal(invRes.data.scope.canViewSales, false);
    assert.equal(invRes.data.scope.canViewFinancial, false);
    assert.equal(invRes.data.scope.canViewInventory, true);
    assert.equal(invRes.data.scope.canViewCost, true);
    assert.equal(invRes.data.scope.canViewPurchasing, true);
    assert.equal(invRes.data.sales, null);
    assert.equal(invRes.data.financial, null);
    assert.ok(invRes.data.inventory);
    assert.ok(invRes.data.inventory.totals.totalValuationIdr !== null);
    assert.ok(invRes.data.purchasing);
  });

  it('validates custom date inputs and rejects invalid or oversized ranges cleanly', async () => {
    const unauth = await apiFetch('/api/dashboard/analytics?preset=today');
    assert.equal(unauth.status, 401);

    const invalidDate = await apiFetch(
      '/api/dashboard/analytics?preset=custom&startDate=2026-02-31&endDate=2026-03-01',
      { token: ownerToken },
    );
    assert.equal(invalidDate.status, 400);

    const tooWide = await apiFetch(
      '/api/dashboard/analytics?preset=custom&startDate=2023-01-01&endDate=2026-01-01',
      { token: ownerToken },
    );
    assert.equal(tooWide.status, 400);

    // Reversed dates are normalized cleanly without error
    const reversed = await apiFetch<AnalyticsResponse>(
      `/api/dashboard/analytics?preset=custom&startDate=${todayYmd}&endDate=${yesterdayYmd}`,
      { token: ownerToken },
    );
    assert.equal(reversed.status, 200);
    assert.equal(reversed.data.period.startDate, yesterdayYmd);
    assert.equal(reversed.data.period.endDate, todayYmd);
    assert.equal(reversed.data.period.dayCount, 2);
  });
});
