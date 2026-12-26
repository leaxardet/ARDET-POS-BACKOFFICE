import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  allocateGoodsReceiptCostsMilliIdr,
  computePurchaseOrderTotals,
  computeWeightedAverageCostMilliIdr,
  derivePaymentStatus,
} from '../../lib/coreOps.ts';
import {
  getJakartaDateCompact,
  roundQuantity,
  validateConversionPrecision,
  validateNonNegativeInteger,
  validatePositiveNumber,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import type { PurchaseOrderItem } from '../../types/coreOps.ts';
import { postGoodsReceiptJournal, postPurchasePaymentJournal } from '../accountingService.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const purchasingOpsRouter = Router();
purchasingOpsRouter.use(requireAuth);

function generateDailyPurchaseCode(
  db: ReturnType<typeof getDb>,
  table: 'purchases' | 'goods_receipts',
  col: 'po_number' | 'receipt_number',
  prefix: string,
): string {
  const datePart = getJakartaDateCompact();
  const fullPrefix = `${prefix}-${datePart}-`;
  const last = db
    .prepare(`SELECT ${col} AS code FROM ${table} WHERE ${col} LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${fullPrefix}%`) as { code: string } | undefined;

  let seq = 1;
  if (last?.code) {
    const parsed = Number.parseInt(last.code.slice(fullPrefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) seq = parsed + 1;
  }
  return `${fullPrefix}${String(seq).padStart(4, '0')}`;
}

function loadPurchaseOrderById(db: ReturnType<typeof getDb>, purchaseId: number): PurchaseOrderItem | null {
  const row = db
    .prepare(
      `SELECT p.*, s.code AS supplier_code
       FROM purchases p
       INNER JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.id = ?`,
    )
    .get(purchaseId) as
    | {
        id: number;
        po_number: string;
        supplier_id: number;
        supplier_code: string;
        supplier_name: string;
        status: 'draft' | 'ordered' | 'partial_received' | 'received' | 'cancelled';
        subtotal_idr: number;
        discount_idr: number;
        extra_cost_idr: number;
        total_idr: number;
        paid_amount_idr: number;
        payment_status: 'unpaid' | 'partial' | 'paid';
        expected_date: string;
        notes: string;
        created_by_name: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) return null;

  const itemRows = db
    .prepare(
      `SELECT pi.id, pi.purchase_id, pi.ingredient_id, i.sku AS ingredient_sku,
              pi.ingredient_name, bu.code AS base_unit_code,
              pi.quantity_ordered, pi.quantity_received, pi.unit_id, pi.unit_code,
              pi.quantity_in_base_ordered, pi.unit_price_idr, pi.line_total_idr, pi.notes
       FROM purchase_items pi
       INNER JOIN ingredients i ON i.id = pi.ingredient_id
       INNER JOIN units bu ON bu.id = i.base_unit_id
       WHERE pi.purchase_id = ?
       ORDER BY pi.id ASC`,
    )
    .all(purchaseId) as Array<{
    id: number;
    purchase_id: number;
    ingredient_id: number;
    ingredient_sku: string;
    ingredient_name: string;
    base_unit_code: string;
    quantity_ordered: number;
    quantity_received: number;
    unit_id: number;
    unit_code: string;
    quantity_in_base_ordered: number;
    unit_price_idr: number;
    line_total_idr: number;
    notes: string;
  }>;

  return {
    id: row.id,
    poNumber: row.po_number,
    supplierId: row.supplier_id,
    supplierCode: row.supplier_code,
    supplierName: row.supplier_name,
    status: row.status,
    subtotalIdr: row.subtotal_idr,
    discountIdr: row.discount_idr,
    extraCostIdr: row.extra_cost_idr,
    totalIdr: row.total_idr,
    paidAmountIdr: row.paid_amount_idr,
    paymentStatus: row.payment_status,
    expectedDate: row.expected_date,
    notes: row.notes,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    items: itemRows.map((i) => ({
      id: i.id,
      purchaseId: i.purchase_id,
      ingredientId: i.ingredient_id,
      ingredientSku: i.ingredient_sku,
      ingredientName: i.ingredient_name,
      baseUnitCode: i.base_unit_code,
      quantityOrdered: i.quantity_ordered,
      quantityReceived: i.quantity_received,
      unitId: i.unit_id,
      unitCode: i.unit_code,
      quantityInBaseOrdered: i.quantity_in_base_ordered,
      unitPriceIdr: i.unit_price_idr,
      lineTotalIdr: i.line_total_idr,
      notes: i.notes,
    })),
  };
}

// --- LIST PURCHASE ORDERS ---
purchasingOpsRouter.get('/orders', requireAnyPermission(['purchasing.view', 'purchasing.manage']), (req, res) => {
  try {
    const db = getDb();
    const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
    const statusFilter = typeof req.query['status'] === 'string' ? req.query['status'].trim() : 'all';

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      where.push(`(LOWER(p.po_number) LIKE ? OR LOWER(p.supplier_name) LIKE ?)`);
      params.push(`%${search}%`, `%${search}%`);
    }
    if (
      statusFilter === 'draft' ||
      statusFilter === 'ordered' ||
      statusFilter === 'partial_received' ||
      statusFilter === 'received' ||
      statusFilter === 'cancelled'
    ) {
      where.push('p.status = ?');
      params.push(statusFilter);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const idRows = db
      .prepare(`SELECT p.id FROM purchases p ${whereSql} ORDER BY p.id DESC LIMIT 100`)
      .all(...params) as Array<{ id: number }>;

    const orders = idRows
      .map((r) => loadPurchaseOrderById(db, r.id))
      .filter((o): o is PurchaseOrderItem => o !== null);

    res.json({ orders });
  } catch (error) {
    console.error('List purchase orders failed:', error);
    res.status(500).json({ error: 'Gagal memuat daftar Purchase Order.' });
  }
});

// --- CREATE PURCHASE ORDER (Does NOT modify stock) ---
purchasingOpsRouter.post('/orders', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { supplierId, status, discountIdr, extraCostIdr, paidAmountIdr, cashAccountId, expectedDate, notes, items } =
      req.body ?? {};

    const supId = Number(supplierId);
    if (!Number.isInteger(supId) || supId <= 0) {
      res.status(400).json({ error: 'Pilih supplier yang valid.' });
      return;
    }

    const initialStatus: 'draft' | 'ordered' = status === 'ordered' ? 'ordered' : 'draft';
    const discCheck = validateNonNegativeInteger(discountIdr ?? 0, 'Diskon PO');
    if (!discCheck.ok) {
      res.status(400).json({ error: discCheck.error });
      return;
    }
    const extraCheck = validateNonNegativeInteger(extraCostIdr ?? 0, 'Biaya tambahan / ongkir');
    if (!extraCheck.ok) {
      res.status(400).json({ error: extraCheck.error });
      return;
    }
    const paidCheck = validateNonNegativeInteger(paidAmountIdr ?? 0, 'Jumlah dibayar');
    if (!paidCheck.ok) {
      res.status(400).json({ error: paidCheck.error });
      return;
    }

    const expDate = typeof expectedDate === 'string' ? expectedDate.trim().slice(0, 20) : '';
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan PO', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Tambahkan minimal satu item bahan baku pada Purchase Order.' });
      return;
    }

    const db = getDb();
    const order = withTransaction(db, () => {
      const supplier = db
        .prepare('SELECT id, name, is_active FROM suppliers WHERE id = ?')
        .get(supId) as { id: number; name: string; is_active: number } | undefined;
      if (!supplier || supplier.is_active !== 1) {
        throw Object.assign(new Error('Supplier tidak ditemukan atau sedang nonaktif.'), { statusCode: 400 });
      }

      const conversions = db
        .prepare('SELECT from_unit_id, to_unit_id, multiplier, is_active FROM unit_conversions')
        .all() as Array<{ from_unit_id: number; to_unit_id: number; multiplier: number; is_active: number }>;
      const convEdges = conversions.map((c) => ({
        fromUnitId: c.from_unit_id,
        toUnitId: c.to_unit_id,
        multiplier: c.multiplier,
        isActive: c.is_active === 1,
      }));

      const selectIng = db.prepare(
        'SELECT id, name, base_unit_id, is_archived FROM ingredients WHERE id = ?',
      );
      const selectUnit = db.prepare('SELECT id, code, is_active FROM units WHERE id = ?');

      const preparedItems: Array<{
        ingredientId: number;
        ingredientName: string;
        quantityOrdered: number;
        unitId: number;
        unitCode: string;
        quantityInBaseOrdered: number;
        unitPriceIdr: number;
        lineTotalIdr: number;
        notes: string;
      }> = [];

      for (const raw of items) {
        const ingredientId = Number(raw?.ingredientId);
        const unitId = Number(raw?.unitId);
        const qtyCheck = validatePositiveNumber(raw?.quantityOrdered, 'Kuantitas pembelian');
        const priceCheck = validateNonNegativeInteger(raw?.unitPriceIdr, 'Harga beli per satuan');
        const itemNotesCheck = validateTextMaxLength(raw?.notes ?? '', 'Catatan item PO', 200);

        if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
          throw Object.assign(new Error('Item PO memiliki bahan baku yang tidak valid.'), { statusCode: 400 });
        }
        if (!Number.isInteger(unitId) || unitId <= 0) {
          throw Object.assign(new Error('Item PO memiliki satuan beli yang tidak valid.'), { statusCode: 400 });
        }
        if (!qtyCheck.ok) throw Object.assign(new Error(qtyCheck.error), { statusCode: 400 });
        if (!priceCheck.ok) throw Object.assign(new Error(priceCheck.error), { statusCode: 400 });
        if (!itemNotesCheck.ok) throw Object.assign(new Error(itemNotesCheck.error), { statusCode: 400 });

        const ing = selectIng.get(ingredientId) as
          | { id: number; name: string; base_unit_id: number; is_archived: number }
          | undefined;
        if (!ing || ing.is_archived === 1) {
          throw Object.assign(new Error('Bahan baku tidak ditemukan atau sedang diarsipkan.'), { statusCode: 400 });
        }

        const unit = selectUnit.get(unitId) as { id: number; code: string; is_active: number } | undefined;
        if (!unit || unit.is_active !== 1) {
          throw Object.assign(new Error('Satuan pembelian tidak ditemukan atau nonaktif.'), { statusCode: 400 });
        }

        const converted = validateConversionPrecision(qtyCheck.value, unit.id, ing.base_unit_id, convEdges);
        if (!converted.ok) {
          throw Object.assign(
            new Error(`Konversi satuan "${unit.code}" untuk bahan "${ing.name}" gagal: ${converted.error}`),
            { statusCode: 400 },
          );
        }

        const cleanQty = roundQuantity(qtyCheck.value);
        preparedItems.push({
          ingredientId: ing.id,
          ingredientName: ing.name,
          quantityOrdered: cleanQty,
          unitId: unit.id,
          unitCode: unit.code,
          quantityInBaseOrdered: roundQuantity(converted.quantity),
          unitPriceIdr: priceCheck.value,
          lineTotalIdr: Math.round(cleanQty * priceCheck.value),
          notes: itemNotesCheck.value,
        });
      }

      const totals = computePurchaseOrderTotals({
        items: preparedItems,
        discountIdr: discCheck.value,
        extraCostIdr: extraCheck.value,
      });

      if (paidCheck.value > totals.totalIdr) {
        throw Object.assign(
          new Error(
            `Pembayaran awal / DP (${paidCheck.value.toLocaleString('id-ID')}) tidak boleh melebihi total PO (${totals.totalIdr.toLocaleString('id-ID')}).`,
          ),
          { statusCode: 400 },
        );
      }
      const clampedPaid = paidCheck.value;
      const paymentStatus = derivePaymentStatus(totals.totalIdr, clampedPaid);
      const now = new Date().toISOString();
      const poNumber = generateDailyPurchaseCode(db, 'purchases', 'po_number', 'PO');

      const poInfo = db
        .prepare(
          `INSERT INTO purchases (
             po_number, supplier_id, supplier_name, status,
             subtotal_idr, discount_idr, extra_cost_idr, total_idr,
             paid_amount_idr, payment_status, expected_date, notes,
             created_by, created_by_name, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          poNumber,
          supplier.id,
          supplier.name,
          initialStatus,
          totals.subtotalIdr,
          totals.discountIdr,
          totals.extraCostIdr,
          totals.totalIdr,
          clampedPaid,
          paymentStatus,
          expDate,
          notesCheck.value,
          actor.id,
          actor.fullName,
          now,
          now,
        );

      const poId = Number(poInfo.lastInsertRowid);
      const insertItem = db.prepare(
        `INSERT INTO purchase_items (
           purchase_id, ingredient_id, ingredient_name, quantity_ordered, quantity_received,
           unit_id, unit_code, quantity_in_base_ordered, unit_price_idr, line_total_idr, notes
         ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      );
      for (const item of preparedItems) {
        insertItem.run(
          poId,
          item.ingredientId,
          item.ingredientName,
          item.quantityOrdered,
          item.unitId,
          item.unitCode,
          item.quantityInBaseOrdered,
          item.unitPriceIdr,
          item.lineTotalIdr,
          item.notes,
        );
      }

      if (clampedPaid > 0) {
        postPurchasePaymentJournal(db, {
          purchaseId: poId,
          poNumber,
          supplierName: supplier.name,
          paymentAmountIdr: clampedPaid,
          advanceAmountIdr: clampedPaid,
          cashAccountId: cashAccountId ? Number(cashAccountId) : null,
          actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
          createdAt: now,
          note: 'Pembayaran awal / DP PO',
        });
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PURCHASE_ORDER_CREATED',
        entityType: 'purchase',
        entityId: poId,
        summary: `Membuat Purchase Order ${poNumber} ke ${supplier.name} (${initialStatus}) senilai Rp${totals.totalIdr.toLocaleString('id-ID')}`,
        after: {
          poNumber,
          status: initialStatus,
          supplierName: supplier.name,
          totalIdr: totals.totalIdr,
          itemCount: preparedItems.length,
        },
      });

      return loadPurchaseOrderById(db, poId)!;
    });

    res.status(201).json({
      order,
      message: `Purchase Order ${order.poNumber} berhasil dibuat (stok bertambah setelah penerimaan dikonfirmasi).`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Create purchase order failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal membuat Purchase Order.',
    });
  }
});

// --- UPDATE PO STATUS (draft -> ordered / cancel before receipt) ---
purchasingOpsRouter.patch('/orders/:id', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const poId = Number(req.params['id']);
    if (!Number.isInteger(poId) || poId <= 0) {
      res.status(400).json({ error: 'ID Purchase Order tidak valid.' });
      return;
    }

    const { status, notes } = req.body ?? {};
    const db = getDb();

    const updated = withTransaction(db, () => {
      const existing = loadPurchaseOrderById(db, poId);
      if (!existing) {
        throw Object.assign(new Error('Purchase Order tidak ditemukan.'), { statusCode: 404 });
      }

      if (status !== undefined) {
        if (status === 'ordered') {
          if (existing.status !== 'draft') {
            throw Object.assign(new Error('Hanya PO berstatus Draft yang dapat dikirim sebagai Dipesan.'), {
              statusCode: 400,
            });
          }
        } else if (status === 'cancelled') {
          if (existing.status === 'partial_received' || existing.status === 'received') {
            throw Object.assign(new Error('PO yang sudah menerima barang tidak dapat dibatalkan.'), {
              statusCode: 409,
            });
          }
          if (existing.status === 'cancelled') {
            throw Object.assign(new Error('PO ini sudah dibatalkan sebelumnya.'), { statusCode: 409 });
          }
          if (existing.paidAmountIdr > 0) {
            throw Object.assign(
              new Error(
                `PO ${existing.poNumber} sudah memiliki pembayaran DP sebesar Rp${existing.paidAmountIdr.toLocaleString('id-ID')} sehingga tidak dapat dibatalkan langsung tanpa proses pengembalian dana DP.`,
              ),
              { statusCode: 409 },
            );
          }
        } else {
          throw Object.assign(new Error('Status tujuan PO tidak valid melalui endpoint ini.'), { statusCode: 400 });
        }
      }

      const nextStatus = status ?? existing.status;
      const notesCheck = validateTextMaxLength(notes ?? existing.notes, 'Catatan PO', 300);
      if (!notesCheck.ok) {
        throw Object.assign(new Error(notesCheck.error), { statusCode: 400 });
      }

      const now = new Date().toISOString();
      db.prepare('UPDATE purchases SET status = ?, notes = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        notesCheck.value,
        now,
        poId,
      );

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PURCHASE_ORDER_UPDATED',
        entityType: 'purchase',
        entityId: poId,
        summary: `Memperbarui PO ${existing.poNumber}: status ${existing.status} → ${nextStatus}`,
        before: { status: existing.status, notes: existing.notes },
        after: { status: nextStatus, notes: notesCheck.value },
      });

      return loadPurchaseOrderById(db, poId)!;
    });

    res.json({ order: updated, message: `Purchase Order ${updated.poNumber} berhasil diperbarui.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Update purchase order failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal memperbarui Purchase Order.',
    });
  }
});

// --- RECORD SUPPLIER PAYMENT / HUTANG ---
purchasingOpsRouter.patch('/orders/:id/payment', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const poId = Number(req.params['id']);
    if (!Number.isInteger(poId) || poId <= 0) {
      res.status(400).json({ error: 'ID Purchase Order tidak valid.' });
      return;
    }

    const { paidAmountIdr, addPaymentIdr, cashAccountId } = req.body ?? {};
    const db = getDb();

    const updated = withTransaction(db, () => {
      const existing = loadPurchaseOrderById(db, poId);
      if (!existing) {
        throw Object.assign(new Error('Purchase Order tidak ditemukan.'), { statusCode: 404 });
      }
      if (existing.status === 'cancelled') {
        throw Object.assign(new Error('PO yang dibatalkan tidak dapat dicatat pembayarannya.'), { statusCode: 409 });
      }

      let nextPaid = existing.paidAmountIdr;
      if (addPaymentIdr !== undefined && addPaymentIdr !== null && addPaymentIdr !== '') {
        const addCheck = validatePositiveNumber(addPaymentIdr, 'Nominal pembayaran tambahan');
        if (!addCheck.ok || !Number.isInteger(addCheck.value)) {
          throw Object.assign(new Error('Nominal pembayaran tambahan harus bilangan bulat lebih dari 0.'), {
            statusCode: 400,
          });
        }
        const candidate = existing.paidAmountIdr + addCheck.value;
        if (candidate > existing.totalIdr) {
          throw Object.assign(
            new Error(
              `Pembayaran melebihi sisa tagihan PO (maksimal Rp${Math.max(0, existing.totalIdr - existing.paidAmountIdr).toLocaleString('id-ID')}).`,
            ),
            { statusCode: 400 },
          );
        }
        nextPaid = candidate;
      } else {
        const paidCheck = validateNonNegativeInteger(paidAmountIdr, 'Total dibayar');
        if (!paidCheck.ok) {
          throw Object.assign(new Error(paidCheck.error), { statusCode: 400 });
        }
        if (paidCheck.value > existing.totalIdr) {
          throw Object.assign(
            new Error(
              `Total dibayar (Rp${paidCheck.value.toLocaleString('id-ID')}) tidak boleh melebihi total PO (Rp${existing.totalIdr.toLocaleString('id-ID')}).`,
            ),
            { statusCode: 400 },
          );
        }
        nextPaid = paidCheck.value;
      }

      const deltaPaid = nextPaid - existing.paidAmountIdr;
      if (deltaPaid < 0) {
        throw Object.assign(
          new Error(
            'Nominal pembayaran PO yang sudah dijurnal tidak dapat dikurangi langsung. Hubungi pengelola keuangan untuk koreksi resmi.',
          ),
          { statusCode: 400 },
        );
      }

      const receivedRow = db
        .prepare('SELECT COALESCE(SUM(total_received_idr), 0) AS sum_received FROM goods_receipts WHERE purchase_id = ?')
        .get(poId) as { sum_received: number };
      const receivedUnpaid = Math.max(0, receivedRow.sum_received - existing.paidAmountIdr);
      const apPart = Math.min(deltaPaid, receivedUnpaid);
      const advancePart = deltaPaid - apPart;

      const nextPayStatus = derivePaymentStatus(existing.totalIdr, nextPaid);
      const now = new Date().toISOString();

      db.prepare(
        'UPDATE purchases SET paid_amount_idr = ?, payment_status = ?, updated_at = ? WHERE id = ?',
      ).run(nextPaid, nextPayStatus, now, poId);

      if (deltaPaid > 0) {
        postPurchasePaymentJournal(db, {
          purchaseId: poId,
          poNumber: existing.poNumber,
          supplierName: existing.supplierName,
          paymentAmountIdr: deltaPaid,
          advanceAmountIdr: advancePart,
          cashAccountId: cashAccountId ? Number(cashAccountId) : null,
          actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
          createdAt: now,
          note:
            advancePart > 0 && apPart === 0
              ? 'Pembayaran uang muka / DP PO'
              : 'Pembayaran PO',
        });
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PURCHASE_PAYMENT_UPDATED',
        entityType: 'purchase',
        entityId: poId,
        summary: `Mencatat pembayaran PO ${existing.poNumber}: dibayar Rp${nextPaid.toLocaleString('id-ID')} / Rp${existing.totalIdr.toLocaleString('id-ID')} (${nextPayStatus})`,
        before: { paidAmountIdr: existing.paidAmountIdr, paymentStatus: existing.paymentStatus },
        after: { paidAmountIdr: nextPaid, paymentStatus: nextPayStatus },
      });

      return loadPurchaseOrderById(db, poId)!;
    });

    res.json({ order: updated, message: `Status pembayaran PO ${updated.poNumber} diperbarui.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Update PO payment failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal memperbarui pembayaran supplier.',
    });
  }
});

// --- CONFIRM GOODS RECEIPT (Increments Stock + Updates Weighted Average Cost + Cost History) ---
purchasingOpsRouter.post('/orders/:id/receive', requirePermission('purchasing.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const poId = Number(req.params['id']);
    if (!Number.isInteger(poId) || poId <= 0) {
      res.status(400).json({ error: 'ID Purchase Order tidak valid.' });
      return;
    }

    const { items, discountIdr, extraCostIdr, notes } = req.body ?? {};
    const discCheck = validateNonNegativeInteger(discountIdr ?? 0, 'Diskon penerimaan');
    if (!discCheck.ok) {
      res.status(400).json({ error: discCheck.error });
      return;
    }
    const extraCheck = validateNonNegativeInteger(extraCostIdr ?? 0, 'Biaya tambahan penerimaan');
    if (!extraCheck.ok) {
      res.status(400).json({ error: extraCheck.error });
      return;
    }
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan penerimaan barang', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu baris item untuk dikonfirmasi penerimaannya.' });
      return;
    }

    const db = getDb();
    const receiptResult = withTransaction(db, () => {
      const po = loadPurchaseOrderById(db, poId);
      if (!po) {
        throw Object.assign(new Error('Purchase Order tidak ditemukan.'), { statusCode: 404 });
      }
      if (po.status === 'cancelled' || po.status === 'received') {
        throw Object.assign(
          new Error(`Purchase Order ${po.poNumber} berstatus ${po.status} dan tidak dapat menerima barang lagi.`),
          { statusCode: 409 },
        );
      }

      const poItemsById = new Map(po.items.map((it) => [it.id, it]));
      const conversions = db
        .prepare('SELECT from_unit_id, to_unit_id, multiplier, is_active FROM unit_conversions')
        .all() as Array<{ from_unit_id: number; to_unit_id: number; multiplier: number; is_active: number }>;
      const convEdges = conversions.map((c) => ({
        fromUnitId: c.from_unit_id,
        toUnitId: c.to_unit_id,
        multiplier: c.multiplier,
        isActive: c.is_active === 1,
      }));

      const seenPoItemIds = new Set<number>();
      const preparedLines: Array<{
        poItemId: number;
        ingredientId: number;
        ingredientName: string;
        quantityReceived: number;
        unitId: number;
        unitCode: string;
        quantityInBaseUnit: number;
        unitPriceIdr: number;
        grossLineIdr: number;
      }> = [];

      const selectIng = db.prepare('SELECT id, base_unit_id FROM ingredients WHERE id = ?');

      for (const raw of items) {
        const purchaseItemId = Number(raw?.purchaseItemId);
        const qtyCheck = validatePositiveNumber(raw?.quantityReceived, 'Kuantitas diterima');
        if (!Number.isInteger(purchaseItemId) || purchaseItemId <= 0) {
          throw Object.assign(new Error('ID baris item PO tidak valid.'), { statusCode: 400 });
        }
        if (seenPoItemIds.has(purchaseItemId)) {
          throw Object.assign(new Error('Baris item PO duplikat dalam satu penerimaan tidak diizinkan.'), {
            statusCode: 400,
          });
        }
        seenPoItemIds.add(purchaseItemId);
        if (!qtyCheck.ok) {
          throw Object.assign(new Error(qtyCheck.error), { statusCode: 400 });
        }

        const poItem = poItemsById.get(purchaseItemId);
        if (!poItem) {
          throw Object.assign(new Error('Baris item tidak ditemukan pada Purchase Order ini.'), { statusCode: 400 });
        }

        const remaining = roundQuantity(poItem.quantityOrdered - poItem.quantityReceived);
        if (qtyCheck.value > remaining + 1e-6) {
          throw Object.assign(
            new Error(
              `Kuantitas diterima untuk "${poItem.ingredientName}" (${qtyCheck.value} ${poItem.unitCode}) melebihi sisa pesanan (${remaining} ${poItem.unitCode}).`,
            ),
            { statusCode: 400 },
          );
        }

        const ing = selectIng.get(poItem.ingredientId) as { id: number; base_unit_id: number } | undefined;
        if (!ing) {
          throw Object.assign(new Error(`Bahan baku "${poItem.ingredientName}" tidak ditemukan.`), {
            statusCode: 404,
          });
        }

        const converted = validateConversionPrecision(qtyCheck.value, poItem.unitId, ing.base_unit_id, convEdges);
        if (!converted.ok) {
          throw Object.assign(new Error(converted.error), { statusCode: 400 });
        }

        const cleanQty = roundQuantity(qtyCheck.value);
        const grossLineIdr = Math.round(cleanQty * poItem.unitPriceIdr);
        preparedLines.push({
          poItemId: poItem.id,
          ingredientId: poItem.ingredientId,
          ingredientName: poItem.ingredientName,
          quantityReceived: cleanQty,
          unitId: poItem.unitId,
          unitCode: poItem.unitCode,
          quantityInBaseUnit: roundQuantity(converted.quantity),
          unitPriceIdr: poItem.unitPriceIdr,
          grossLineIdr,
        });
      }

      const allocated = allocateGoodsReceiptCostsMilliIdr({
        lines: preparedLines.map((l) => ({
          grossLineIdr: l.grossLineIdr,
          quantityInBaseUnit: l.quantityInBaseUnit,
        })),
        discountIdr: discCheck.value,
        extraCostIdr: extraCheck.value,
      });

      const totalReceivedIdr = Math.round(
        allocated.reduce((acc, a) => acc + a.netLineCostMilliIdr, 0) / 1000,
      );
      const now = new Date().toISOString();
      const receiptNumber = generateDailyPurchaseCode(db, 'goods_receipts', 'receipt_number', 'GR');

      const grInfo = db
        .prepare(
          `INSERT INTO goods_receipts (
             receipt_number, purchase_id, supplier_id, supplier_name,
             discount_idr, extra_cost_idr, total_received_idr, notes,
             received_by, received_by_name, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          receiptNumber,
          po.id,
          po.supplierId,
          po.supplierName,
          discCheck.value,
          extraCheck.value,
          totalReceivedIdr,
          notesCheck.value,
          actor.id,
          actor.fullName,
          now,
        );

      const receiptId = Number(grInfo.lastInsertRowid);
      const insertGrItem = db.prepare(
        `INSERT INTO goods_receipt_items (
           receipt_id, purchase_item_id, ingredient_id, quantity_received,
           unit_id, unit_code, quantity_in_base_unit, unit_price_idr, effective_cost_per_base_milli_idr
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const updatePoItem = db.prepare(
        'UPDATE purchase_items SET quantity_received = quantity_received + ? WHERE id = ?',
      );
      const selectIngState = db.prepare('SELECT current_stock, avg_cost_milli_idr FROM ingredients WHERE id = ?');
      const updateIng = db.prepare(
        'UPDATE ingredients SET current_stock = ?, avg_cost_milli_idr = ?, updated_at = ? WHERE id = ?',
      );
      const insertMovement = db.prepare(
        `INSERT INTO stock_movements (
           ingredient_id, movement_type, quantity_delta_base, stock_before, stock_after,
           unit_cost_milli_idr, total_cost_milli_idr, reference_type, reference_id, reference_code,
           notes, actor_id, actor_name, created_at
         ) VALUES (?, 'purchase_receipt', ?, ?, ?, ?, ?, 'goods_receipt', ?, ?, ?, ?, ?, ?)`,
      );
      const insertCostHist = db.prepare(
        `INSERT INTO cost_histories (
           ingredient_id, source_type, source_id, source_ref,
           prev_avg_cost_milli_idr, new_avg_cost_milli_idr, purchase_unit_cost_milli_idr,
           quantity_base_added, notes, created_by, created_by_name, created_at
         ) VALUES (?, 'purchase_receipt', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      for (let i = 0; i < preparedLines.length; i++) {
        const line = preparedLines[i];
        const costAlloc = allocated[i];

        insertGrItem.run(
          receiptId,
          line.poItemId,
          line.ingredientId,
          line.quantityReceived,
          line.unitId,
          line.unitCode,
          line.quantityInBaseUnit,
          line.unitPriceIdr,
          costAlloc.unitCostPerBaseMilliIdr,
        );
        updatePoItem.run(line.quantityReceived, line.poItemId);

        const ingState = selectIngState.get(line.ingredientId) as {
          current_stock: number;
          avg_cost_milli_idr: number;
        };

        const stockBefore = roundQuantity(ingState.current_stock);
        const stockAfter = roundQuantity(stockBefore + line.quantityInBaseUnit);
        const prevAvgCostMilli = ingState.avg_cost_milli_idr;
        const newAvgCostMilli = computeWeightedAverageCostMilliIdr({
          currentStockBase: stockBefore,
          currentAvgCostMilliIdr: prevAvgCostMilli,
          addedQtyBase: line.quantityInBaseUnit,
          addedTotalCostMilliIdr: costAlloc.netLineCostMilliIdr,
        });

        updateIng.run(stockAfter, newAvgCostMilli, now, line.ingredientId);

        insertMovement.run(
          line.ingredientId,
          line.quantityInBaseUnit,
          stockBefore,
          stockAfter,
          costAlloc.unitCostPerBaseMilliIdr,
          costAlloc.netLineCostMilliIdr,
          String(receiptId),
          receiptNumber,
          `Penerimaan barang PO ${po.poNumber} (${receiptNumber})`,
          actor.id,
          actor.fullName,
          now,
        );

        insertCostHist.run(
          line.ingredientId,
          String(receiptId),
          receiptNumber,
          prevAvgCostMilli,
          newAvgCostMilli,
          costAlloc.unitCostPerBaseMilliIdr,
          line.quantityInBaseUnit,
          `Weighted Average otomatis dari ${receiptNumber} (${po.poNumber})`,
          actor.id,
          actor.fullName,
          now,
        );
      }

      // Determine updated PO status and reconcile PO totals against actual goods receipts
      const latestItems = db
        .prepare(
          'SELECT quantity_ordered, quantity_received, unit_price_idr FROM purchase_items WHERE purchase_id = ?',
        )
        .all(po.id) as Array<{
        quantity_ordered: number;
        quantity_received: number;
        unit_price_idr: number;
      }>;

      const allFullyReceived = latestItems.every((it) => it.quantity_received >= it.quantity_ordered - 1e-6);
      const nextPoStatus = allFullyReceived ? 'received' : 'partial_received';

      const grSums = db
        .prepare(
          `SELECT COALESCE(SUM(discount_idr), 0) AS sum_disc,
                  COALESCE(SUM(extra_cost_idr), 0) AS sum_extra,
                  COALESCE(SUM(total_received_idr), 0) AS sum_total
           FROM goods_receipts
           WHERE purchase_id = ?`,
        )
        .get(po.id) as { sum_disc: number; sum_extra: number; sum_total: number };

      let nextDiscountIdr = grSums.sum_disc;
      let nextExtraCostIdr = grSums.sum_extra;
      let nextTotalIdr = grSums.sum_total;

      if (!allFullyReceived) {
        const remainingOrderedGross = Math.round(
          latestItems.reduce(
            (acc, it) => acc + Math.max(0, it.quantity_ordered - it.quantity_received) * it.unit_price_idr,
            0,
          ),
        );
        const remainingPlannedDisc = Math.max(0, po.discountIdr - grSums.sum_disc);
        const remainingPlannedExtra = Math.max(0, po.extraCostIdr - grSums.sum_extra);
        nextDiscountIdr = Math.max(po.discountIdr, grSums.sum_disc);
        nextExtraCostIdr = Math.max(po.extraCostIdr, grSums.sum_extra);
        nextTotalIdr =
          grSums.sum_total + Math.max(0, remainingOrderedGross - remainingPlannedDisc + remainingPlannedExtra);
      }

      if (allFullyReceived && grSums.sum_total < po.paidAmountIdr) {
        throw Object.assign(
          new Error(
            `Total nilai penerimaan barang (Rp${grSums.sum_total.toLocaleString('id-ID')}) lebih kecil dari DP/pembayaran yang sudah tercatat (Rp${po.paidAmountIdr.toLocaleString('id-ID')}). Periksa kembali diskon/biaya tambahan penerimaan.`,
          ),
          { statusCode: 409 },
        );
      }

      const prevTotalReceived = Math.max(0, grSums.sum_total - totalReceivedIdr);
      const prevAdvanceBalance = Math.max(0, po.paidAmountIdr - prevTotalReceived);
      const advanceAppliedIdr = Math.min(totalReceivedIdr, prevAdvanceBalance);

      const nextPaymentStatus = derivePaymentStatus(nextTotalIdr, po.paidAmountIdr);

      db.prepare(
        `UPDATE purchases
         SET status = ?, discount_idr = ?, extra_cost_idr = ?, total_idr = ?, payment_status = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextPoStatus, nextDiscountIdr, nextExtraCostIdr, nextTotalIdr, nextPaymentStatus, now, po.id);

      postGoodsReceiptJournal(db, {
        receiptId,
        receiptNumber,
        poNumber: po.poNumber,
        supplierName: po.supplierName,
        totalReceivedIdr,
        advanceAppliedIdr,
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        createdAt: now,
      });

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'GOODS_RECEIPT_CONFIRMED',
        entityType: 'goods_receipt',
        entityId: receiptId,
        summary: `Mengonfirmasi penerimaan ${receiptNumber} untuk ${po.poNumber} (${preparedLines.length} bahan, nilai Rp${totalReceivedIdr.toLocaleString('id-ID')})`,
        before: { poStatus: po.status, poTotalIdr: po.totalIdr, poPaymentStatus: po.paymentStatus },
        after: {
          receiptNumber,
          poNumber: po.poNumber,
          nextPoStatus,
          totalReceivedIdr,
          reconciledPoTotalIdr: nextTotalIdr,
          reconciledPaymentStatus: nextPaymentStatus,
          receivedItems: preparedLines.map((l) => `${l.ingredientName}: ${l.quantityReceived} ${l.unitCode}`),
        },
      });

      return {
        receiptId,
        receiptNumber,
        nextPoStatus,
        order: loadPurchaseOrderById(db, po.id)!,
      };
    });

    res.status(201).json({
      receiptNumber: receiptResult.receiptNumber,
      order: receiptResult.order,
      message: `Penerimaan ${receiptResult.receiptNumber} berhasil dikonfirmasi. Stok dan biaya rata-rata bahan telah diperbarui.`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Receive goods failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal mengonfirmasi penerimaan barang.',
    });
  }
});

// --- LIST GOODS RECEIPTS ---
purchasingOpsRouter.get('/receipts', requireAnyPermission(['purchasing.view', 'purchasing.manage']), (_req, res) => {
  try {
    const db = getDb();
    const receipts = db
      .prepare(
        `SELECT gr.*, p.po_number
         FROM goods_receipts gr
         INNER JOIN purchases p ON p.id = gr.purchase_id
         ORDER BY gr.id DESC
         LIMIT 50`,
      )
      .all() as Array<{
      id: number;
      receipt_number: string;
      purchase_id: number;
      po_number: string;
      supplier_id: number;
      supplier_name: string;
      discount_idr: number;
      extra_cost_idr: number;
      total_received_idr: number;
      notes: string;
      received_by_name: string;
      created_at: string;
    }>;

    const itemStmt = db.prepare(
      `SELECT gri.*, i.name AS ingredient_name, bu.code AS base_unit_code
       FROM goods_receipt_items gri
       INNER JOIN ingredients i ON i.id = gri.ingredient_id
       INNER JOIN units bu ON bu.id = i.base_unit_id
       WHERE gri.receipt_id = ?
       ORDER BY gri.id ASC`,
    );

    res.json({
      receipts: receipts.map((r) => {
        const items = itemStmt.all(r.id) as Array<{
          id: number;
          receipt_id: number;
          purchase_item_id: number;
          ingredient_id: number;
          ingredient_name: string;
          base_unit_code: string;
          quantity_received: number;
          unit_id: number;
          unit_code: string;
          quantity_in_base_unit: number;
          unit_price_idr: number;
          effective_cost_per_base_milli_idr: number;
        }>;
        return {
          id: r.id,
          receiptNumber: r.receipt_number,
          purchaseId: r.purchase_id,
          poNumber: r.po_number,
          supplierId: r.supplier_id,
          supplierName: r.supplier_name,
          discountIdr: r.discount_idr,
          extraCostIdr: r.extra_cost_idr,
          totalReceivedIdr: r.total_received_idr,
          notes: r.notes,
          receivedByName: r.received_by_name,
          createdAt: r.created_at,
          items: items.map((it) => ({
            id: it.id,
            receiptId: it.receipt_id,
            purchaseItemId: it.purchase_item_id,
            ingredientId: it.ingredient_id,
            ingredientName: it.ingredient_name,
            baseUnitCode: it.base_unit_code,
            quantityReceived: it.quantity_received,
            unitId: it.unit_id,
            unitCode: it.unit_code,
            quantityInBaseUnit: it.quantity_in_base_unit,
            unitPriceIdr: it.unit_price_idr,
            effectiveCostPerBaseMilliIdr: it.effective_cost_per_base_milli_idr,
          })),
        };
      }),
    });
  } catch (error) {
    console.error('List goods receipts failed:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat penerimaan barang.' });
  }
});

// --- COST HISTORY (PRD 5.8 Cost Analysis) ---
purchasingOpsRouter.get(
  '/cost-history',
  requireAnyPermission(['purchasing.view', 'purchasing.manage', 'hpp.view', 'hpp.manage']),
  (req, res) => {
    try {
      const db = getDb();
      const ingredientId = Number(req.query['ingredientId'] ?? 0);
      const whereSql = Number.isInteger(ingredientId) && ingredientId > 0 ? 'WHERE ch.ingredient_id = ?' : '';
      const params = Number.isInteger(ingredientId) && ingredientId > 0 ? [ingredientId] : [];

      const rows = db
        .prepare(
          `SELECT ch.*, i.sku AS ingredient_sku, i.name AS ingredient_name, bu.code AS base_unit_code
           FROM cost_histories ch
           INNER JOIN ingredients i ON i.id = ch.ingredient_id
           INNER JOIN units bu ON bu.id = i.base_unit_id
           ${whereSql}
           ORDER BY ch.id DESC
           LIMIT 100`,
        )
        .all(...params) as Array<{
        id: number;
        ingredient_id: number;
        ingredient_sku: string;
        ingredient_name: string;
        base_unit_code: string;
        source_type: 'purchase_receipt' | 'manual_reference';
        source_id: string | null;
        source_ref: string;
        prev_avg_cost_milli_idr: number;
        new_avg_cost_milli_idr: number;
        purchase_unit_cost_milli_idr: number;
        quantity_base_added: number;
        notes: string;
        created_by_name: string;
        created_at: string;
      }>;

      res.json({
        histories: rows.map((h) => ({
          id: h.id,
          ingredientId: h.ingredient_id,
          ingredientSku: h.ingredient_sku,
          ingredientName: h.ingredient_name,
          baseUnitCode: h.base_unit_code,
          sourceType: h.source_type,
          sourceId: h.source_id,
          sourceRef: h.source_ref,
          prevAvgCostMilliIdr: h.prev_avg_cost_milli_idr,
          newAvgCostMilliIdr: h.new_avg_cost_milli_idr,
          purchaseUnitCostMilliIdr: h.purchase_unit_cost_milli_idr,
          quantityBaseAdded: h.quantity_base_added,
          notes: h.notes,
          createdByName: h.created_by_name,
          createdAt: h.created_at,
        })),
      });
    } catch (error) {
      console.error('List cost history failed:', error);
      res.status(500).json({ error: 'Gagal memuat histori harga beli bahan.' });
    }
  },
);
