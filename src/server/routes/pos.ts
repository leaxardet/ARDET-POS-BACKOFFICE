import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  aggregateSaleIngredientNeeds,
  calculatePosTotals,
  computeShiftCashSummary,
  validateStockAvailability,
} from '../../lib/coreOps.ts';
import {
  computeLineCostMilliIdr,
  getJakartaDateCompact,
  roundQuantity,
  validateNonNegativeInteger,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import type { CashSessionItem, CashSessionSummary, PaymentMethod, SaleTransactionItem } from '../../types/coreOps.ts';
import { recordAuditLog } from '../audit.ts';
import { parseReceiptTemplate } from '../../lib/receipt.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';
import { postRefundOrVoidJournal, postSaleJournal, resolveCashAccountForPos } from '../accountingService.ts';
import { promoteDueScheduledRecipeVersions } from './masterRecipes.ts';

export const posRouter = Router();
posRouter.use(requireAuth);

const ALLOWED_PAYMENT_METHODS = new Set<PaymentMethod>(['cash', 'qris', 'transfer', 'card', 'other']);

function generateDailyCode(db: DatabaseSync, table: 'cash_sessions' | 'sales', col: 'session_code' | 'receipt_number', prefix: string): string {
  const datePart = getJakartaDateCompact();
  const basePrefix = `${prefix}-${datePart}-`;
  const lastRow = db
    .prepare(`SELECT ${col} AS code FROM ${table} WHERE ${col} LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${basePrefix}%`) as { code: string } | undefined;

  let seq = 1;
  if (lastRow?.code) {
    const tail = lastRow.code.slice(basePrefix.length);
    const parsed = Number.parseInt(tail, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      seq = parsed + 1;
    }
  }
  return `${basePrefix}${String(seq).padStart(4, '0')}`;
}

function getPosSettings(db: DatabaseSync) {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    outletName: map['outlet_name'] || 'Gavii',
    allowNegativeStock: map['allow_negative_stock'] === 'true',
    taxEnabled: map['tax_enabled'] === 'true',
    taxRatePercent: Number(map['tax_rate_percent'] ?? 0) || 0,
    serviceChargeEnabled: map['service_charge_enabled'] === 'true',
    serviceChargePercent: Number(map['service_charge_percent'] ?? 0) || 0,
    receiptTemplate: parseReceiptTemplate(map),
  };
}

function computeSessionSummary(db: DatabaseSync, sessionId: number, openingCashIdr: number): CashSessionSummary {
  const countsRow = db
    .prepare(
      `SELECT
         COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed_cnt,
         COUNT(CASE WHEN status = 'voided' THEN 1 END) AS voided_cnt,
         COUNT(CASE WHEN status = 'refunded' THEN 1 END) AS refunded_cnt,
         COALESCE(SUM(CASE WHEN status = 'completed' THEN total_idr ELSE 0 END), 0) AS gross_sales_idr
       FROM sales
       WHERE cash_session_id = ?`,
    )
    .get(sessionId) as {
    completed_cnt: number;
    voided_cnt: number;
    refunded_cnt: number;
    gross_sales_idr: number;
  };

  const payRows = db
    .prepare(
      `SELECT method, COALESCE(SUM(amount_idr), 0) AS total_amount
       FROM payments
       WHERE cash_session_id = ?
       GROUP BY method`,
    )
    .all(sessionId) as Array<{ method: PaymentMethod; total_amount: number }>;

  const payMap = new Map<PaymentMethod, number>();
  for (const r of payRows) {
    payMap.set(r.method, r.total_amount);
  }

  const refundCashRow = db
    .prepare(
      `SELECT COALESCE(SUM(rf.amount_idr), 0) AS cash_refunds
       FROM refunds rf
       INNER JOIN sales s ON s.id = rf.sale_id
       WHERE COALESCE(rf.refund_cash_session_id, s.cash_session_id) = ?
         AND rf.method = 'cash'`,
    )
    .get(sessionId) as { cash_refunds: number };

  const cashSalesIdr = payMap.get('cash') ?? 0;
  const cashRefundsIdr = refundCashRow.cash_refunds ?? 0;
  const { expectedCashIdr } = computeShiftCashSummary({
    openingCashIdr,
    cashSalesIdr,
    cashRefundsIdr,
  });

  return {
    totalTransactions: countsRow.completed_cnt,
    voidedTransactions: countsRow.voided_cnt,
    refundedTransactions: countsRow.refunded_cnt,
    grossSalesIdr: countsRow.gross_sales_idr,
    cashSalesIdr,
    cashRefundsIdr,
    qrisSalesIdr: payMap.get('qris') ?? 0,
    transferSalesIdr: payMap.get('transfer') ?? 0,
    cardSalesIdr: payMap.get('card') ?? 0,
    otherSalesIdr: payMap.get('other') ?? 0,
    expectedCashIdr,
  };
}

function formatCashSessionRow(db: DatabaseSync, row: {
  id: number;
  session_code: string;
  user_id: number;
  user_name: string;
  status: 'open' | 'closed';
  opening_cash_idr: number;
  expected_cash_idr: number | null;
  actual_cash_idr: number | null;
  discrepancy_idr: number | null;
  discrepancy_reason: string;
  notes: string;
  opened_at: string;
  closed_by_name: string | null;
  closed_at: string | null;
}): CashSessionItem {
  const summary = computeSessionSummary(db, row.id, row.opening_cash_idr);
  return {
    id: row.id,
    sessionCode: row.session_code,
    userId: row.user_id,
    userName: row.user_name,
    status: row.status,
    openingCashIdr: row.opening_cash_idr,
    expectedCashIdr: row.status === 'closed' ? row.expected_cash_idr : summary.expectedCashIdr,
    actualCashIdr: row.actual_cash_idr,
    discrepancyIdr: row.discrepancy_idr,
    discrepancyReason: row.discrepancy_reason,
    notes: row.notes,
    openedAt: row.opened_at,
    closedByName: row.closed_by_name,
    closedAt: row.closed_at,
    summary,
  };
}

function loadSaleById(db: DatabaseSync, saleId: number): SaleTransactionItem | null {
  const sale = db
    .prepare(
      `SELECT s.*, cs.session_code, cs.status AS session_status
       FROM sales s
       INNER JOIN cash_sessions cs ON cs.id = s.cash_session_id
       WHERE s.id = ?`,
    )
    .get(saleId) as
    | {
        id: number;
        receipt_number: string;
        cash_session_id: number;
        session_code: string;
        session_status: 'open' | 'closed';
        cashier_id: number;
        cashier_name: string;
        customer_name?: string;
        status: 'completed' | 'voided' | 'refunded';
        subtotal_idr: number;
        discount_idr: number;
        tax_enabled: number;
        tax_rate_percent: number;
        tax_idr: number;
        service_charge_enabled: number;
        service_charge_rate_percent: number;
        service_charge_idr: number;
        total_idr: number;
        notes: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!sale) return null;

  const itemRows = db
    .prepare(
      `SELECT id, sale_id, product_id, product_name, product_sku, variant_id, variant_name,
              quantity, unit_price_idr, modifier_total_idr, line_total_idr, recipe_version_id,
              modifiers_json, notes
       FROM sale_items
       WHERE sale_id = ?
       ORDER BY id ASC`,
    )
    .all(saleId) as Array<{
    id: number;
    sale_id: number;
    product_id: number;
    product_name: string;
    product_sku: string;
    variant_id: number | null;
    variant_name: string | null;
    quantity: number;
    unit_price_idr: number;
    modifier_total_idr: number;
    line_total_idr: number;
    recipe_version_id: number | null;
    modifiers_json: string;
    notes: string;
  }>;

  const paymentRows = db
    .prepare(
      `SELECT p.id, p.sale_id, p.method, p.cash_account_id,
              ca.code AS cash_account_code, ca.name AS cash_account_name,
              p.amount_idr, p.cash_received_idr, p.change_idr, p.reference_code, p.paid_at
       FROM payments p
       LEFT JOIN cash_accounts ca ON ca.id = p.cash_account_id
       WHERE p.sale_id = ?
       ORDER BY p.id ASC`,
    )
    .all(saleId) as Array<{
    id: number;
    sale_id: number;
    method: PaymentMethod;
    cash_account_id: number | null;
    cash_account_code: string | null;
    cash_account_name: string | null;
    amount_idr: number;
    cash_received_idr: number | null;
    change_idr: number;
    reference_code: string;
    paid_at: string;
  }>;

  const refundRows = db
    .prepare(
      `SELECT r.id, r.sale_id, r.refund_cash_session_id, r.refund_type, r.amount_idr, r.method,
              r.cash_account_id, ca.code AS cash_account_code, ca.name AS cash_account_name,
              r.reason, r.authorized_by_name, r.created_at
       FROM refunds r
       LEFT JOIN cash_accounts ca ON ca.id = r.cash_account_id
       WHERE r.sale_id = ?
       ORDER BY r.id ASC`,
    )
    .all(saleId) as Array<{
    id: number;
    sale_id: number;
    refund_cash_session_id: number | null;
    refund_type: 'void' | 'refund';
    amount_idr: number;
    method: PaymentMethod;
    cash_account_id: number | null;
    cash_account_code: string | null;
    cash_account_name: string | null;
    reason: string;
    authorized_by_name: string;
    created_at: string;
  }>;

  return {
    id: sale.id,
    receiptNumber: sale.receipt_number,
    cashSessionId: sale.cash_session_id,
    sessionCode: sale.session_code,
    sessionStatus: sale.session_status,
    cashierId: sale.cashier_id,
    cashierName: sale.cashier_name,
    customerName: sale.customer_name ?? '',
    status: sale.status,
    subtotalIdr: sale.subtotal_idr,
    discountIdr: sale.discount_idr,
    taxEnabled: sale.tax_enabled === 1,
    taxRatePercent: sale.tax_rate_percent,
    taxIdr: sale.tax_idr,
    serviceChargeEnabled: sale.service_charge_enabled === 1,
    serviceChargeRatePercent: sale.service_charge_rate_percent,
    serviceChargeIdr: sale.service_charge_idr,
    totalIdr: sale.total_idr,
    notes: sale.notes,
    createdAt: sale.created_at,
    updatedAt: sale.updated_at,
    items: itemRows.map((i) => {
      let modifiers: Array<{ id: number; name: string; groupName: string; priceDeltaIdr: number }> = [];
      try {
        const parsed = JSON.parse(i.modifiers_json);
        if (Array.isArray(parsed)) modifiers = parsed;
      } catch {
        modifiers = [];
      }
      return {
        id: i.id,
        saleId: i.sale_id,
        productId: i.product_id,
        productName: i.product_name,
        productSku: i.product_sku,
        variantId: i.variant_id,
        variantName: i.variant_name,
        quantity: i.quantity,
        unitPriceIdr: i.unit_price_idr,
        modifierTotalIdr: i.modifier_total_idr,
        lineTotalIdr: i.line_total_idr,
        recipeVersionId: i.recipe_version_id,
        modifiers,
        notes: i.notes,
      };
    }),
    payments: paymentRows.map((p) => ({
      id: p.id,
      saleId: p.sale_id,
      method: p.method,
      cashAccountId: p.cash_account_id,
      cashAccountCode: p.cash_account_code,
      cashAccountName: p.cash_account_name,
      amountIdr: p.amount_idr,
      cashReceivedIdr: p.cash_received_idr,
      changeIdr: p.change_idr,
      referenceCode: p.reference_code,
      paidAt: p.paid_at,
    })),
    refunds: refundRows.map((r) => ({
      id: r.id,
      saleId: r.sale_id,
      refundCashSessionId: r.refund_cash_session_id,
      refundType: r.refund_type,
      amountIdr: r.amount_idr,
      method: r.method,
      cashAccountId: r.cash_account_id,
      cashAccountCode: r.cash_account_code,
      cashAccountName: r.cash_account_name,
      reason: r.reason,
      authorizedByName: r.authorized_by_name,
      createdAt: r.created_at,
    })),
  };
}

// --- POS CATALOG ---
posRouter.get('/catalog', requirePermission('pos.access'), (_req, res) => {
  try {
    const db = getDb();
    promoteDueScheduledRecipeVersions(db);
    const settings = getPosSettings(db);

    const categories = db
      .prepare(
        `SELECT id, name, sort_order
         FROM categories
         WHERE is_active = 1
         ORDER BY sort_order ASC, name ASC`,
      )
      .all() as Array<{ id: number; name: string; sort_order: number }>;

    const productRows = db
      .prepare(
        `SELECT p.id, p.category_id, c.name AS category_name, p.sku, p.name, p.description,
                p.selling_price_idr, p.has_variants
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.is_archived = 0 AND p.is_available = 1 AND c.is_active = 1
         ORDER BY c.sort_order ASC, p.name ASC`,
      )
      .all() as Array<{
      id: number;
      category_id: number;
      category_name: string;
      sku: string;
      name: string;
      description: string;
      selling_price_idr: number;
      has_variants: number;
    }>;

    const variantRows = db
      .prepare(
        `SELECT id, product_id, sku, name, price_idr
         FROM product_variants
         WHERE is_archived = 0 AND is_available = 1
         ORDER BY price_idr ASC, name ASC`,
      )
      .all() as Array<{
      id: number;
      product_id: number;
      sku: string;
      name: string;
      price_idr: number;
    }>;

    const modifierLinks = db
      .prepare(
        `SELECT pm.product_id, m.id, m.name, m.group_name, m.price_delta_idr
         FROM product_modifiers pm
         INNER JOIN modifiers m ON m.id = pm.modifier_id
         WHERE m.is_archived = 0 AND m.is_available = 1
         ORDER BY m.group_name ASC, m.name ASC`,
      )
      .all() as Array<{
      product_id: number;
      id: number;
      name: string;
      group_name: string;
      price_delta_idr: number;
    }>;

    const activeRecipeProductIds = new Set(
      (
        db
          .prepare(
            `SELECT DISTINCT r.product_id
             FROM recipes r
             INNER JOIN recipe_versions rv ON rv.recipe_id = r.id
             WHERE r.is_active = 1 AND rv.status = 'active'`,
          )
          .all() as Array<{ product_id: number }>
      ).map((r) => r.product_id),
    );

    const variantsByProduct = new Map<
      number,
      Array<{ id: number; productId: number; sku: string; name: string; priceIdr: number }>
    >();
    for (const v of variantRows) {
      const list = variantsByProduct.get(v.product_id) ?? [];
      list.push({
        id: v.id,
        productId: v.product_id,
        sku: v.sku,
        name: v.name,
        priceIdr: v.price_idr,
      });
      variantsByProduct.set(v.product_id, list);
    }

    const modifiersByProduct = new Map<
      number,
      Array<{ id: number; name: string; groupName: string; priceDeltaIdr: number }>
    >();
    for (const ml of modifierLinks) {
      const list = modifiersByProduct.get(ml.product_id) ?? [];
      list.push({
        id: ml.id,
        name: ml.name,
        groupName: ml.group_name,
        priceDeltaIdr: ml.price_delta_idr,
      });
      modifiersByProduct.set(ml.product_id, list);
    }

    const cashAccountRows = db
      .prepare(
        `SELECT ca.id, ca.code, ca.name, ca.account_type, a.code AS coa_code, ca.is_default
         FROM cash_accounts ca
         INNER JOIN accounts a ON a.id = ca.coa_account_id
         WHERE ca.is_active = 1 AND a.is_active = 1
         ORDER BY ca.is_default DESC, a.code ASC, ca.id ASC`,
      )
      .all() as Array<{
      id: number;
      code: string;
      name: string;
      account_type: 'cash' | 'bank' | 'ewallet';
      coa_code: string;
      is_default: number;
    }>;

    res.json({
      settings,
      cashAccounts: cashAccountRows.map((c) => ({
        id: c.id,
        code: c.code,
        name: c.name,
        accountType: c.account_type,
        coaCode: c.coa_code,
        isDefault: c.is_default === 1,
      })),
      categories: categories.map((c) => ({ id: c.id, name: c.name, sortOrder: c.sort_order })),
      products: productRows
        .map((p) => {
          const variants = variantsByProduct.get(p.id) ?? [];
          return {
            id: p.id,
            categoryId: p.category_id,
            categoryName: p.category_name,
            sku: p.sku,
            name: p.name,
            description: p.description,
            sellingPriceIdr: p.selling_price_idr,
            hasVariants: p.has_variants === 1,
            variants,
            modifiers: modifiersByProduct.get(p.id) ?? [],
            hasActiveRecipe: activeRecipeProductIds.has(p.id),
          };
        })
        // Hide products marked hasVariants=true that currently have 0 available variants
        .filter((p) => !p.hasVariants || p.variants.length > 0),
    });
  } catch (error) {
    console.error('POS catalog load failed:', error);
    res.status(500).json({ error: 'Gagal memuat katalog POS.' });
  }
});

// --- CASHIER SHIFTS ---
posRouter.get('/shifts/current', requireAnyPermission(['pos.access', 'pos.shift']), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;

    const row = db
      .prepare(
        `SELECT * FROM cash_sessions
         WHERE user_id = ? AND status = 'open'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(actor.id) as
      | {
          id: number;
          session_code: string;
          user_id: number;
          user_name: string;
          status: 'open' | 'closed';
          opening_cash_idr: number;
          expected_cash_idr: number | null;
          actual_cash_idr: number | null;
          discrepancy_idr: number | null;
          discrepancy_reason: string;
          notes: string;
          opened_at: string;
          closed_by_name: string | null;
          closed_at: string | null;
        }
      | undefined;

    res.json({
      shift: row ? formatCashSessionRow(db, row) : null,
    });
  } catch (error) {
    console.error('Get current shift failed:', error);
    res.status(500).json({ error: 'Gagal memuat status shift kasir.' });
  }
});

posRouter.get('/shifts', requireAnyPermission(['pos.shift', 'dashboard.full', 'users.view', 'pos.refund', 'reports.financial']), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;
    const canSeeAllShifts =
      actor.permissions.includes('dashboard.full') ||
      actor.permissions.includes('users.view') ||
      actor.permissions.includes('pos.refund') ||
      actor.permissions.includes('reports.financial');

    const rows = (canSeeAllShifts
      ? db.prepare(`SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 50`).all()
      : db.prepare(`SELECT * FROM cash_sessions WHERE user_id = ? ORDER BY id DESC LIMIT 50`).all(actor.id)) as Array<{
      id: number;
      session_code: string;
      user_id: number;
      user_name: string;
      status: 'open' | 'closed';
      opening_cash_idr: number;
      expected_cash_idr: number | null;
      actual_cash_idr: number | null;
      discrepancy_idr: number | null;
      discrepancy_reason: string;
      notes: string;
      opened_at: string;
      closed_by_name: string | null;
      closed_at: string | null;
    }>;

    res.json({
      shifts: rows.map((r) => formatCashSessionRow(db, r)),
    });
  } catch (error) {
    console.error('List shifts failed:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat shift kasir.' });
  }
});

posRouter.post('/shifts/open', requirePermission('pos.shift'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { openingCashIdr, notes } = req.body ?? {};
    const cashCheck = validateNonNegativeInteger(openingCashIdr, 'Kas awal');
    if (!cashCheck.ok) {
      res.status(400).json({ error: cashCheck.error });
      return;
    }
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan buka shift', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    const db = getDb();
    const now = new Date().toISOString();
    const shift = withTransaction(db, () => {
      const existingOpen = db
        .prepare(`SELECT id, session_code FROM cash_sessions WHERE user_id = ? AND status = 'open'`)
        .get(actor.id) as { id: number; session_code: string } | undefined;

      if (existingOpen) {
        throw Object.assign(
          new Error(`Anda masih memiliki shift aktif (${existingOpen.session_code}). Tutup shift tersebut terlebih dahulu.`),
          { statusCode: 409 },
        );
      }

      const sessionCode = generateDailyCode(db, 'cash_sessions', 'session_code', 'SHF');
      const info = db
        .prepare(
          `INSERT INTO cash_sessions (session_code, user_id, user_name, status, opening_cash_idr, notes, opened_at)
           VALUES (?, ?, ?, 'open', ?, ?, ?)`,
        )
        .run(sessionCode, actor.id, actor.fullName, cashCheck.value, notesCheck.value, now);

      const newId = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'SHIFT_OPENED',
        entityType: 'cash_session',
        entityId: newId,
        summary: `Membuka shift kasir ${sessionCode} dengan kas awal Rp${cashCheck.value.toLocaleString('id-ID')}`,
        after: { sessionCode, openingCashIdr: cashCheck.value, notes: notesCheck.value },
      });

      const createdRow = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(newId) as {
        id: number;
        session_code: string;
        user_id: number;
        user_name: string;
        status: 'open' | 'closed';
        opening_cash_idr: number;
        expected_cash_idr: number | null;
        actual_cash_idr: number | null;
        discrepancy_idr: number | null;
        discrepancy_reason: string;
        notes: string;
        opened_at: string;
        closed_by_name: string | null;
        closed_at: string | null;
      };
      return formatCashSessionRow(db, createdRow);
    });

    res.status(201).json({ shift, message: `Shift ${shift.sessionCode} berhasil dibuka.` });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : '';
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : errMsg.includes('UNIQUE constraint failed')
          ? 409
          : 500;
    if (statusCode === 500) {
      console.error('Open shift failed:', error);
      res.status(500).json({ error: 'Gagal membuka shift kasir.' });
      return;
    }
    res.status(statusCode).json({
      error: errMsg.includes('UNIQUE constraint failed')
        ? 'Anda masih memiliki shift aktif. Tutup shift tersebut terlebih dahulu.'
        : errMsg || 'Gagal membuka shift kasir.',
    });
  }
});

posRouter.post('/shifts/:id/close', requirePermission('pos.shift'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const shiftId = Number(req.params['id']);
    if (!Number.isInteger(shiftId) || shiftId <= 0) {
      res.status(400).json({ error: 'ID shift tidak valid.' });
      return;
    }

    const { actualCashIdr, discrepancyReason, notes } = req.body ?? {};
    const actualCheck = validateNonNegativeInteger(actualCashIdr, 'Kas fisik aktual');
    if (!actualCheck.ok) {
      res.status(400).json({ error: actualCheck.error });
      return;
    }

    const reasonCheck = validateTextMaxLength(discrepancyReason ?? '', 'Alasan selisih kas', 300);
    if (!reasonCheck.ok) {
      res.status(400).json({ error: reasonCheck.error });
      return;
    }
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan tutup shift', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    const db = getDb();
    const canOverrideClose =
      actor.permissions.includes('users.manage') ||
      actor.permissions.includes('pos.refund');

    const closedShift = withTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(shiftId) as
        | {
            id: number;
            session_code: string;
            user_id: number;
            user_name: string;
            status: 'open' | 'closed';
            opening_cash_idr: number;
            notes: string;
          }
        | undefined;

      if (!existing) {
        throw Object.assign(new Error('Shift kasir tidak ditemukan.'), { statusCode: 404 });
      }
      if (existing.status !== 'open') {
        throw Object.assign(new Error('Shift kasir ini sudah ditutup sebelumnya.'), { statusCode: 409 });
      }
      if (existing.user_id !== actor.id && !canOverrideClose) {
        throw Object.assign(new Error('Anda tidak memiliki izin menutup shift kasir milik pengguna lain.'), {
          statusCode: 403,
        });
      }

      const summary = computeSessionSummary(db, existing.id, existing.opening_cash_idr);
      const { expectedCashIdr, discrepancyIdr } = computeShiftCashSummary({
        openingCashIdr: existing.opening_cash_idr,
        cashSalesIdr: summary.cashSalesIdr,
        cashRefundsIdr: summary.cashRefundsIdr,
        actualCashIdr: actualCheck.value,
      });

      const finalDiscrepancy = discrepancyIdr ?? 0;
      if (finalDiscrepancy !== 0 && reasonCheck.value.length < 3) {
        throw Object.assign(
          new Error('Terdapat selisih kas antara ekspektasi dan kas fisik. Wajib mengisi alasan selisih minimal 3 karakter.'),
          { statusCode: 400 },
        );
      }

      const now = new Date().toISOString();
      const mergedNotes = notesCheck.value || existing.notes;
      db.prepare(
        `UPDATE cash_sessions
         SET status = 'closed',
             expected_cash_idr = ?,
             actual_cash_idr = ?,
             discrepancy_idr = ?,
             discrepancy_reason = ?,
             notes = ?,
             closed_by = ?,
             closed_by_name = ?,
             closed_at = ?
         WHERE id = ?`,
      ).run(
        expectedCashIdr,
        actualCheck.value,
        finalDiscrepancy,
        reasonCheck.value,
        mergedNotes,
        actor.id,
        actor.fullName,
        now,
        existing.id,
      );

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: finalDiscrepancy !== 0 ? 'SHIFT_CLOSED_WITH_DISCREPANCY' : 'SHIFT_CLOSED',
        entityType: 'cash_session',
        entityId: existing.id,
        summary:
          finalDiscrepancy !== 0
            ? `Menutup shift ${existing.session_code} dengan selisih Rp${finalDiscrepancy.toLocaleString('id-ID')} (${reasonCheck.value})`
            : `Menutup shift ${existing.session_code} · Kas fisik sesuai ekspektasi Rp${expectedCashIdr.toLocaleString('id-ID')}`,
        before: { status: 'open', openingCashIdr: existing.opening_cash_idr },
        after: {
          status: 'closed',
          expectedCashIdr,
          actualCashIdr: actualCheck.value,
          discrepancyIdr: finalDiscrepancy,
          discrepancyReason: reasonCheck.value,
          summary,
        },
      });

      const updatedRow = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(existing.id) as {
        id: number;
        session_code: string;
        user_id: number;
        user_name: string;
        status: 'open' | 'closed';
        opening_cash_idr: number;
        expected_cash_idr: number | null;
        actual_cash_idr: number | null;
        discrepancy_idr: number | null;
        discrepancy_reason: string;
        notes: string;
        opened_at: string;
        closed_by_name: string | null;
        closed_at: string | null;
      };
      return formatCashSessionRow(db, updatedRow);
    });

    res.json({ shift: closedShift, message: `Shift ${closedShift.sessionCode} berhasil ditutup.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Close shift failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal menutup shift kasir.',
    });
  }
});

// --- SALES LIST & RECEIPTS ---
posRouter.get('/sales', requireAnyPermission(['pos.access', 'dashboard.full', 'users.view', 'pos.refund', 'reports.financial']), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;
    const canSeeAllSales =
      actor.permissions.includes('dashboard.full') ||
      actor.permissions.includes('users.view') ||
      actor.permissions.includes('pos.refund') ||
      actor.permissions.includes('reports.financial');
    const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'].trim() : 'all';
    const methodFilter = typeof req.query['method'] === 'string' ? req.query['method'].trim() : 'all';
    const sessionIdParam = Number(req.query['sessionId'] ?? 0);
    const page = Math.max(1, Number.parseInt(String(req.query['page'] ?? '1'), 10) || 1);
    const pageSize = Math.min(50, Math.max(1, Number.parseInt(String(req.query['pageSize'] ?? '15'), 10) || 15));

    const whereClauses: string[] = [];
    const params: Array<string | number> = [];

    if (!canSeeAllSales) {
      whereClauses.push('s.cashier_id = ?');
      params.push(actor.id);
    }
    if (search) {
      whereClauses.push(`(LOWER(s.receipt_number) LIKE ? OR LOWER(s.cashier_name) LIKE ? OR LOWER(s.customer_name) LIKE ?)`);
      const likeTerm = `%${search}%`;
      params.push(likeTerm, likeTerm, likeTerm);
    }
    if (statusFilter === 'completed' || statusFilter === 'voided' || statusFilter === 'refunded') {
      whereClauses.push(`s.status = ?`);
      params.push(statusFilter);
    }
    if (Number.isInteger(sessionIdParam) && sessionIdParam > 0) {
      whereClauses.push(`s.cash_session_id = ?`);
      params.push(sessionIdParam);
    }
    if (ALLOWED_PAYMENT_METHODS.has(methodFilter as PaymentMethod)) {
      whereClauses.push(`EXISTS (SELECT 1 FROM payments p WHERE p.sale_id = s.id AND p.method = ?)`);
      params.push(methodFilter);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const totalCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM sales s ${whereSql}`).get(...params) as { cnt: number }
    ).cnt;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const idRows = db
      .prepare(`SELECT s.id FROM sales s ${whereSql} ORDER BY s.id DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, offset) as Array<{ id: number }>;

    const sales = idRows
      .map((r) => loadSaleById(db, r.id))
      .filter((s): s is SaleTransactionItem => s !== null);

    res.json({
      sales,
      totalCount,
      page: safePage,
      pageSize,
      totalPages,
    });
  } catch (error) {
    console.error('List sales failed:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat transaksi penjualan.' });
  }
});

posRouter.get('/sales/:id', requireAnyPermission(['pos.access', 'dashboard.full', 'users.view', 'pos.refund', 'reports.financial']), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const canSeeAllSales =
      actor.permissions.includes('dashboard.full') ||
      actor.permissions.includes('users.view') ||
      actor.permissions.includes('pos.refund') ||
      actor.permissions.includes('reports.financial');
    const saleId = Number(req.params['id']);
    if (!Number.isInteger(saleId) || saleId <= 0) {
      res.status(400).json({ error: 'ID transaksi tidak valid.' });
      return;
    }
    const db = getDb();
    const sale = loadSaleById(db, saleId);
    if (!sale) {
      res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
      return;
    }
    if (!canSeeAllSales && sale.cashierId !== actor.id) {
      res.status(403).json({ error: 'Anda tidak memiliki izin melihat detail transaksi kasir lain.' });
      return;
    }
    res.json({ sale });
  } catch (error) {
    console.error('Get sale failed:', error);
    res.status(500).json({ error: 'Gagal memuat detail transaksi.' });
  }
});

// --- ATOMIC POS CHECKOUT ---
posRouter.post('/sales', requirePermission('pos.access'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const {
      clientRequestId,
      cashSessionId,
      items,
      discountIdr,
      paymentMethod,
      cashAccountId,
      cashReceivedIdr,
      referenceCode,
      customerName,
      notes,
    } = req.body ?? {};

    if (typeof clientRequestId !== 'string' || clientRequestId.trim().length < 6 || clientRequestId.trim().length > 80) {
      res.status(400).json({ error: 'Identitas permintaan transaksi (clientRequestId) tidak valid.' });
      return;
    }
    const reqKey = clientRequestId.trim();

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Keranjang transaksi masih kosong.' });
      return;
    }
    if (items.length > 100) {
      res.status(400).json({ error: 'Jumlah baris item per transaksi melebihi batas maksimal 100 baris.' });
      return;
    }

    const discountCheck = validateNonNegativeInteger(discountIdr ?? 0, 'Diskon transaksi');
    if (!discountCheck.ok) {
      res.status(400).json({ error: discountCheck.error });
      return;
    }

    if (!ALLOWED_PAYMENT_METHODS.has(paymentMethod)) {
      res.status(400).json({ error: 'Metode pembayaran tidak valid.' });
      return;
    }
    const method: PaymentMethod = paymentMethod;

    const refCheck = validateTextMaxLength(referenceCode ?? '', 'Kode referensi pembayaran', 80);
    if (!refCheck.ok) {
      res.status(400).json({ error: refCheck.error });
      return;
    }
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan pesanan', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }
    const customerCheck = validateTextMaxLength(customerName ?? '', 'Nama customer', 100);
    if (!customerCheck.ok) {
      res.status(400).json({ error: customerCheck.error });
      return;
    }

    const db = getDb();
    const result = withTransaction(db, () => {
      // 1. Idempotency guard against accidental double-submit / retry (scoped to acting cashier)
      const duplicateSale = db
        .prepare('SELECT id, cashier_id FROM sales WHERE client_request_id = ?')
        .get(reqKey) as { id: number; cashier_id: number } | undefined;
      if (duplicateSale) {
        if (duplicateSale.cashier_id !== actor.id) {
          throw Object.assign(new Error('ID permintaan transaksi sudah digunakan. Silakan ulangi checkout.'), {
            statusCode: 409,
          });
        }
        const existing = loadSaleById(db, duplicateSale.id)!;
        return { sale: existing, duplicatePrevented: true };
      }

      // 2. Verify active open shift for this cashier
      let shiftRow:
        | { id: number; session_code: string; user_id: number; status: string }
        | undefined;

      if (typeof cashSessionId === 'number' && Number.isInteger(cashSessionId) && cashSessionId > 0) {
        shiftRow = db
          .prepare('SELECT id, session_code, user_id, status FROM cash_sessions WHERE id = ?')
          .get(cashSessionId) as typeof shiftRow;
        if (!shiftRow || shiftRow.status !== 'open' || shiftRow.user_id !== actor.id) {
          throw Object.assign(new Error('Shift kasir yang dipilih tidak aktif atau bukan milik kasir bertugas.'), {
            statusCode: 400,
          });
        }
      } else {
        shiftRow = db
          .prepare(`SELECT id, session_code, user_id, status FROM cash_sessions WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`)
          .get(actor.id) as typeof shiftRow;
        if (!shiftRow) {
          throw Object.assign(new Error('Buka shift kasir terlebih dahulu sebelum memproses transaksi penjualan.'), {
            statusCode: 400,
          });
        }
      }

      // 3. Promote any due scheduled recipe versions atomically inside this transaction
      const now = new Date().toISOString();
      promoteDueScheduledRecipeVersions(db, now, true);
      const settings = getPosSettings(db);

      // 4. Resolve authoritative product/variant/modifier & active recipe lines
      const resolvedLines: Array<{
        productId: number;
        productName: string;
        productSku: string;
        variantId: number | null;
        variantName: string | null;
        quantity: number;
        unitPriceIdr: number;
        modifierTotalIdr: number;
        lineTotalIdr: number;
        recipeVersionId: number | null;
        hppUnitMilliIdr: number;
        hppTotalMilliIdr: number;
        modifiers: Array<{ id: number; name: string; groupName: string; priceDeltaIdr: number }>;
        notes: string;
        recipeItems: Array<{
          ingredientId: number;
          ingredientName: string;
          baseUnitCode: string;
          quantityInBaseUnit: number;
          avgCostMilliIdr: number;
        }>;
      }> = [];

      const selectProduct = db.prepare(
        `SELECT p.id, p.sku, p.name, p.selling_price_idr, p.is_available, p.is_archived, p.has_variants, c.is_active AS category_active
         FROM products p
         INNER JOIN categories c ON c.id = p.category_id
         WHERE p.id = ?`,
      );
      const selectVariant = db.prepare(
        `SELECT id, product_id, sku, name, price_idr, is_available, is_archived
         FROM product_variants
         WHERE id = ? AND product_id = ?`,
      );
      const selectProductModifier = db.prepare(
        `SELECT m.id, m.name, m.group_name, m.price_delta_idr, m.is_available, m.is_archived
         FROM product_modifiers pm
         INNER JOIN modifiers m ON m.id = pm.modifier_id
         WHERE pm.product_id = ? AND pm.modifier_id = ?`,
      );
      const selectActiveRecipeVersion = db.prepare(
        `SELECT rv.id
         FROM recipes r
         INNER JOIN recipe_versions rv ON rv.recipe_id = r.id
         WHERE r.product_id = ? AND COALESCE(r.variant_id, 0) = ? AND r.is_active = 1 AND rv.status = 'active'
         LIMIT 1`,
      );
      const selectRecipeItems = db.prepare(
        `SELECT ri.ingredient_id, i.name AS ingredient_name, u.code AS base_unit_code,
                ri.quantity_in_base_unit, i.avg_cost_milli_idr
         FROM recipe_items ri
         INNER JOIN ingredients i ON i.id = ri.ingredient_id
         INNER JOIN units u ON u.id = i.base_unit_id
         WHERE ri.recipe_version_id = ?`,
      );

      for (const rawItem of items) {
        const productId = Number(rawItem?.productId);
        const qty = Number(rawItem?.quantity);
        const variantId =
          rawItem?.variantId === null || rawItem?.variantId === undefined || rawItem?.variantId === ''
            ? null
            : Number(rawItem.variantId);
        const rawModifierIds = Array.isArray(rawItem?.modifierIds) ? rawItem.modifierIds : [];
        const lineNotesCheck = validateTextMaxLength(rawItem?.notes ?? '', 'Catatan item', 200);
        if (!lineNotesCheck.ok) {
          throw Object.assign(new Error(lineNotesCheck.error), { statusCode: 400 });
        }

        if (!Number.isInteger(productId) || productId <= 0) {
          throw Object.assign(new Error('Item keranjang memiliki ID produk yang tidak valid.'), { statusCode: 400 });
        }
        if (!Number.isInteger(qty) || qty <= 0 || qty > 1000) {
          throw Object.assign(new Error('Kuantitas item harus berupa bilangan bulat antara 1 dan 1.000.'), {
            statusCode: 400,
          });
        }

        const product = selectProduct.get(productId) as
          | {
              id: number;
              sku: string;
              name: string;
              selling_price_idr: number;
              is_available: number;
              is_archived: number;
              has_variants: number;
              category_active: number;
            }
          | undefined;

        if (!product || product.is_archived === 1 || product.is_available === 0 || product.category_active === 0) {
          throw Object.assign(
            new Error(`Produk ${product?.name ? `"${product.name}"` : ''} sudah tidak aktif atau tidak tersedia di POS.`),
            { statusCode: 400 },
          );
        }

        let unitPriceIdr = product.selling_price_idr;
        let variantName: string | null = null;
        let effectiveSku = product.sku;

        if (product.has_variants === 1 && !variantId) {
          throw Object.assign(new Error(`Produk "${product.name}" memerlukan pilihan varian terlebih dahulu.`), {
            statusCode: 400,
          });
        }

        if (variantId !== null) {
          const variant = selectVariant.get(variantId, product.id) as
            | {
                id: number;
                product_id: number;
                sku: string;
                name: string;
                price_idr: number;
                is_available: number;
                is_archived: number;
              }
            | undefined;
          if (!variant || variant.is_archived === 1 || variant.is_available === 0) {
            throw Object.assign(new Error(`Varian produk "${product.name}" tidak tersedia.`), { statusCode: 400 });
          }
          unitPriceIdr = variant.price_idr;
          variantName = variant.name;
          effectiveSku = variant.sku;
        }

        const uniqueModifierIds: number[] = Array.from(
          new Set<number>(
            (rawModifierIds as unknown[])
              .map((m) => Number(m))
              .filter((m) => Number.isInteger(m) && m > 0),
          ),
        );
        const modifiers: Array<{ id: number; name: string; groupName: string; priceDeltaIdr: number }> = [];
        let modifierTotalIdr = 0;

        for (const modId of uniqueModifierIds) {
          const mod = selectProductModifier.get(product.id, modId) as
            | {
                id: number;
                name: string;
                group_name: string;
                price_delta_idr: number;
                is_available: number;
                is_archived: number;
              }
            | undefined;
          if (!mod || mod.is_archived === 1 || mod.is_available === 0) {
            throw Object.assign(new Error(`Modifier pada produk "${product.name}" tidak tersedia.`), { statusCode: 400 });
          }
          modifiers.push({
            id: mod.id,
            name: mod.name,
            groupName: mod.group_name,
            priceDeltaIdr: mod.price_delta_idr,
          });
          modifierTotalIdr += mod.price_delta_idr;
        }

        // Look up variant-specific active recipe first; fall back to product-level default recipe if none
        let recipeRow = (variantId
          ? selectActiveRecipeVersion.get(product.id, variantId)
          : undefined) as { id: number } | undefined;
        if (!recipeRow) {
          recipeRow = selectActiveRecipeVersion.get(product.id, 0) as { id: number } | undefined;
        }

        const recipeVersionId = recipeRow?.id ?? null;
        const recipeItemsRaw = recipeVersionId
          ? (selectRecipeItems.all(recipeVersionId) as Array<{
              ingredient_id: number;
              ingredient_name: string;
              base_unit_code: string;
              quantity_in_base_unit: number;
              avg_cost_milli_idr: number;
            }>)
          : [];

        const recipeItems = recipeItemsRaw.map((ri) => ({
          ingredientId: ri.ingredient_id,
          ingredientName: ri.ingredient_name,
          baseUnitCode: ri.base_unit_code,
          quantityInBaseUnit: ri.quantity_in_base_unit,
          avgCostMilliIdr: ri.avg_cost_milli_idr,
        }));

        let hppUnitMilliIdr = 0;
        for (const ri of recipeItems) {
          hppUnitMilliIdr += computeLineCostMilliIdr(ri.quantityInBaseUnit, ri.avgCostMilliIdr);
        }

        resolvedLines.push({
          productId: product.id,
          productName: product.name,
          productSku: effectiveSku,
          variantId,
          variantName,
          quantity: qty,
          unitPriceIdr,
          modifierTotalIdr,
          lineTotalIdr: (unitPriceIdr + modifierTotalIdr) * qty,
          recipeVersionId,
          hppUnitMilliIdr,
          hppTotalMilliIdr: hppUnitMilliIdr * qty,
          modifiers,
          notes: lineNotesCheck.value,
          recipeItems,
        });
      }

      // 5. Compute totals & validate cash payment
      const rawCashReceived =
        method === 'cash'
          ? cashReceivedIdr !== undefined && cashReceivedIdr !== null && cashReceivedIdr !== ''
            ? Number(cashReceivedIdr)
            : undefined
          : undefined;

      if (method === 'cash' && rawCashReceived !== undefined && (!Number.isInteger(rawCashReceived) || rawCashReceived < 0)) {
        throw Object.assign(new Error('Nominal uang tunai diterima harus berupa bilangan bulat non-negatif.'), {
          statusCode: 400,
        });
      }

      const totals = calculatePosTotals({
        items: resolvedLines,
        discountIdr: discountCheck.value,
        taxEnabled: settings.taxEnabled,
        taxRatePercent: settings.taxRatePercent,
        serviceChargeEnabled: settings.serviceChargeEnabled,
        serviceChargePercent: settings.serviceChargePercent,
        cashReceivedIdr: rawCashReceived,
      });

      const effectiveCashReceived = method === 'cash' ? rawCashReceived ?? totals.totalIdr : null;
      if (method === 'cash' && effectiveCashReceived !== null && effectiveCashReceived < totals.totalIdr) {
        throw Object.assign(
          new Error(
            `Uang tunai diterima (Rp${effectiveCashReceived.toLocaleString('id-ID')}) kurang dari total tagihan (Rp${totals.totalIdr.toLocaleString('id-ID')}).`,
          ),
          { statusCode: 400 },
        );
      }

      // 6. Validate ingredient stock availability per business policy
      const ingredientNeeds = aggregateSaleIngredientNeeds(resolvedLines);
      const ingredientStateMap = new Map<
        number,
        { currentStock: number; avgCostMilliIdr: number; name: string; baseUnitCode: string }
      >();

      if (ingredientNeeds.length > 0) {
        const selectIng = db.prepare(
          `SELECT i.id, i.name, i.current_stock, i.avg_cost_milli_idr, u.code AS base_unit_code
           FROM ingredients i
           INNER JOIN units u ON u.id = i.base_unit_id
           WHERE i.id = ?`,
        );
        const stockMap = new Map<number, number>();
        for (const need of ingredientNeeds) {
          const row = selectIng.get(need.ingredientId) as
            | {
                id: number;
                name: string;
                current_stock: number;
                avg_cost_milli_idr: number;
                base_unit_code: string;
              }
            | undefined;
          if (!row) {
            throw Object.assign(new Error(`Bahan baku "${need.ingredientName}" pada resep tidak ditemukan.`), {
              statusCode: 400,
            });
          }
          stockMap.set(row.id, row.current_stock);
          ingredientStateMap.set(row.id, {
            currentStock: row.current_stock,
            avgCostMilliIdr: row.avg_cost_milli_idr,
            name: row.name,
            baseUnitCode: row.base_unit_code,
          });
        }

        const stockCheck = validateStockAvailability(ingredientNeeds, stockMap, settings.allowNegativeStock);
        if (!stockCheck.ok) {
          const summaryMsg = stockCheck.shortages
            .map(
              (s) =>
                `${s.ingredientName} (butuh ${s.requiredQty} ${s.baseUnitCode}, tersedia ${s.availableQty} ${s.baseUnitCode})`,
            )
            .join('; ');
          throw Object.assign(new Error(`Stok bahan baku tidak mencukupi: ${summaryMsg}.`), { statusCode: 409 });
        }
      }

      // 7. Persist sales, sale_items, payments, and stock_movements atomically
      const receiptNumber = generateDailyCode(db, 'sales', 'receipt_number', 'GV');
      const totalHppMilliIdr = resolvedLines.reduce((acc, l) => acc + l.hppTotalMilliIdr, 0);

      const saleInfo = db
        .prepare(
          `INSERT INTO sales (
             receipt_number, client_request_id, cash_session_id, cashier_id, cashier_name, customer_name,
             status, subtotal_idr, discount_idr, tax_enabled, tax_rate_percent, tax_idr,
             service_charge_enabled, service_charge_rate_percent, service_charge_idr,
             total_idr, total_hpp_milli_idr, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receiptNumber,
          reqKey,
          shiftRow.id,
          actor.id,
          actor.fullName,
          customerCheck.value,
          totals.subtotalIdr,
          totals.discountIdr,
          settings.taxEnabled ? 1 : 0,
          settings.taxRatePercent,
          totals.taxIdr,
          settings.serviceChargeEnabled ? 1 : 0,
          settings.serviceChargePercent,
          totals.serviceChargeIdr,
          totals.totalIdr,
          totalHppMilliIdr,
          notesCheck.value,
          now,
          now,
        );

      const saleId = Number(saleInfo.lastInsertRowid);

      const insertSaleItem = db.prepare(
        `INSERT INTO sale_items (
           sale_id, product_id, product_name, product_sku, variant_id, variant_name,
           quantity, unit_price_idr, modifier_total_idr, line_total_idr,
           recipe_version_id, hpp_unit_milli_idr, hpp_total_milli_idr, modifiers_json, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (const line of resolvedLines) {
        insertSaleItem.run(
          saleId,
          line.productId,
          line.productName,
          line.productSku,
          line.variantId,
          line.variantName,
          line.quantity,
          line.unitPriceIdr,
          line.modifierTotalIdr,
          line.lineTotalIdr,
          line.recipeVersionId,
          line.hppUnitMilliIdr,
          line.hppTotalMilliIdr,
          JSON.stringify(line.modifiers),
          line.notes,
        );
      }

      const requestedCashAccountId =
        cashAccountId === undefined || cashAccountId === null || cashAccountId === ''
          ? null
          : Number(cashAccountId);
      const resolvedCashAcc = resolveCashAccountForPos(db, method, requestedCashAccountId);

      db.prepare(
        `INSERT INTO payments (sale_id, cash_session_id, method, cash_account_id, amount_idr, cash_received_idr, change_idr, reference_code, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        saleId,
        shiftRow.id,
        method,
        resolvedCashAcc.cashAccountId,
        totals.totalIdr,
        effectiveCashReceived,
        method === 'cash' ? totals.changeIdr : 0,
        refCheck.value,
        now,
      );

      const updateIngStock = db.prepare('UPDATE ingredients SET current_stock = ?, updated_at = ? WHERE id = ?');
      const insertMovement = db.prepare(
        `INSERT INTO stock_movements (
           ingredient_id, movement_type, quantity_delta_base, stock_before, stock_after,
           unit_cost_milli_idr, total_cost_milli_idr, reference_type, reference_id, reference_code,
           notes, actor_id, actor_name, created_at
         ) VALUES (?, 'sale_deduction', ?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?)`,
      );

      for (const need of ingredientNeeds) {
        const state = ingredientStateMap.get(need.ingredientId)!;
        const stockBefore = roundQuantity(state.currentStock);
        const stockAfter = roundQuantity(stockBefore - need.requiredBaseQty);
        const delta = roundQuantity(-need.requiredBaseQty);
        const totalCostMilli = computeLineCostMilliIdr(need.requiredBaseQty, state.avgCostMilliIdr);

        updateIngStock.run(stockAfter, now, need.ingredientId);
        insertMovement.run(
          need.ingredientId,
          delta,
          stockBefore,
          stockAfter,
          state.avgCostMilliIdr,
          totalCostMilli,
          String(saleId),
          receiptNumber,
          `Pemakaian resep otomatis transaksi POS ${receiptNumber}`,
          actor.id,
          actor.fullName,
          now,
        );
      }

      postSaleJournal(db, {
        saleId,
        receiptNumber,
        paymentMethod: method,
        cashCoaAccountId: resolvedCashAcc.coaAccountId,
        cashAccountName: resolvedCashAcc.cashAccountName,
        subtotalIdr: totals.subtotalIdr,
        discountIdr: totals.discountIdr,
        taxIdr: totals.taxIdr,
        serviceChargeIdr: totals.serviceChargeIdr,
        totalIdr: totals.totalIdr,
        totalHppMilliIdr,
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        createdAt: now,
      });

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'POS_SALE_CREATED',
        entityType: 'sale',
        entityId: saleId,
        summary: `Menyelesaikan transaksi POS ${receiptNumber}${
          customerCheck.value ? ` a.n. ${customerCheck.value}` : ''
        } (${method.toUpperCase()}) total Rp${totals.totalIdr.toLocaleString('id-ID')}`,
        after: {
          receiptNumber,
          customerName: customerCheck.value || undefined,
          shiftCode: shiftRow.session_code,
          itemCount: resolvedLines.reduce((acc, l) => acc + l.quantity, 0),
          totalIdr: totals.totalIdr,
          paymentMethod: method,
          deductedIngredientsCount: ingredientNeeds.length,
        },
      });

      return { sale: loadSaleById(db, saleId)!, duplicatePrevented: false };
    });

    res.status(result.duplicatePrevented ? 200 : 201).json({
      sale: result.sale,
      duplicatePrevented: result.duplicatePrevented,
      message: result.duplicatePrevented
        ? `Permintaan duplikat dicegah. Menampilkan transaksi ${result.sale.receiptNumber}.`
        : `Transaksi ${result.sale.receiptNumber} berhasil diselesaikan.`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Create POS sale failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal memproses transaksi POS.',
    });
  }
});

// --- VOID & REFUND (Authorized + Reason + Stock Reversal) ---
posRouter.post('/sales/:id/void-refund', requirePermission('pos.refund'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const saleId = Number(req.params['id']);
    if (!Number.isInteger(saleId) || saleId <= 0) {
      res.status(400).json({ error: 'ID transaksi tidak valid.' });
      return;
    }

    const { refundType, reason, method, cashAccountId, restoreStock } = req.body ?? {};
    if (refundType !== 'void' && refundType !== 'refund') {
      res.status(400).json({ error: 'Jenis pembatalan harus void atau refund.' });
      return;
    }

    const reasonCheck = validateTextMaxLength(reason ?? '', 'Alasan pembatalan/refund', 300);
    if (!reasonCheck.ok || reasonCheck.value.length < 3) {
      res.status(400).json({ error: 'Alasan pembatalan/refund wajib diisi minimal 3 karakter.' });
      return;
    }

    const db = getDb();
    const updatedSale = withTransaction(db, () => {
      const existing = loadSaleById(db, saleId);
      if (!existing) {
        throw Object.assign(new Error('Transaksi tidak ditemukan.'), { statusCode: 404 });
      }
      if (existing.status !== 'completed') {
        throw Object.assign(
          new Error(`Transaksi ${existing.receiptNumber} sudah berstatus ${existing.status}.`),
          { statusCode: 409 },
        );
      }

      const origSession = db
        .prepare('SELECT id, status, session_code FROM cash_sessions WHERE id = ?')
        .get(existing.cashSessionId) as { id: number; status: 'open' | 'closed'; session_code: string } | undefined;

      if (refundType === 'void' && origSession?.status === 'closed') {
        throw Object.assign(
          new Error(
            `Transaksi dari shift yang sudah ditutup (${origSession.session_code}) harus diproses sebagai Refund, bukan Void.`,
          ),
          { statusCode: 409 },
        );
      }

      const defaultMethod = existing.payments[0]?.method ?? 'cash';
      const refundMethod: PaymentMethod = ALLOWED_PAYMENT_METHODS.has(method) ? method : defaultMethod;

      let refundCashSessionId: number | null = null;
      if (refundMethod === 'cash') {
        if (origSession?.status === 'open') {
          refundCashSessionId = origSession.id;
        } else {
          const actorOpenShift = db
            .prepare(`SELECT id FROM cash_sessions WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1`)
            .get(actor.id) as { id: number } | undefined;
          if (!actorOpenShift) {
            throw Object.assign(
              new Error(
                'Shift transaksi asal sudah ditutup. Buka shift kasir Anda terlebih dahulu untuk mengeluarkan refund tunai, atau pilih metode pengembalian Transfer/QRIS.',
              ),
              { statusCode: 409 },
            );
          }
          refundCashSessionId = actorOpenShift.id;
        }
      }

      const origPayment = existing.payments[0];
      const requestedRefundCashAccId =
        cashAccountId === undefined || cashAccountId === null || cashAccountId === ''
          ? origPayment && origPayment.method === refundMethod && origPayment.cashAccountId
            ? origPayment.cashAccountId
            : null
          : Number(cashAccountId);
      const resolvedRefundCashAcc = resolveCashAccountForPos(db, refundMethod, requestedRefundCashAccId);

      const shouldRestoreStock = restoreStock !== false;
      const now = new Date().toISOString();
      const nextStatus = refundType === 'void' ? 'voided' : 'refunded';

      db.prepare('UPDATE sales SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, saleId);
      db.prepare(
        `INSERT INTO refunds (sale_id, refund_cash_session_id, refund_type, amount_idr, method, cash_account_id, reason, authorized_by, authorized_by_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        saleId,
        refundCashSessionId,
        refundType,
        existing.totalIdr,
        refundMethod,
        resolvedRefundCashAcc.cashAccountId,
        reasonCheck.value,
        actor.id,
        actor.fullName,
        now,
      );

      let reversedCount = 0;
      let restoredHppMilliIdr = 0;
      if (shouldRestoreStock) {
        const deductedRows = db
          .prepare(
            `SELECT ingredient_id, quantity_delta_base, unit_cost_milli_idr, total_cost_milli_idr
             FROM stock_movements
             WHERE reference_type = 'sale' AND reference_id = ? AND movement_type = 'sale_deduction'`,
          )
          .all(String(saleId)) as Array<{
          ingredient_id: number;
          quantity_delta_base: number;
          unit_cost_milli_idr: number;
          total_cost_milli_idr: number;
        }>;

        const selectIng = db.prepare('SELECT current_stock FROM ingredients WHERE id = ?');
        const updateIng = db.prepare('UPDATE ingredients SET current_stock = ?, updated_at = ? WHERE id = ?');
        const insertRev = db.prepare(
          `INSERT INTO stock_movements (
             ingredient_id, movement_type, quantity_delta_base, stock_before, stock_after,
             unit_cost_milli_idr, total_cost_milli_idr, reference_type, reference_id, reference_code,
             notes, actor_id, actor_name, created_at
           ) VALUES (?, 'sale_reversal', ?, ?, ?, ?, ?, 'sale_refund', ?, ?, ?, ?, ?, ?)`,
        );

        for (const m of deductedRows) {
          const ing = selectIng.get(m.ingredient_id) as { current_stock: number } | undefined;
          if (!ing) continue;
          const restoreQty = roundQuantity(Math.abs(m.quantity_delta_base));
          const stockBefore = roundQuantity(ing.current_stock);
          const stockAfter = roundQuantity(stockBefore + restoreQty);

          updateIng.run(stockAfter, now, m.ingredient_id);
          insertRev.run(
            m.ingredient_id,
            restoreQty,
            stockBefore,
            stockAfter,
            m.unit_cost_milli_idr,
            m.total_cost_milli_idr,
            String(saleId),
            existing.receiptNumber,
            `Pembalikan stok (${refundType.toUpperCase()}) ${existing.receiptNumber}: ${reasonCheck.value}`,
            actor.id,
            actor.fullName,
            now,
          );
          restoredHppMilliIdr += m.total_cost_milli_idr;
          reversedCount += 1;
        }
      }

      postRefundOrVoidJournal(db, {
        saleId,
        receiptNumber: existing.receiptNumber,
        refundType,
        refundMethod,
        cashCoaAccountId: resolvedRefundCashAcc.coaAccountId,
        cashAccountName: resolvedRefundCashAcc.cashAccountName,
        subtotalIdr: existing.subtotalIdr,
        discountIdr: existing.discountIdr,
        taxIdr: existing.taxIdr,
        serviceChargeIdr: existing.serviceChargeIdr,
        totalIdr: existing.totalIdr,
        restoredHppMilliIdr,
        reason: reasonCheck.value,
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        createdAt: now,
      });

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: refundType === 'void' ? 'POS_SALE_VOIDED' : 'POS_SALE_REFUNDED',
        entityType: 'sale',
        entityId: saleId,
        summary: `${refundType === 'void' ? 'Membatalkan (Void)' : 'Me-refund'} transaksi ${existing.receiptNumber} Rp${existing.totalIdr.toLocaleString('id-ID')} (${reasonCheck.value})`,
        before: { status: 'completed', totalIdr: existing.totalIdr },
        after: {
          status: nextStatus,
          refundMethod,
          reason: reasonCheck.value,
          restoreStock: shouldRestoreStock,
          reversedMovementsCount: reversedCount,
        },
      });

      return loadSaleById(db, saleId)!;
    });

    res.json({
      sale: updatedSale,
      message: `Transaksi ${updatedSale.receiptNumber} berhasil di-${refundType === 'void' ? 'void' : 'refund'}.`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Void/refund sale failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal memproses pembatalan/refund transaksi.',
    });
  }
});
