import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { closeDb, getDb, withTransaction } from '../../db/database.ts';
import { getJakartaDateIso } from '../../lib/masterData.ts';
import { hashPassword } from '../../lib/security.ts';
import { authRouter } from './auth.ts';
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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase4-int-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
  closeDb();

  const db = getDb();
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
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
      fullName: 'Owner Gavii P4',
      username: 'owner.p4',
      email: 'owner.p4@gavii.id',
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
      .run('kasir.p4', 'kasir.p4@gavii.id', 'Kasir P4', hashPassword('KasirPass123!'), kasirRole.id, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(kInfo.lastInsertRowid), kasirRole.id, now);

    const iInfo = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('inv.p4', 'inv.p4@gavii.id', 'Staff Gudang P4', hashPassword('InvPass123!'), invRole.id, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(iInfo.lastInsertRowid), invRole.id, now);
  });

  kasirToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'kasir.p4', password: 'KasirPass123!' },
    })
  ).data.token;

  inventoryToken = (
    await apiFetch<{ token: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier: 'inv.p4', password: 'InvPass123!' },
    })
  ).data.token;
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

describe('Phase 4 Financial System End-to-End Integration', () => {
  it('posts balanced double-entry journals automatically across Phase 3 ops, supports manual/reversal/quick entries, HPP snapshots, reports, and enforces RBAC', async () => {
    const db = getDb();
    const today = getJakartaDateIso();

    // 0. Check seeded CoA & Cash Accounts
    const accountsRes = await apiFetch<{ accounts: Array<{ id: number; code: string; isSystem: boolean }> }>(
      '/api/finance/accounts',
      { token: ownerToken },
    );
    assert.equal(accountsRes.status, 200);
    assert.equal(accountsRes.data.accounts.length, 21);
    const accByCode = new Map(accountsRes.data.accounts.map((a) => [a.code, a]));

    const cashRes = await apiFetch<{
      cashAccounts: Array<{ id: number; code: string; coaCode: string; balanceIdr: number }>;
    }>('/api/finance/cash-accounts', { token: ownerToken });
    assert.equal(cashRes.status, 200);
    assert.equal(cashRes.data.cashAccounts.length, 3);
    const bankAcc = cashRes.data.cashAccounts.find((c) => c.code === 'BANK-UTAMA')!;
    const kasAcc = cashRes.data.cashAccounts.find((c) => c.code === 'KAS-OUTLET')!;

    // Cannot deactivate system CoA account
    const blockDeactivate = await apiFetch(`/api/finance/accounts/${accByCode.get('1101')!.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });
    assert.equal(blockDeactivate.status, 409);

    // 1. Seed initial capital injection via Quick Entry (income -> Equity 3101)
    const capRes = await apiFetch<{ journal: { id: number; journalNumber: string; totalDebitIdr: number } }>(
      '/api/finance/quick-entry',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          entryType: 'income',
          entryDate: today,
          amountIdr: 10000000,
          cashAccountId: bankAcc.id,
          coaAccountId: accByCode.get('3101')!.id,
          description: 'Setoran modal awal Gavii',
          reference: 'MODAL-01',
        },
      },
    );
    assert.equal(capRes.status, 201);
    assert.equal(capRes.data.journal.totalDebitIdr, 10000000);

    // Internal cash transfer BANK -> KAS Rp 500,000
    const tfRes = await apiFetch('/api/finance/quick-entry', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryType: 'cash_transfer',
        entryDate: today,
        amountIdr: 500000,
        cashAccountId: bankAcc.id,
        targetCashAccountId: kasAcc.id,
        description: 'Pengisian kas kecil outlet',
      },
    });
    assert.equal(tfRes.status, 201);

    // 2. Enable tax 10% and create master data
    await apiFetch('/api/settings', {
      method: 'PATCH',
      token: ownerToken,
      body: { settings: { tax_enabled: 'true', tax_rate_percent: '10', service_charge_enabled: 'false' } },
    });

    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    const mlId = unitsRes.data.units.find((u) => u.code === 'ml')!.id;
    const literId = unitsRes.data.units.find((u) => u.code === 'L')!.id;
    const gramId = unitsRes.data.units.find((u) => u.code === 'g')!.id;

    const supRes = await apiFetch<{ id: number }>('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'SUP-P4', name: 'Roastery P4', phone: '08111222333' },
    });
    const milkIng = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'ING-MILK-P4', name: 'Susu Full Cream', baseUnitId: mlId, minimumStock: 500, referenceCostIdr: 20 },
    });
    const beanIng = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'ING-BEAN-P4', name: 'Espresso Blend', baseUnitId: gramId, minimumStock: 200, referenceCostIdr: 250 },
    });
    const catRes = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Kopi P4', sortOrder: 1 },
    });
    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catRes.data.id,
        sku: 'KOPI-GAVII',
        name: 'Kopi Susu Gavii',
        sellingPriceIdr: 25000,
        hasVariants: false,
      },
    });
    await apiFetch('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prodRes.data.id,
        items: [
          { ingredientId: milkIng.data.id, quantity: 100, unitId: mlId },
          { ingredientId: beanIng.data.id, quantity: 18, unitId: gramId },
        ],
      },
    });

    // 3. Initial stock movement (auto-journal Dr 1201 / Cr 3101)
    // 1000 g @ Rp 250/g = Rp 250,000
    const initMov = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: beanIng.data.id,
        movementType: 'initial',
        quantity: 1000,
        unitId: gramId,
        unitCostIdr: 250,
        notes: 'Stok awal biji kopi',
      },
    });
    assert.equal(initMov.status, 201);

    // 4. PO with DP -> Goods Receipt -> Partial Payment -> Block lowering paidAmountIdr
    // Order 10 L milk @ Rp 20,000/L = Rp 200,000, DP Rp 50,000 from BANK-UTAMA
    const poRes = await apiFetch<{
      order: { id: number; totalIdr: number; items: Array<{ id: number }> };
    }>('/api/purchasing/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        supplierId: supRes.data.id,
        status: 'ordered',
        paidAmountIdr: 50000,
        cashAccountId: bankAcc.id,
        items: [{ ingredientId: milkIng.data.id, quantityOrdered: 10, unitId: literId, unitPriceIdr: 20000 }],
      },
    });
    assert.equal(poRes.status, 201);

    // Goods receipt 10 L -> Dr 1201 / Cr 2101 Rp 200,000
    const grRes = await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}/receive`, {
      method: 'POST',
      token: inventoryToken,
      body: { items: [{ purchaseItemId: poRes.data.order.items[0].id, quantityReceived: 10 }] },
    });
    assert.equal(grRes.status, 201);

    // Attempting to lower paidAmountIdr below journaled DP MUST fail 400
    const lowerPayBlock = await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { paidAmountIdr: 20000 },
    });
    assert.equal(lowerPayBlock.status, 400);

    // Pay remaining Rp 150,000 from BANK-UTAMA -> Dr 2101 / Cr 1102
    const payRest = await apiFetch(`/api/purchasing/orders/${poRes.data.order.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { addPaymentIdr: 150000, cashAccountId: bankAcc.id },
    });
    assert.equal(payRest.status, 200);

    // 5. HPP Live Calculation & Snapshot Lock
    // Recipe: 100ml milk * Rp 20 = 2,000 + 18g bean * Rp 250 = 4,500 => HPP = Rp 6,500, Gross Profit = Rp 18,500, Margin = 74%
    const hppRes = await apiFetch<{
      items: Array<{
        productId: number;
        hppIdr: number;
        grossProfitIdr: number;
        marginPercent: number;
        hasZeroCostIngredient: boolean;
      }>;
      summary: { totalItems: number; withRecipeCount: number; zeroCostWarningCount: number };
    }>('/api/hpp/overview', { token: ownerToken });
    assert.equal(hppRes.status, 200);
    const kopiHpp = hppRes.data.items.find((i) => i.productId === prodRes.data.id)!;
    assert.equal(kopiHpp.hppIdr, 6500);
    assert.equal(kopiHpp.grossProfitIdr, 18500);
    assert.equal(kopiHpp.marginPercent, 74);
    assert.equal(kopiHpp.hasZeroCostIngredient, false);

    const snapSingle = await apiFetch<{ count: number; codes: string[] }>('/api/hpp/snapshots', {
      method: 'POST',
      token: ownerToken,
      body: { mode: 'single', productId: prodRes.data.id, notes: 'HPP perdana' },
    });
    assert.equal(snapSingle.status, 201);
    assert.equal(snapSingle.data.count, 1);

    const snapBulk = await apiFetch<{ count: number }>('/api/hpp/snapshots', {
      method: 'POST',
      token: ownerToken,
      body: { mode: 'all', notes: 'Snapshot massal' },
    });
    assert.equal(snapBulk.status, 201);
    assert.equal(snapBulk.data.count, 1);

    const snapHist = await apiFetch<{ snapshots: Array<{ snapshotCode: string; hppIdr: number }> }>(
      '/api/hpp/snapshots',
      { token: ownerToken },
    );
    assert.equal(snapHist.status, 200);
    assert.equal(snapHist.data.snapshots.length, 2);

    // 6. POS Sale (with discount + 10% tax) & Refund auto-journals
    const shift = await apiFetch<{ shift: { id: number } }>('/api/pos/shifts/open', {
      method: 'POST',
      token: kasirToken,
      body: { openingCashIdr: 500000 },
    });
    assert.equal(shift.status, 201);

    // Sale #1: 4 cups = 100,000 - discount 10,000 = 90,000 + tax 9,000 = 99,000 (cash). HPP = 4 * 6,500 = 26,000
    const sale1 = await apiFetch<{ sale: { id: number; totalIdr: number } }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'p4-sale-001',
        cashSessionId: shift.data.shift.id,
        discountIdr: 10000,
        paymentMethod: 'cash',
        cashReceivedIdr: 100000,
        items: [{ productId: prodRes.data.id, quantity: 4 }],
      },
    });
    assert.equal(sale1.status, 201);
    assert.equal(sale1.data.sale.totalIdr, 99000);

    // Sale #2: 2 cups = 50,000 + tax 5,000 = 55,000 (qris), then refund with restoreStock=true
    const sale2 = await apiFetch<{ sale: { id: number; totalIdr: number } }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'p4-sale-002',
        cashSessionId: shift.data.shift.id,
        discountIdr: 0,
        paymentMethod: 'qris',
        items: [{ productId: prodRes.data.id, quantity: 2 }],
      },
    });
    assert.equal(sale2.status, 201);
    assert.equal(sale2.data.sale.totalIdr, 55000);

    const refund2 = await apiFetch(`/api/pos/sales/${sale2.data.sale.id}/void-refund`, {
      method: 'POST',
      token: ownerToken,
      body: { refundType: 'refund', method: 'qris', reason: 'Salah pesanan', restoreStock: true },
    });
    assert.equal(refund2.status, 200);

    // 7. Stock Opname variance auto-journal (100g espresso bean loss -> Rp 25,000 Dr 5201 / Cr 1201)
    // Current bean stock after sale1 (4*18=72g) = 928g. Set physical to 828g (-100g loss)
    const opnameRes = await apiFetch('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: {
        notes: 'Cek mingguan',
        items: [{ ingredientId: beanIng.data.id, physicalStock: 828, reason: 'Tumpah kalibrasi grinder' }],
      },
    });
    assert.equal(opnameRes.status, 201);

    // 8. Quick Entry expense (Listrik 6102 Rp 150,000 from BANK-UTAMA)
    const expRes = await apiFetch('/api/finance/quick-entry', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryType: 'expense',
        entryDate: today,
        amountIdr: 150000,
        cashAccountId: bankAcc.id,
        coaAccountId: accByCode.get('6102')!.id,
        description: 'Token listrik outlet',
      },
    });
    assert.equal(expRes.status, 201);

    // 9. Manual journal: reject unbalanced (400), accept balanced (201), then reverse & block double reversal (409)
    const badManual = await apiFetch('/api/finance/journals/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryDate: today,
        description: 'Jurnal tidak seimbang',
        lines: [
          { accountId: accByCode.get('6105')!.id, debitIdr: 100000, creditIdr: 0 },
          { accountId: accByCode.get('1101')!.id, debitIdr: 0, creditIdr: 90000 },
        ],
      },
    });
    assert.equal(badManual.status, 400);

    const goodManual = await apiFetch<{ journal: { id: number; totalDebitIdr: number } }>(
      '/api/finance/journals/manual',
      {
        method: 'POST',
        token: ownerToken,
        body: {
          entryDate: today,
          description: 'Pembelian perlengkapan kecil',
          lines: [
            { accountId: accByCode.get('6105')!.id, debitIdr: 75000, creditIdr: 0 },
            { accountId: accByCode.get('1101')!.id, debitIdr: 0, creditIdr: 75000 },
          ],
        },
      },
    );
    assert.equal(goodManual.status, 201);

    const revRes = await apiFetch<{ journal: { id: number; sourceType: string } }>(
      `/api/finance/journals/${goodManual.data.journal.id}/reverse`,
      {
        method: 'POST',
        token: ownerToken,
        body: { reason: 'Salah nominal input manual' },
      },
    );
    assert.equal(revRes.status, 201);
    assert.equal(revRes.data.journal.sourceType, 'reversal');

    // Second reversal on the same journal must return 409
    const revDup = await apiFetch(`/api/finance/journals/${goodManual.data.journal.id}/reverse`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Coba balik dua kali' },
    });
    assert.equal(revDup.status, 409);

    // 10. Verify EVERY posted journal in SQLite strictly satisfies debit === credit
    const imbalanceRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM (
           SELECT journal_id, SUM(debit_idr) AS d, SUM(credit_idr) AS c
           FROM journal_lines
           GROUP BY journal_id
           HAVING d != c
         )`,
      )
      .get() as { cnt: number };
    assert.equal(imbalanceRow.cnt, 0);

    // 11. Reports accuracy
    const tb = await apiFetch<{ isBalanced: boolean; totalDebitIdr: number; totalCreditIdr: number }>(
      `/api/reports/trial-balance?startDate=${today}&endDate=${today}`,
      { token: ownerToken },
    );
    assert.equal(tb.status, 200);
    assert.equal(tb.data.isBalanced, true);
    assert.equal(tb.data.totalDebitIdr, tb.data.totalCreditIdr);

    // P&L:
    // Sale #1 net revenue = 100,000 - 10,000 = 90,000 (Sale #2 +50k and refund -50k cancel out)
    // COGS = 26,000 (sale1) + 25,000 (opname loss) = 51,000
    // Gross Profit = 39,000
    // Expense = 150,000 (listrik); manual 75,000 + reversal -75,000 cancel out
    // Net Profit = 39,000 - 150,000 = -111,000
    const pnl = await apiFetch<{
      netRevenueIdr: number;
      totalCogsIdr: number;
      grossProfitIdr: number;
      totalExpensesIdr: number;
      netProfitIdr: number;
    }>(`/api/reports/profit-loss?startDate=${today}&endDate=${today}`, { token: ownerToken });
    assert.equal(pnl.status, 200);
    assert.equal(pnl.data.netRevenueIdr, 90000);
    assert.equal(pnl.data.totalCogsIdr, 51000);
    assert.equal(pnl.data.grossProfitIdr, 39000);
    assert.equal(pnl.data.totalExpensesIdr, 150000);
    assert.equal(pnl.data.netProfitIdr, -111000);

    const bs = await apiFetch<{
      isBalanced: boolean;
      totalAssetsIdr: number;
      totalLiabilitiesAndEquityIdr: number;
      currentEarningsIdr: number;
    }>(`/api/reports/balance-sheet?endDate=${today}`, { token: ownerToken });
    assert.equal(bs.status, 200);
    assert.equal(bs.data.isBalanced, true);
    assert.equal(bs.data.totalAssetsIdr, bs.data.totalLiabilitiesAndEquityIdr);
    assert.equal(bs.data.currentEarningsIdr, -111000);

    const gl = await apiFetch<{
      closingBalanceIdr: number;
      entries: Array<{ runningBalanceIdr: number }>;
    }>(`/api/reports/general-ledger?accountId=${accByCode.get('1101')!.id}&startDate=${today}&endDate=${today}`, {
      token: ownerToken,
    });
    assert.equal(gl.status, 200);
    // Kas: +500,000 transfer + 99,000 cash sale - 75,000 manual + 75,000 reversal = 599,000
    assert.equal(gl.data.closingBalanceIdr, 599000);
    assert.equal(gl.data.entries[gl.data.entries.length - 1].runningBalanceIdr, 599000);

    const cf = await apiFetch<{ totalClosingIdr: number }>(
      `/api/reports/cash-flow?startDate=${today}&endDate=${today}`,
      { token: ownerToken },
    );
    assert.equal(cf.status, 200);
    // Total cash across BANK + KAS + QRIS = 10,000,000 - 200,000 (PO) - 150,000 (listrik) + 99,000 (sale1) = 9,749,000
    assert.equal(cf.data.totalClosingIdr, 9749000);

    // Operational reports (sales-summary netSalesIdr excludes tax & SC and matches GL P&L netRevenueIdr)
    const salesRep = await apiFetch<{
      totals: {
        completedCount: number;
        refundedCount: number;
        returnsIdr: number;
        netSalesIdr: number;
        grossReceiptsIdr: number;
        totalHppIdr: number | null;
        grossProfitIdr: number | null;
      };
      byPaymentMethod: Array<{ method: string; txCount: number; totalIdr: number }>;
    }>(
      `/api/reports/sales-summary?startDate=${today}&endDate=${today}`,
      { token: ownerToken },
    );
    assert.equal(salesRep.status, 200);
    assert.equal(salesRep.data.totals.completedCount, 1);
    assert.equal(salesRep.data.totals.refundedCount, 1);
    assert.equal(salesRep.data.totals.returnsIdr, 50000);
    assert.equal(salesRep.data.totals.netSalesIdr, 90000);
    assert.equal(salesRep.data.totals.netSalesIdr, pnl.data.netRevenueIdr);
    assert.equal(salesRep.data.totals.grossReceiptsIdr, 99000);
    assert.equal(salesRep.data.totals.totalHppIdr, 26000);
    assert.equal(salesRep.data.totals.grossProfitIdr, 64000);
    const paySum = salesRep.data.byPaymentMethod.reduce((acc, m) => acc + m.totalIdr, 0);
    assert.equal(paySum, 99000);

    const purRep = await apiFetch<{ totals: { poCount: number; totalOutstandingPayableIdr: number } }>(
      `/api/reports/purchasing-summary?startDate=${today}&endDate=${today}`,
      { token: ownerToken },
    );
    assert.equal(purRep.status, 200);
    assert.equal(purRep.data.totals.poCount, 1);
    assert.equal(purRep.data.totals.totalOutstandingPayableIdr, 0);

    // 12. RBAC checks
    assert.equal((await apiFetch('/api/finance/journals', { token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/hpp/overview', { token: kasirToken })).status, 403);
    assert.equal((await apiFetch('/api/reports/profit-loss', { token: kasirToken })).status, 403);

    // Inventory Staff can access purchasing-summary & inventory-summary with cost visibility (has inventory.manage/purchasing.manage)
    const invRepForStaff = await apiFetch<{
      canViewCost: boolean;
      items: Array<{ avgCostMilliIdr: number | null; stockValueIdr: number | null }>;
    }>(`/api/reports/inventory-summary?startDate=${today}&endDate=${today}`, { token: inventoryToken });
    assert.equal(invRepForStaff.status, 200);
    assert.equal(invRepForStaff.data.canViewCost, true);
    assert.ok(typeof invRepForStaff.data.items[0].avgCostMilliIdr === 'number');

    // Kasir receives masked null costs on inventory-summary
    const invRepForKasir = await apiFetch<{
      canViewCost: boolean;
      items: Array<{ avgCostMilliIdr: number | null; stockValueIdr: number | null }>;
    }>(`/api/reports/inventory-summary?startDate=${today}&endDate=${today}`, { token: kasirToken });
    assert.equal(invRepForKasir.status, 200);
    assert.equal(invRepForKasir.data.canViewCost, false);
    assert.equal(invRepForKasir.data.items[0].avgCostMilliIdr, null);
    assert.equal(invRepForKasir.data.items[0].stockValueIdr, null);

    // Inventory Staff CANNOT access financial reports or manual journals
    assert.equal((await apiFetch('/api/reports/balance-sheet', { token: inventoryToken })).status, 403);
    assert.equal((await apiFetch('/api/finance/accounts', { token: inventoryToken })).status, 403);
  });

  it('enforces all audit remediations: 1202 DP lifecycle, PO cancel/overpay guards, reversal lock, unique cash CoA, zero-cost initial stock, invalid dates, backdated numbering, gross opname, and backup double-entry check', async () => {
    const db = getDb();
    const accRows = (
      await apiFetch<{ accounts: Array<{ id: number; code: string; balanceIdr: number }> }>('/api/finance/accounts', {
        token: ownerToken,
      })
    ).data.accounts;
    const accByCode = new Map(accRows.map((a) => [a.code, a]));
    const cashRows = (
      await apiFetch<{ cashAccounts: Array<{ id: number; code: string; coaCode: string }> }>(
        '/api/finance/cash-accounts',
        { token: ownerToken },
      )
    ).data.cashAccounts;
    const bankAcc = cashRows.find((c) => c.code === 'BANK-UTAMA')!;
    const units = (
      await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', { token: ownerToken })
    ).data.units;
    const gramId = units.find((u) => u.code === 'g')!.id;
    const sup = (
      await apiFetch<{ suppliers: Array<{ id: number }> }>('/api/master/suppliers', { token: ownerToken })
    ).data.suppliers[0];
    assert.ok(sup);

    // 1. Duplicate cash_account CoA mapping blocked (409) & non-11xx asset (1201) blocked (400)
    const dupCash = await apiFetch('/api/finance/cash-accounts', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'KAS-DUP', name: 'Kas Duplikat', accountType: 'cash', coaAccountId: accByCode.get('1101')!.id },
    });
    assert.equal(dupCash.status, 409);

    const invAsCash = await apiFetch('/api/finance/cash-accounts', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'KAS-INV', name: 'Salah Taut', accountType: 'bank', coaAccountId: accByCode.get('1201')!.id },
    });
    assert.equal(invAsCash.status, 400);

    // 2. Invalid calendar date rejected (400)
    const badDate = await apiFetch('/api/finance/quick-entry', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryType: 'expense',
        entryDate: '2026-02-31',
        amountIdr: 10000,
        cashAccountId: bankAcc.id,
        coaAccountId: accByCode.get('6101')!.id,
        description: 'Uji tanggal invalid',
      },
    });
    assert.equal(badDate.status, 400);

    // 3. Backdated journal numbering must never collide
    const back1 = await apiFetch<{ journal: { journalNumber: string } }>('/api/finance/journals/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryDate: '2026-01-15',
        description: 'Backdated #1',
        lines: [
          { accountId: accByCode.get('6101')!.id, debitIdr: 1000, creditIdr: 0 },
          { accountId: accByCode.get('1101')!.id, debitIdr: 0, creditIdr: 1000 },
        ],
      },
    });
    const back2 = await apiFetch<{ journal: { journalNumber: string } }>('/api/finance/journals/manual', {
      method: 'POST',
      token: ownerToken,
      body: {
        entryDate: '2026-01-15',
        description: 'Backdated #2',
        lines: [
          { accountId: accByCode.get('6101')!.id, debitIdr: 2000, creditIdr: 0 },
          { accountId: accByCode.get('1101')!.id, debitIdr: 0, creditIdr: 2000 },
        ],
      },
    });
    assert.equal(back1.status, 201);
    assert.equal(back2.status, 201);
    assert.notEqual(back1.data.journal.journalNumber, back2.data.journal.journalNumber);

    // 4. Operational auto-journal manual reversal MUST be blocked (409)
    const opJournal = db
      .prepare(`SELECT id FROM journal_entries WHERE source_type = 'pos_sale' LIMIT 1`)
      .get() as { id: number };
    assert.ok(opJournal);
    const blockOpRev = await apiFetch(`/api/finance/journals/${opJournal.id}/reverse`, {
      method: 'POST',
      token: ownerToken,
      body: { reason: 'Coba balik jurnal POS manual' },
    });
    assert.equal(blockOpRev.status, 409);

    // 5. Initial stock with explicit unitCostIdr: 0 skips journal even if referenceCostIdr > 0
    const freeIng = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'ING-FREE-P4', name: 'Air Gratis', baseUnitId: gramId, minimumStock: 0, referenceCostIdr: 500 },
    });
    assert.equal(freeIng.status, 201);
    const jBefore = (db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt;
    const zeroInit = await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: {
        ingredientId: freeIng.data.id,
        movementType: 'initial',
        quantity: 100,
        unitId: gramId,
        unitCostIdr: 0,
        notes: 'Stok awal tanpa nilai',
      },
    });
    assert.equal(zeroInit.status, 201);
    const jAfter = (db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt;
    assert.equal(jAfter, jBefore);

    // 6. PO DP lifecycle uses 1202, blocks cancel with DP, blocks overpayment, blocks GR discount < paid
    const overDp = await apiFetch('/api/purchasing/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        supplierId: sup.id,
        status: 'ordered',
        paidAmountIdr: 150000,
        cashAccountId: bankAcc.id,
        items: [{ ingredientId: freeIng.data.id, quantityOrdered: 100, unitId: gramId, unitPriceIdr: 1000 }],
      },
    });
    assert.equal(overDp.status, 400);

    const dpPo = await apiFetch<{ order: { id: number; items: Array<{ id: number }> } }>('/api/purchasing/orders', {
      method: 'POST',
      token: ownerToken,
      body: {
        supplierId: sup.id,
        status: 'ordered',
        paidAmountIdr: 40000,
        cashAccountId: bankAcc.id,
        items: [{ ingredientId: freeIng.data.id, quantityOrdered: 100, unitId: gramId, unitPriceIdr: 1000 }],
      },
    });
    assert.equal(dpPo.status, 201);

    // Check 1202 balance is 40,000 and 2101 is still 0 before GR
    const midAccs = new Map(
      (
        await apiFetch<{ accounts: Array<{ code: string; balanceIdr: number }> }>('/api/finance/accounts', {
          token: ownerToken,
        })
      ).data.accounts.map((a) => [a.code, a.balanceIdr]),
    );
    assert.equal(midAccs.get('1202'), 40000);
    assert.equal(midAccs.get('2101'), 0);

    // Purchasing summary separates advance DP (1202) and commitment vs received payable (2101)
    const today = getJakartaDateIso();
    const purMid = await apiFetch<{
      totals: {
        totalAdvancePaidIdr: number;
        totalOutstandingPayableIdr: number;
        totalCommittedUnreceivedIdr: number;
      };
    }>(`/api/reports/purchasing-summary?startDate=${today}&endDate=${today}`, { token: ownerToken });
    assert.equal(purMid.data.totals.totalAdvancePaidIdr, 40000);
    assert.equal(purMid.data.totals.totalOutstandingPayableIdr, 0);
    assert.equal(purMid.data.totals.totalCommittedUnreceivedIdr, 100000);

    // Cancel PO with DP must be blocked (409)
    const cancelWithDp = await apiFetch(`/api/purchasing/orders/${dpPo.data.order.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { status: 'cancelled' },
    });
    assert.equal(cancelWithDp.status, 409);

    // Overpayment patch must be blocked (400)
    const overPay = await apiFetch(`/api/purchasing/orders/${dpPo.data.order.id}/payment`, {
      method: 'PATCH',
      token: ownerToken,
      body: { addPaymentIdr: 80000, cashAccountId: bankAcc.id },
    });
    assert.equal(overPay.status, 400);

    // Final GR discount pushing total below paid DP must be blocked (409)
    const badGr = await apiFetch(`/api/purchasing/orders/${dpPo.data.order.id}/receive`, {
      method: 'POST',
      token: inventoryToken,
      body: {
        discountIdr: 70000,
        items: [{ purchaseItemId: dpPo.data.order.items[0].id, quantityReceived: 100 }],
      },
    });
    assert.equal(badGr.status, 409);

    // Valid GR clears 1202 (40,000) and credits 2101 (60,000)
    const okGr = await apiFetch(`/api/purchasing/orders/${dpPo.data.order.id}/receive`, {
      method: 'POST',
      token: inventoryToken,
      body: { items: [{ purchaseItemId: dpPo.data.order.items[0].id, quantityReceived: 100 }] },
    });
    assert.equal(okGr.status, 201);
    const afterGrAccs = new Map(
      (
        await apiFetch<{ accounts: Array<{ code: string; balanceIdr: number }> }>('/api/finance/accounts', {
          token: ownerToken,
        })
      ).data.accounts.map((a) => [a.code, a.balanceIdr]),
    );
    assert.equal(afterGrAccs.get('1202'), 0);
    assert.equal(afterGrAccs.get('2101'), 60000);

    // 7. Equal offsetting stock opname gain & loss still posts gross lines on 5201
    const ingA = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'ING-OP-A', name: 'Opname A', baseUnitId: gramId, minimumStock: 0, referenceCostIdr: 100 },
    });
    const ingB = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'ING-OP-B', name: 'Opname B', baseUnitId: gramId, minimumStock: 0, referenceCostIdr: 100 },
    });
    await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: { ingredientId: ingA.data.id, movementType: 'initial', quantity: 100, unitId: gramId, unitCostIdr: 100, notes: 'Stok A' },
    });
    await apiFetch('/api/inventory/movements', {
      method: 'POST',
      token: inventoryToken,
      body: { ingredientId: ingB.data.id, movementType: 'initial', quantity: 100, unitId: gramId, unitCostIdr: 100, notes: 'Stok B' },
    });
    const opBefore = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM journal_entries WHERE source_type = 'inventory_opname'`).get() as { cnt: number }
    ).cnt;
    const eqOp = await apiFetch('/api/inventory/opnames', {
      method: 'POST',
      token: inventoryToken,
      body: {
        notes: 'Opname impas',
        items: [
          { ingredientId: ingA.data.id, physicalStock: 90, reason: 'Selisih kurang 10g' },
          { ingredientId: ingB.data.id, physicalStock: 110, reason: 'Selisih lebih 10g' },
        ],
      },
    });
    assert.equal(eqOp.status, 201);
    const opAfter = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM journal_entries WHERE source_type = 'inventory_opname'`).get() as { cnt: number }
    ).cnt;
    assert.equal(opAfter, opBefore + 1);

    // 8. Backup verify returns Fase 4 stats & doubleEntryOk: true
    const verifyRes = await apiFetch<{
      ok: boolean;
      stats: { accounts: number; cashAccounts: number; journalEntries: number; hppSnapshots: number; doubleEntryOk: boolean };
    }>('/api/settings/backup-verify', { method: 'POST', token: ownerToken });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.ok, true);
    assert.equal(verifyRes.data.stats.accounts, 21);
    assert.equal(verifyRes.data.stats.cashAccounts, 3);
    assert.ok(verifyRes.data.stats.journalEntries > 0);
    assert.equal(verifyRes.data.stats.doubleEntryOk, true);
  });

  it('supports dynamic POS cash_accounts mapping (custom Bank BCA) and keeps closed past days immutable on cross-day refunds', async () => {
    const db = getDb();

    // 1. Create custom CoA 1104 Bank BCA and link cash_account BANK-BCA
    const bcaCoa = await apiFetch<{ id: number }>('/api/finance/accounts', {
      method: 'POST',
      token: ownerToken,
      body: { code: '1104', name: 'Bank BCA', accountType: 'asset', description: 'Rekening operasional BCA' },
    });
    assert.equal(bcaCoa.status, 201);

    const bcaCash = await apiFetch<{ id: number }>('/api/finance/cash-accounts', {
      method: 'POST',
      token: ownerToken,
      body: {
        code: 'BANK-BCA',
        name: 'Rekening BCA Operasional',
        accountType: 'bank',
        coaAccountId: bcaCoa.data.id,
        accountNumber: '1234567890',
        bankName: 'BCA',
      },
    });
    assert.equal(bcaCash.status, 201);

    // 2. POS catalog exposes BANK-BCA without leaking accountNumber or balanceIdr
    const catalog = await apiFetch<{
      cashAccounts: Array<Record<string, unknown>>;
      products: Array<{ id: number; sku: string }>;
    }>('/api/pos/catalog', { token: kasirToken });
    assert.equal(catalog.status, 200);
    const bcaOption = catalog.data.cashAccounts.find((c) => c['code'] === 'BANK-BCA');
    assert.ok(bcaOption);
    assert.equal(bcaOption['coaCode'], '1104');
    assert.equal('balanceIdr' in bcaOption, false);
    assert.equal('accountNumber' in bcaOption, false);

    const kasOutlet = catalog.data.cashAccounts.find((c) => c['code'] === 'KAS-OUTLET')!;
    const kopiProduct = catalog.data.products.find((p) => p.sku === 'KOPI-GAVII')!;
    assert.ok(kopiProduct);

    const curShift = (
      await apiFetch<{ shift: { id: number } | null }>('/api/pos/shifts/current', { token: kasirToken })
    ).data.shift;
    assert.ok(curShift);

    // 3. Reject incompatible paymentMethod <-> cashAccountType combinations
    const badCashToBank = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'p4-bad-cash-to-bank',
        cashSessionId: curShift.id,
        discountIdr: 0,
        paymentMethod: 'cash',
        cashAccountId: bcaCash.data.id,
        cashReceivedIdr: 30000,
        items: [{ productId: kopiProduct.id, quantity: 1 }],
      },
    });
    assert.equal(badCashToBank.status, 400);

    const badTransferToCash = await apiFetch('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'p4-bad-tf-to-cash',
        cashSessionId: curShift.id,
        discountIdr: 0,
        paymentMethod: 'transfer',
        cashAccountId: Number(kasOutlet['id']),
        items: [{ productId: kopiProduct.id, quantity: 1 }],
      },
    });
    assert.equal(badTransferToCash.status, 400);

    // 4. Transfer sale directly into BANK-BCA (2 cups = 50,000 + 10% tax 5,000 = 55,000; HPP = 2 * 6,500 = 13,000)
    const bcaSale = await apiFetch<{
      sale: {
        id: number;
        totalIdr: number;
        payments: Array<{ cashAccountId: number | null; cashAccountCode: string | null }>;
      };
    }>('/api/pos/sales', {
      method: 'POST',
      token: kasirToken,
      body: {
        clientRequestId: 'p4-bca-sale-001',
        cashSessionId: curShift.id,
        discountIdr: 0,
        paymentMethod: 'transfer',
        cashAccountId: bcaCash.data.id,
        items: [{ productId: kopiProduct.id, quantity: 2 }],
      },
    });
    assert.equal(bcaSale.status, 201);
    assert.equal(bcaSale.data.sale.totalIdr, 55000);
    assert.equal(bcaSale.data.sale.payments[0].cashAccountId, bcaCash.data.id);
    assert.equal(bcaSale.data.sale.payments[0].cashAccountCode, 'BANK-BCA');

    const getBalance1104 = async () => {
      const accs = (
        await apiFetch<{ accounts: Array<{ code: string; balanceIdr: number }> }>('/api/finance/accounts', {
          token: ownerToken,
        })
      ).data.accounts;
      return accs.find((a) => a.code === '1104')!.balanceIdr;
    };
    assert.equal(await getBalance1104(), 55000);

    // Backdate sale, payment, stock_movement, and sale journal to 2026-12-10 (WIB)
    const saleId = bcaSale.data.sale.id;
    db.prepare('UPDATE sales SET created_at = ?, updated_at = ? WHERE id = ?').run(
      '2026-12-10T05:00:00.000Z',
      '2026-12-10T05:00:00.000Z',
      saleId,
    );
    db.prepare('UPDATE payments SET paid_at = ? WHERE sale_id = ?').run('2026-12-10T05:00:00.000Z', saleId);
    db.prepare(
      `UPDATE stock_movements SET created_at = ? WHERE reference_type = 'sale' AND reference_id = ?`,
    ).run('2026-12-10T05:00:00.000Z', String(saleId));
    db.prepare(
      `UPDATE journal_entries SET entry_date = '2026-12-10', created_at = ? WHERE source_type = 'pos_sale' AND source_id = ?`,
    ).run('2026-12-10T05:00:00.000Z', String(saleId));

    // 5. Refund WITHOUT explicit cashAccountId -> must auto-reuse BANK-BCA (CoA 1104)
    const bcaRefund = await apiFetch<{
      sale: {
        refunds: Array<{ cashAccountId: number | null; cashAccountCode: string | null }>;
      };
    }>(`/api/pos/sales/${saleId}/void-refund`, {
      method: 'POST',
      token: ownerToken,
      body: { refundType: 'refund', method: 'transfer', reason: 'Retur lintas hari BCA', restoreStock: true },
    });
    assert.equal(bcaRefund.status, 200);
    assert.equal(bcaRefund.data.sale.refunds[0].cashAccountId, bcaCash.data.id);
    assert.equal(bcaRefund.data.sale.refunds[0].cashAccountCode, 'BANK-BCA');
    assert.equal(await getBalance1104(), 0);

    // Move refund event, reversal stock_movement, and refund journal to 2026-12-12 (WIB)
    db.prepare('UPDATE refunds SET created_at = ? WHERE sale_id = ?').run('2026-12-12T05:00:00.000Z', saleId);
    db.prepare(
      `UPDATE stock_movements SET created_at = ? WHERE reference_type = 'sale_refund' AND reference_id = ?`,
    ).run('2026-12-12T05:00:00.000Z', String(saleId));
    db.prepare(
      `UPDATE journal_entries SET entry_date = '2026-12-12', created_at = ? WHERE source_type = 'pos_refund' AND source_id = ?`,
    ).run('2026-12-12T05:00:00.000Z', String(saleId));

    // 6. Verify 2026-12-10 stays IMMUTABLE and matches GL P&L
    const day10Sales = await apiFetch<{
      totals: {
        completedCount: number;
        refundedCount: number;
        returnsIdr: number;
        netSalesIdr: number;
        grossReceiptsIdr: number;
        totalHppIdr: number;
        grossProfitIdr: number;
      };
      topProducts: Array<{ qtySold: number }>;
    }>('/api/reports/sales-summary?startDate=2026-12-10&endDate=2026-12-10', { token: ownerToken });
    const day10Pnl = await apiFetch<{ netRevenueIdr: number; grossProfitIdr: number }>(
      '/api/reports/profit-loss?startDate=2026-12-10&endDate=2026-12-10',
      { token: ownerToken },
    );
    assert.equal(day10Sales.data.totals.completedCount, 1);
    assert.equal(day10Sales.data.totals.refundedCount, 0);
    assert.equal(day10Sales.data.totals.returnsIdr, 0);
    assert.equal(day10Sales.data.totals.netSalesIdr, 50000);
    assert.equal(day10Sales.data.totals.grossReceiptsIdr, 55000);
    assert.equal(day10Sales.data.totals.totalHppIdr, 13000);
    assert.equal(day10Sales.data.totals.grossProfitIdr, 37000);
    assert.equal(day10Sales.data.topProducts.length, 1);
    assert.equal(day10Sales.data.totals.netSalesIdr, day10Pnl.data.netRevenueIdr);
    assert.equal(day10Sales.data.totals.grossProfitIdr, day10Pnl.data.grossProfitIdr);

    // 7. Verify 2026-12-12 shows the refund event and matches GL P&L
    const day12Sales = await apiFetch<{
      totals: {
        completedCount: number;
        refundedCount: number;
        returnsIdr: number;
        netSalesIdr: number;
        grossReceiptsIdr: number;
        totalHppIdr: number;
        grossProfitIdr: number;
      };
      byPaymentMethod: Array<{ method: string; totalIdr: number }>;
      dailyTrend: Array<{ dateYmd: string; revenueIdr: number }>;
    }>('/api/reports/sales-summary?startDate=2026-12-12&endDate=2026-12-12', { token: ownerToken });
    const day12Pnl = await apiFetch<{ netRevenueIdr: number; grossProfitIdr: number }>(
      '/api/reports/profit-loss?startDate=2026-12-12&endDate=2026-12-12',
      { token: ownerToken },
    );
    assert.equal(day12Sales.data.totals.completedCount, 0);
    assert.equal(day12Sales.data.totals.refundedCount, 1);
    assert.equal(day12Sales.data.totals.returnsIdr, 50000);
    assert.equal(day12Sales.data.totals.netSalesIdr, -50000);
    assert.equal(day12Sales.data.totals.grossReceiptsIdr, -55000);
    assert.equal(day12Sales.data.totals.totalHppIdr, -13000);
    assert.equal(day12Sales.data.totals.grossProfitIdr, -37000);
    assert.equal(day12Sales.data.byPaymentMethod[0].method, 'transfer');
    assert.equal(day12Sales.data.byPaymentMethod[0].totalIdr, -55000);
    assert.equal(day12Sales.data.dailyTrend[0].revenueIdr, -50000);
    assert.equal(day12Sales.data.totals.netSalesIdr, day12Pnl.data.netRevenueIdr);
    assert.equal(day12Sales.data.totals.grossProfitIdr, day12Pnl.data.grossProfitIdr);

    // 8. Verify combined range 2026-12-10..2026-12-12 nets strictly to 0
    const spanSales = await apiFetch<{
      totals: {
        completedCount: number;
        refundedCount: number;
        returnsIdr: number;
        netSalesIdr: number;
        grossReceiptsIdr: number;
        totalHppIdr: number;
        grossProfitIdr: number;
      };
      topProducts: Array<unknown>;
    }>('/api/reports/sales-summary?startDate=2026-12-10&endDate=2026-12-12', { token: ownerToken });
    const spanPnl = await apiFetch<{ netRevenueIdr: number; grossProfitIdr: number }>(
      '/api/reports/profit-loss?startDate=2026-12-10&endDate=2026-12-12',
      { token: ownerToken },
    );
    assert.equal(spanSales.data.totals.completedCount, 0);
    assert.equal(spanSales.data.totals.refundedCount, 1);
    assert.equal(spanSales.data.totals.returnsIdr, 50000);
    assert.equal(spanSales.data.totals.netSalesIdr, 0);
    assert.equal(spanSales.data.totals.grossReceiptsIdr, 0);
    assert.equal(spanSales.data.totals.totalHppIdr, 0);
    assert.equal(spanSales.data.totals.grossProfitIdr, 0);
    assert.equal(spanSales.data.topProducts.length, 0);
    assert.equal(spanSales.data.totals.netSalesIdr, spanPnl.data.netRevenueIdr);
    assert.equal(spanSales.data.totals.grossProfitIdr, spanPnl.data.grossProfitIdr);

    // 9. Backup verify remains balanced
    const verifyRes = await apiFetch<{ ok: boolean; stats: { doubleEntryOk: boolean } }>(
      '/api/settings/backup-verify',
      { method: 'POST', token: ownerToken },
    );
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.data.ok, true);
    assert.equal(verifyRes.data.stats.doubleEntryOk, true);
  });
});
