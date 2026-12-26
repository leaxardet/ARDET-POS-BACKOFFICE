import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb, getDb, withTransaction } from '../../db/database.ts';
import { hashPassword } from '../../lib/security.ts';
import { authRouter } from './auth.ts';
import { dashboardRouter } from './dashboard.ts';
import { inventoryOpsRouter } from './inventoryOps.ts';
import { masterInventoryRouter } from './masterInventory.ts';
import { masterProductsRouter } from './masterProducts.ts';
import { masterRecipesRouter } from './masterRecipes.ts';
import { masterSuppliersRouter } from './masterSuppliers.ts';
import { posRouter } from './pos.ts';
import { purchasingOpsRouter } from './purchasingOps.ts';
import { settingsRouter } from './settings.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';
let ownerToken = '';
let kasirToken = '';
let inventoryToken = '';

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase3-int-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
  closeDb();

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

  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setupRes = await apiFetch<{ token: string }>('/api/auth/setup-owner', {
    method: 'POST',
    body: {
      fullName: 'Owner Phase3',
      username: 'owner.p3',
      email: 'owner.p3@gavii.id',
      password: 'Password123!',
    },
  });
  assert.equal(setupRes.status, 201);
  ownerToken = setupRes.data.token;

  const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
  const invRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('inventory_staff') as { id: number };
  const now = new Date().toISOString();

  withTransaction(db, () => {
    const kInfo = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('kasir.p3', 'kasir.p3@gavii.id', 'Kasir Phase3', hashPassword('KasirPass123!'), kasirRole.id, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(kInfo.lastInsertRowid), kasirRole.id, now);

    const iInfo = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('inv.p3', 'inv.p3@gavii.id', 'Staff Gudang', hashPassword('InvPass123!'), invRole.id, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(iInfo.lastInsertRowid), invRole.id, now);
  });

  const kasirLogin = await apiFetch<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'kasir.p3', password: 'KasirPass123!' },
  });
  assert.equal(kasirLogin.status, 200);
  kasirToken = kasirLogin.data.token;

  const invLogin = await apiFetch<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'inv.p3', password: 'InvPass123!' },
  });
  assert.equal(invLogin.status, 200);
  inventoryToken = invLogin.data.token;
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

describe('Phase 3 Core Operations End-to-End Integration', () => {
  it('runs PO -> Goods Receipt (Weighted Avg) -> POS Shift -> Recipe Stock Deduction -> Idempotency -> Void/Refund -> Opname', async () => {
    const db = getDb();

    // 1. Seed units, supplier, ingredients, products, and active recipe
    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    assert.equal(unitsRes.status, 200);
    const mlId = unitsRes.data.units.find((u) => u.code === 'ml')!.id;
    const literId = unitsRes.data.units.find((u) => u.code === 'L')!.id;
    const gramId = unitsRes.data.units.find((u) => u.code === 'g')!.id;

    const supRes = await apiFetch<{ id: number }>('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'SUP-DAIRY', name: 'Dairy Fresh', phone: '08123456789' },
    });
    assert.equal(supRes.status, 201);

    const milkIng = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'ING-MILK',
        name: 'Susu Segar',
        baseUnitId: mlId,
        minimumStock: 2000,
        referenceCostIdr: 0,
      },
    });
    assert.equal(milkIng.status, 201);

    const beanIng = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'ING-BEAN',
        name: 'Biji Kopi',
        baseUnitId: gramId,
        minimumStock: 500,
        referenceCostIdr: 300,
      },
    });
    assert.equal(beanIng.status, 201);

    // Enable tax 10% in settings to verify tax calculation
    const settingsRes = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: {
        settings: {
          tax_enabled: 'true',
          tax_rate_percent: '10',
          service_charge_enabled: 'false',
        },
      },
    });
    assert.equal(settingsRes.status, 200);

    const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Kopi Susu', sortOrder: 1 },
    });
    assert.equal(catRes.status, 201);

    const modRes = await apiFetch<{ id: number }>('/api/master/modifiers', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Extra Shot', groupName: 'Shot', priceDeltaIdr: 5000 },
    });
    assert.equal(modRes.status, 201);

    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catRes.data.id,
        sku: 'LATTE-ICE',
        name: 'Iced Latte',
        sellingPriceIdr: 25000,
        hasVariants: true,
        variants: [
          { name: 'Reguler', sku: 'LATTE-REG', priceIdr: 25000 },
          { name: 'Large', sku: 'LATTE-LRG', priceIdr: 30000 },
        ],
        modifierIds: [modRes.data.id],
      },
    });
    assert.equal(prodRes.status, 201);

    const prodDetail = await apiFetch<{
      products: Array<{ id: number; variants: Array<{ id: number; name: string }> }>;
    }>('/api/master/products', { token: ownerToken });
    const regVariantId = prodDetail.data.products
      .find((p) => p.id === prodRes.data.id)!
      .variants.find((v) => v.name === 'Reguler')!.id;

    // PRD 6.3 example: 100 ml susu per cup + 18 g kopi
    const recRes = await apiFetch<{ recipeId: number; versionId: number }>('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prodRes.data.id,
        variantId: regVariantId,
        items: [
          { ingredientId: milkIng.data.id, quantity: 100, unitId: mlId },
          { ingredientId: beanIng.data.id, quantity: 18, unitId: gramId },
        ],
      },
    });
    assert.equal(recRes.status, 201);

    // 2. Draft PO MUST NOT change ingredient stock (PRD 5.8)
    const poRes = await apiFetch<{
      order: { id: number; poNumber: string; status: string; paymentStatus: string; totalIdr: number; items: Array<{ id: number }> };
    }>('/api/purchasing/orders', {
      method: 'POST',
      token: inventoryToken,
      body: {
        supplierId: supRes.data.id,
        status: 'draft',
        extraCostIdr: 0,
        discountIdr: 0,
        items: [
          // Order 10 L @ Rp 20,000/L = Rp 200,000 (10,000 ml -> Rp 20/ml = 20,000 milli-IDR/ml)
          { ingredientId: milkIng.data.id, quantityOrdered: 10, unitId: literId, unitPriceIdr: 20000 },
        ],
      },
    });
    assert.equal(poRes.status, 201);
    assert.equal(poRes.data.order.status, 'draft');
    assert.equal(poRes.data.order.paymentStatus, 'unpaid');
    assert.equal(poRes.data.order.totalIdr, 200000);

    const stockBeforeReceipt = db
      .prepare('SELECT current_stock, avg_cost_milli_idr FROM ingredients WHERE id = ?')
      .get(milkIng.data.id) as { current_stock: number; avg_cost_milli_idr: number };
    assert.equal(stockBeforeReceipt.current_stock, 0);

    // Move PO to ordered, test partial & full receipt
    await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}`, {
      method: 'PATCH',
      token: inventoryToken,
      body: { status: 'ordered' },
    });

    // Partial receipt: 6 L (6,000 ml @ Rp 20,000/L = 120,000) -> avg_cost = 20,000 milli-IDR/ml
    const gr1 = await apiFetch<{ receiptNumber: string; order: { status: string } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/receive`,
      {
        method: 'POST',
        token: inventoryToken,
        body: {
          items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 6 }],
        },
      },
    );
    assert.equal(gr1.status, 201);
    assert.equal(gr1.data.order.status, 'partial_received');

    // Remaining receipt: 4 L (4,000 ml) + extraCostIdr 20,000 -> total 100,000 / 4,000 ml = 25,000 milli/ml
    // Blended Weighted Average: (6000*20000 + 100000000) / 10000 = 22,000 milli-IDR/ml
    const gr2 = await apiFetch<{ receiptNumber: string; order: { status: string; totalIdr: number } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/receive`,
      {
        method: 'POST',
        token: inventoryToken,
        body: {
          extraCostIdr: 20000,
          items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 4 }],
        },
      },
    );
    assert.equal(gr2.status, 201);
    assert.equal(gr2.data.order.status, 'received');

    const milkState = db
      .prepare('SELECT current_stock, avg_cost_milli_idr FROM ingredients WHERE id = ?')
      .get(milkIng.data.id) as { current_stock: number; avg_cost_milli_idr: number };
    assert.equal(milkState.current_stock, 10000);
    assert.equal(milkState.avg_cost_milli_idr, 22000);

    // Give Biji Kopi initial stock 1,000 g via manual movement
    const beanInit = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: beanIng.data.id,
        movementType: 'initial',
        quantity: 1000,
        unitId: gramId,
        notes: 'Stok awal biji kopi di bar',
      },
    });
    assert.equal(beanInit.status, 201);

    // Record partial then full PO payment (hutang tracking)
    const payPartial = await apiFetch<{ order: { paymentStatus: string; paidAmountIdr: number } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/payment`,
      { method: 'PATCH', token: inventoryToken, body: { addPaymentIdr: 50000 } },
    );
    assert.equal(payPartial.data.order.paymentStatus, 'partial');
    assert.equal(payPartial.data.order.paidAmountIdr, 50000);

    // Overpayment beyond remaining PO balance is now rejected (400)
    const overPayRes = await apiFetch(
      `/api/purchasing/orders/${poRes.data.order.id}/payment`,
      { method: 'PATCH', token: inventoryToken, body: { addPaymentIdr: 200000 } },
    );
    assert.equal(overPayRes.status, 400);

    const remainingPay = gr2.data.order.totalIdr - 50000;
    const payFull = await apiFetch<{ order: { paymentStatus: string; paidAmountIdr: number } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/payment`,
      { method: 'PATCH', token: inventoryToken, body: { addPaymentIdr: remainingPay } },
    );
    assert.equal(payFull.status, 200);
    assert.equal(payFull.data.order.paymentStatus, 'paid');
    assert.equal(payFull.data.order.paidAmountIdr, gr2.data.order.totalIdr);

    // Kasir CANNOT access purchasing or cost history
    const kasirPoBlock = await apiFetch('/api/purchasing/orders', { token: kasirToken });
    assert.equal(kasirPoBlock.status, 403);
    const kasirCostBlock = await apiFetch('/api/purchasing/cost-history', { token: kasirToken });
    assert.equal(kasirCostBlock.status, 403);

    // 3. POS checkout blocked before shift opens
    const noShiftSale = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'req-no-shift-001',
        paymentMethod: 'cash',
        items: [{ productId: prodRes.data.id, variantId: regVariantId, quantity: 1 }],
      },
    });
    assert.equal(noShiftSale.status, 400);

    // Kasir opens shift with Rp 200,000
    const openShift = await apiFetch<{ shift: { id: number; sessionCode: string } }>('/api/pos/shifts/open', {
      method: 'POST',
      token: kasirToken,
      body: { openingCashIdr: 200000 },
    });
    assert.equal(openShift.status, 201);

    // Kasir sells 5x Iced Latte Reguler (25,000 each = 125,000 + 10% tax = 137,500)
    // Susu 10,000 -> 9,500 ml (PRD 6.3!), Kopi 1,000 -> 910 g
    const clientReqKey = 'req-sale-idempotent-001';
    const saleRes = await apiFetch<{
      sale: { id: number; receiptNumber: string; totalIdr: number; items: Array<{ recipeVersionId: number }> };
      duplicatePrevented: boolean;
    }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: clientReqKey,
        cashSessionId: openShift.data.shift.id,
        paymentMethod: 'cash',
        cashReceivedIdr: 150000,
        items: [{ productId: prodRes.data.id, variantId: regVariantId, quantity: 5 }],
      },
    });
    assert.equal(saleRes.status, 201);
    assert.equal(saleRes.data.duplicatePrevented, false);
    assert.equal(saleRes.data.sale.totalIdr, 137500);
    assert.equal(saleRes.data.sale.items[0].recipeVersionId, recRes.data.versionId);

    const milkAfterSale = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(milkIng.data.id) as {
      current_stock: number;
    };
    const beanAfterSale = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(beanIng.data.id) as {
      current_stock: number;
    };
    assert.equal(milkAfterSale.current_stock, 9500);
    assert.equal(beanAfterSale.current_stock, 910);

    // Duplicate double-submit with same clientRequestId MUST NOT deduct stock twice
    const dupSaleRes = await apiFetch<{ sale: { id: number }; duplicatePrevented: boolean }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: clientReqKey,
        cashSessionId: openShift.data.shift.id,
        paymentMethod: 'cash',
        cashReceivedIdr: 150000,
        items: [{ productId: prodRes.data.id, variantId: regVariantId, quantity: 5 }],
      },
    });
    assert.equal(dupSaleRes.status, 200);
    assert.equal(dupSaleRes.data.duplicatePrevented, true);
    assert.equal(dupSaleRes.data.sale.id, saleRes.data.sale.id);
    const milkAfterDup = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(milkIng.data.id) as {
      current_stock: number;
    };
    assert.equal(milkAfterDup.current_stock, 9500);

    // Oversell 200 cups (needs 20,000 ml > 9,500 ml) MUST fail 409 when allow_negative_stock=false
    const overSale = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'req-sale-oversell-001',
        cashSessionId: openShift.data.shift.id,
        paymentMethod: 'qris',
        items: [{ productId: prodRes.data.id, variantId: regVariantId, quantity: 200 }],
      },
    });
    assert.equal(overSale.status, 409);

    // Kasir CANNOT see costs in inventory movements
    const kasirMovs = await apiFetch<{ movements: Array<{ unitCostMilliIdr: number | null }> }>(
      '/api/inventory/movements',
      { token: kasirToken },
    );
    assert.equal(kasirMovs.status, 200);
    assert.ok(kasirMovs.data.movements.length > 0);
    assert.equal(kasirMovs.data.movements[0].unitCostMilliIdr, null);

    // Kasir CANNOT void/refund (403)
    const kasirRefund = await apiFetch(`/api/pos/sales/${saleRes.data.sale.id}/void-refund`, {
      method: 'POST',
      token: kasirToken,
      body: { refundType: 'refund', reason: 'Salah input', restoreStock: true },
    });
    assert.equal(kasirRefund.status, 403);

    // Owner CAN refund -> restores stock (9500 -> 10000) & preserves historical sale row
    const ownerRefund = await apiFetch<{ sale: { status: string; refunds: Array<{ refundType: string }> } }>(
      `/api/pos/sales/${saleRes.data.sale.id}/void-refund`,
      {
        method: 'POST',
        token: ownerToken,
        body: { refundType: 'refund', reason: 'Pelanggan membatalkan pesanan', restoreStock: true },
      },
    );
    assert.equal(ownerRefund.status, 200);
    assert.equal(ownerRefund.data.sale.status, 'refunded');
    assert.equal(ownerRefund.data.sale.refunds.length, 1);

    const milkAfterRefund = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(milkIng.data.id) as {
      current_stock: number;
    };
    assert.equal(milkAfterRefund.current_stock, 10000);

    // Close shift: expected cash = 200,000 + 137,500 - 137,500 = 200,000.
    // Closing with 195,000 without discrepancyReason MUST fail 400
    const badClose = await apiFetch(`/api/pos/shifts/${openShift.data.shift.id}/close`, {
      method: 'POST',
      token: kasirToken,
      body: { actualCashIdr: 195000, discrepancyReason: '' },
    });
    assert.equal(badClose.status, 400);

    // Close with reason succeeds & records audit log
    const goodClose = await apiFetch<{
      shift: { expectedCashIdr: number; actualCashIdr: number; discrepancyIdr: number };
    }>(`/api/pos/shifts/${openShift.data.shift.id}/close`, {
      method: 'POST',
      token: kasirToken,
      body: { actualCashIdr: 195000, discrepancyReason: 'Uang kembalian selisih Rp5.000' },
    });
    assert.equal(goodClose.status, 200);
    assert.equal(goodClose.data.shift.expectedCashIdr, 200000);
    assert.equal(goodClose.data.shift.discrepancyIdr, -5000);

    // Stock Opname: requires reason on variance, adjusts stock
    const badOpname = await apiFetch('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: { items: [{ ingredientId: milkIng.data.id, physicalStock: 9800 }] },
    });
    assert.equal(badOpname.status, 400);

    const goodOpname = await apiFetch<{ opname: { totalVarianceItems: number } }>('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: {
        notes: 'Opname akhir hari',
        items: [{ ingredientId: milkIng.data.id, physicalStock: 9800, reason: 'Tumpah 200 ml' }],
      },
    });
    assert.equal(goodOpname.status, 201);
    assert.equal(goodOpname.data.opname.totalVarianceItems, 1);

    const milkAfterOpname = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(milkIng.data.id) as {
      current_stock: number;
    };
    assert.equal(milkAfterOpname.current_stock, 9800);

    // Dashboard foundation summary reflects Phase 3 operational metrics
    const dash = await apiFetch<{
      stats: { openShiftsCount: number; pendingPoCount: number; todaySalesCount: number; todayRevenueIdr: number | null };
    }>('/api/dashboard/foundation-summary', { token: ownerToken });
    assert.equal(dash.status, 200);
    assert.equal(dash.data.stats.openShiftsCount, 0);
    assert.equal(dash.data.stats.pendingPoCount, 0);
  });

  it('enforces cashier isolation, closed-shift void/refund shift accounting, cost histories, strict opname reasons, allow_negative_stock, and PO reconciliation', async () => {
    const db = getDb();

    // Create a second cashier to verify isolation
    const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
    const now = new Date().toISOString();
    withTransaction(db, () => {
      const k2Info = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run('kasir.dua', 'kasir2@gavii.id', 'Kasir Dua', hashPassword('KasirDua123!'), kasirRole.id, now, now);
      db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
      ).run(Number(k2Info.lastInsertRowid), kasirRole.id, now);
    });
    const kasir2Login = await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.dua', password: 'KasirDua123!' },
    });
    assert.equal(kasir2Login.status, 200);
    const kasir2Token = kasir2Login.data.token;

    // Seed ingredient, supplier, product for these focused tests
    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    const pcsId = unitsRes.data.units.find((u) => u.code === 'pcs')!.id;
    const mlId = unitsRes.data.units.find((u) => u.code === 'ml')!.id;
    const literId = unitsRes.data.units.find((u) => u.code === 'L')!.id;

    const supRes = await apiFetch<{ id: number }>('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'SUP-AUDIT2', name: 'Vendor Audit', phone: '081999888777' },
    });
    assert.equal(supRes.status, 201);

    const ingRes = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'ING-SYRUP',
        name: 'Sirup Vanilla',
        baseUnitId: mlId,
        minimumStock: 100,
        referenceCostIdr: 25,
      },
    });
    assert.equal(ingRes.status, 201);

    // 1. Manual referenceCostIdr PATCH creates cost_histories entry
    const patchCostRes = await apiFetch(`/api/master/ingredients/${ingRes.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { referenceCostIdr: 30 },
    });
    assert.equal(patchCostRes.status, 200);

    // Initial stock movement with unitCostIdr also records cost_histories and Weighted Average
    const initMovRes = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: ingRes.data.id,
        movementType: 'initial',
        quantity: 2,
        unitId: literId, // 2,000 ml @ Rp 40,000/L = Rp 40/ml = 40,000 milli-IDR/ml
        unitCostIdr: 40000,
        notes: 'Stok awal sirup dengan modal faktur',
      },
    });
    assert.equal(initMovRes.status, 201);

    const costHistoryRows = db
      .prepare('SELECT source_type, source_ref, new_avg_cost_milli_idr FROM cost_histories WHERE ingredient_id = ? ORDER BY id ASC')
      .all(ingRes.data.id) as Array<{ source_type: string; source_ref: string; new_avg_cost_milli_idr: number }>;
    assert.equal(costHistoryRows.length, 2);
    assert.equal(costHistoryRows[0].source_type, 'manual_reference');
    assert.equal(costHistoryRows[0].source_ref, 'MANUAL-REF');
    assert.equal(costHistoryRows[1].source_type, 'manual_reference');
    assert.equal(costHistoryRows[1].source_ref, 'STOK-AWAL');
    assert.equal(costHistoryRows[1].new_avg_cost_milli_idr, 40000);

    // 2. Strict opname item reason: header notes alone without per-item reason MUST fail 400
    const badOpnameHeaderOnly = await apiFetch('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: {
        notes: 'Catatan umum header opname saja',
        items: [{ ingredientId: ingRes.data.id, physicalStock: 1950, reason: '' }],
      },
    });
    assert.equal(badOpnameHeaderOnly.status, 400);

    // 3. PO + Partial Goods Receipt extraCost/discount reconciliation
    const poRes = await apiFetch<{
      order: { id: number; totalIdr: number; paymentStatus: string; items: Array<{ id: number }> };
    }>('/api/purchasing/orders', {
      method: 'POST',
      token: inventoryToken,
      body: {
        supplierId: supRes.data.id,
        status: 'ordered',
        discountIdr: 5000,
        extraCostIdr: 10000,
        items: [{ ingredientId: ingRes.data.id, quantityOrdered: 4, unitId: literId, unitPriceIdr: 40000 }],
      },
    });
    assert.equal(poRes.status, 201);
    assert.equal(poRes.data.order.totalIdr, 165000); // 160k - 5k + 10k

    // Partial receipt 2L with GR extraCost 15,000 -> PO total should reconcile (160k - 5k + 15k = 170k)
    const grPartial = await apiFetch<{ order: { totalIdr: number; extraCostIdr: number; status: string } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/receive`,
      {
        method: 'POST',
        token: inventoryToken,
        body: {
          extraCostIdr: 15000,
          items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 2 }],
        },
      },
    );
    assert.equal(grPartial.status, 201);
    assert.equal(grPartial.data.order.status, 'partial_received');
    assert.equal(grPartial.data.order.extraCostIdr, 15000);
    assert.equal(grPartial.data.order.totalIdr, 170000);

    // Final receipt 2L with another GR extraCost 5,000 & discount 10,000 -> PO total = 160k - 10k + 20k = 170k
    const grFinal = await apiFetch<{ order: { totalIdr: number; extraCostIdr: number; discountIdr: number; status: string } }>(
      `/api/purchasing/orders/${poRes.data.order.id}/receive`,
      {
        method: 'POST',
        token: inventoryToken,
        body: {
          discountIdr: 10000,
          extraCostIdr: 5000,
          items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 2 }],
        },
      },
    );
    assert.equal(grFinal.status, 201);
    assert.equal(grFinal.data.order.status, 'received');
    assert.equal(grFinal.data.order.extraCostIdr, 20000);
    assert.equal(grFinal.data.order.discountIdr, 10000);
    assert.equal(grFinal.data.order.totalIdr, 170000);

    // 4. Cashier isolation + closed shift void block + closed-shift cash refund attributed to active shift
    const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Minuman Sirup', sortOrder: 2 },
    });
    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catRes.data.id,
        sku: 'VANILLA-MILK',
        name: 'Susu Vanilla',
        sellingPriceIdr: 18000,
        hasVariants: false,
      },
    });
    await apiFetch('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prodRes.data.id,
        items: [{ ingredientId: ingRes.data.id, quantity: 3000, unitId: mlId }],
      },
    });

    // Open shift for kasir.p3 & checkout 1x Susu Vanilla (cash 20,000, total 18,000 + 10% = 19,800)
    const shift1 = await apiFetch<{ shift: { id: number } }>('/api/pos/shifts/open', {
      method: 'POST',
      token: kasirToken,
      body: { openingCashIdr: 100000 },
    });
    assert.equal(shift1.status, 201);

    const sale1 = await apiFetch<{ sale: { id: number; totalIdr: number } }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'req-isolation-sale-001',
        cashSessionId: shift1.data.shift.id,
        paymentMethod: 'cash',
        cashReceivedIdr: 20000,
        items: [{ productId: prodRes.data.id, quantity: 1 }],
      },
    });
    assert.equal(sale1.status, 201);

    // Kasir2 CANNOT see Kasir1's shift or sale, and Kasir2's dashboard summary is personally scoped
    const kasir2Shifts = await apiFetch<{ shifts: Array<{ id: number }> }>('/api/pos/shifts', {
      token: kasir2Token,
    });
    assert.equal(kasir2Shifts.status, 200);
    assert.equal(kasir2Shifts.data.shifts.some((s) => s.id === shift1.data.shift.id), false);

    const kasir2Sales = await apiFetch<{ sales: Array<{ id: number }> }>('/api/pos/sales', {
      token: kasir2Token,
    });
    assert.equal(kasir2Sales.status, 200);
    assert.equal(kasir2Sales.data.sales.some((s) => s.id === sale1.data.sale.id), false);

    const kasir2SaleDetail = await apiFetch(`/api/pos/sales/${sale1.data.sale.id}`, { token: kasir2Token });
    assert.equal(kasir2SaleDetail.status, 403);

    const kasir2Dash = await apiFetch<{
      stats: { isPersonalPosScope: boolean; todaySalesCount: number; openShiftsCount: number };
    }>('/api/dashboard/foundation-summary', { token: kasir2Token });
    assert.equal(kasir2Dash.data.stats.isPersonalPosScope, true);
    assert.equal(kasir2Dash.data.stats.todaySalesCount, 0);
    assert.equal(kasir2Dash.data.stats.openShiftsCount, 0);

    // Close shift 1 cleanly
    const close1 = await apiFetch<{ shift: { expectedCashIdr: number } }>(
      `/api/pos/shifts/${shift1.data.shift.id}/close`,
      {
        method: 'POST',
        token: kasirToken,
        body: { actualCashIdr: 100000 + sale1.data.sale.totalIdr },
      },
    );
    assert.equal(close1.status, 200);
    const closedExpectedCash = close1.data.shift.expectedCashIdr;

    // Voiding a sale from a CLOSED shift MUST return 409
    const voidClosed = await apiFetch(`/api/pos/sales/${sale1.data.sale.id}/void-refund`, {
      method: 'POST',
      token: ownerToken,
      body: { refundType: 'void', reason: 'Coba void shift tutup', restoreStock: true },
    });
    assert.equal(voidClosed.status, 409);

    // Cash refund on closed shift WITHOUT an active open shift by owner MUST return 409
    const refundNoShift = await apiFetch(`/api/pos/sales/${sale1.data.sale.id}/void-refund`, {
      method: 'POST',
      token: ownerToken,
      body: { refundType: 'refund', refundMethod: 'cash', reason: 'Refund tunai tanpa shift', restoreStock: true },
    });
    assert.equal(refundNoShift.status, 409);

    // Owner opens a shift and performs the cash refund -> deducted from owner's active shift, closed shift untouched
    const ownerShift = await apiFetch<{ shift: { id: number } }>('/api/pos/shifts/open', {
      method: 'POST',
      token: ownerToken,
      body: { openingCashIdr: 200000 },
    });
    assert.equal(ownerShift.status, 201);

    const refundWithShift = await apiFetch<{ sale: { status: string; refunds: Array<{ refundCashSessionId: number | null }> } }>(
      `/api/pos/sales/${sale1.data.sale.id}/void-refund`,
      {
        method: 'POST',
        token: ownerToken,
        body: { refundType: 'refund', refundMethod: 'cash', reason: 'Refund tunai di shift baru', restoreStock: true },
      },
    );
    assert.equal(refundWithShift.status, 200);
    assert.equal(refundWithShift.data.sale.refunds[0].refundCashSessionId, ownerShift.data.shift.id);

    const ownerShiftCurrent = await apiFetch<{
      shift: { summary: { cashRefundsIdr: number; expectedCashIdr: number } };
    }>('/api/pos/shifts/current', { token: ownerToken });
    assert.equal(ownerShiftCurrent.data.shift.summary.cashRefundsIdr, sale1.data.sale.totalIdr);
    assert.equal(ownerShiftCurrent.data.shift.summary.expectedCashIdr, 200000 - sale1.data.sale.totalIdr);

    const closedShiftCheck = db
      .prepare('SELECT expected_cash_idr FROM cash_sessions WHERE id = ?')
      .get(shift1.data.shift.id) as { expected_cash_idr: number };
    assert.equal(closedShiftCheck.expected_cash_idr, closedExpectedCash);

    // 5. allow_negative_stock toggle via /api/settings allows oversell when true, blocks when false
    const toggleOn = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { allow_negative_stock: 'true' } },
    });
    assert.equal(toggleOn.status, 200);

    // Oversell 5x (needs 15,000 ml > current 6,000 ml) now succeeds!
    const negSale = await apiFetch<{ sale: { id: number } }>('/api/pos/sales', {
      method: 'POST',
      token: ownerToken,
      body: {
        clientRequestId: 'req-neg-stock-001',
        cashSessionId: ownerShift.data.shift.id,
        paymentMethod: 'qris',
        items: [{ productId: prodRes.data.id, quantity: 5 }],
      },
    });
    assert.equal(negSale.status, 201);

    const negIngRow = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?').get(ingRes.data.id) as {
      current_stock: number;
    };
    assert.ok(negIngRow.current_stock < 0);

    // Toggle back to false -> oversell blocked again
    const toggleOff = await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { allow_negative_stock: 'false' } },
    });
    assert.equal(toggleOff.status, 200);

    const blockedAfterOff = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: ownerToken,
      body: {
        clientRequestId: 'req-neg-stock-002',
        cashSessionId: ownerShift.data.shift.id,
        paymentMethod: 'qris',
        items: [{ productId: prodRes.data.id, quantity: 1 }],
      },
    });
    assert.equal(blockedAfterOff.status, 409);

    // Ensure unused variable lint check doesn't fail on pcsId
    assert.ok(pcsId > 0);
  });
});
