import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import { computeOpnameDiscrepancy, computeWeightedAverageCostMilliIdr } from '../../lib/coreOps.ts';
import {
  canViewIngredientCost,
  computeLineCostMilliIdr,
  getJakartaDateCompact,
  roundQuantity,
  validateConversionPrecision,
  validateNonNegativeInteger,
  validatePositiveNumber,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import { postInventoryMovementJournal, postStockOpnameJournal } from '../accountingService.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const inventoryOpsRouter = Router();
inventoryOpsRouter.use(requireAuth);

const MANUAL_MOVEMENT_TYPES = new Set(['initial', 'usage', 'adjustment_in', 'adjustment_out']);

function generateDailyOpnameNumber(db: ReturnType<typeof getDb>): string {
  const datePart = getJakartaDateCompact();
  const prefix = `OPN-${datePart}-`;
  const last = db
    .prepare(`SELECT opname_number FROM stock_opnames WHERE opname_number LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}%`) as { opname_number: string } | undefined;

  let seq = 1;
  if (last?.opname_number) {
    const parsed = Number.parseInt(last.opname_number.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) seq = parsed + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

// --- STOCK MOVEMENTS LEDGER ---
inventoryOpsRouter.get(
  '/movements',
  requireAnyPermission(['inventory.view', 'inventory.manage', 'inventory.opname']),
  (req: AuthRequest, res) => {
    try {
      const db = getDb();
      const canSeeCost = canViewIngredientCost(req.authUser!.permissions);
      const ingredientId = Number(req.query['ingredientId'] ?? 0);
      const movementType = typeof req.query['movementType'] === 'string' ? req.query['movementType'].trim() : 'all';
      const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
      const page = Math.max(1, Number.parseInt(String(req.query['page'] ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query['pageSize'] ?? '25'), 10) || 25));

      const where: string[] = [];
      const params: Array<string | number> = [];

      if (Number.isInteger(ingredientId) && ingredientId > 0) {
        where.push('sm.ingredient_id = ?');
        params.push(ingredientId);
      }
      if (movementType && movementType !== 'all') {
        where.push('sm.movement_type = ?');
        params.push(movementType);
      }
      if (search) {
        where.push(`(LOWER(i.name) LIKE ? OR LOWER(i.sku) LIKE ? OR LOWER(sm.reference_code) LIKE ? OR LOWER(sm.notes) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }

      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const totalCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS cnt
             FROM stock_movements sm
             INNER JOIN ingredients i ON i.id = sm.ingredient_id
             ${whereSql}`,
          )
          .get(...params) as { cnt: number }
      ).cnt;

      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const rows = db
        .prepare(
          `SELECT sm.id, sm.ingredient_id, i.sku AS ingredient_sku, i.name AS ingredient_name,
                  u.code AS base_unit_code, sm.movement_type, sm.quantity_delta_base,
                  sm.stock_before, sm.stock_after, sm.unit_cost_milli_idr, sm.total_cost_milli_idr,
                  sm.reference_type, sm.reference_id, sm.reference_code, sm.notes,
                  sm.actor_name, sm.created_at
           FROM stock_movements sm
           INNER JOIN ingredients i ON i.id = sm.ingredient_id
           INNER JOIN units u ON u.id = i.base_unit_id
           ${whereSql}
           ORDER BY sm.id DESC
           LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, offset) as Array<{
        id: number;
        ingredient_id: number;
        ingredient_sku: string;
        ingredient_name: string;
        base_unit_code: string;
        movement_type: string;
        quantity_delta_base: number;
        stock_before: number;
        stock_after: number;
        unit_cost_milli_idr: number;
        total_cost_milli_idr: number;
        reference_type: string;
        reference_id: string | null;
        reference_code: string;
        notes: string;
        actor_name: string;
        created_at: string;
      }>;

      res.json({
        movements: rows.map((r) => ({
          id: r.id,
          ingredientId: r.ingredient_id,
          ingredientSku: r.ingredient_sku,
          ingredientName: r.ingredient_name,
          baseUnitCode: r.base_unit_code,
          movementType: r.movement_type,
          quantityDeltaBase: r.quantity_delta_base,
          stockBefore: r.stock_before,
          stockAfter: r.stock_after,
          unitCostMilliIdr: canSeeCost ? r.unit_cost_milli_idr : null,
          totalCostMilliIdr: canSeeCost ? r.total_cost_milli_idr : null,
          referenceType: r.reference_type,
          referenceId: r.reference_id,
          referenceCode: r.reference_code,
          notes: r.notes,
          actorName: r.actor_name,
          createdAt: r.created_at,
        })),
        totalCount,
        page: safePage,
        pageSize,
        totalPages,
      });
    } catch (error) {
      console.error('List stock movements failed:', error);
      res.status(500).json({ error: 'Gagal memuat histori mutasi stok.' });
    }
  },
);

// --- MANUAL STOCK MOVEMENT (Initial / Usage / Adjustment) ---
inventoryOpsRouter.post('/movements', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { ingredientId, movementType, quantity, unitId, notes, unitCostIdr } = req.body ?? {};

    const ingId = Number(ingredientId);
    if (!Number.isInteger(ingId) || ingId <= 0) {
      res.status(400).json({ error: 'Pilih bahan baku yang valid.' });
      return;
    }
    if (typeof movementType !== 'string' || !MANUAL_MOVEMENT_TYPES.has(movementType)) {
      res.status(400).json({
        error: 'Jenis mutasi manual harus initial, usage, adjustment_in, atau adjustment_out.',
      });
      return;
    }

    const qtyCheck = validatePositiveNumber(quantity, 'Kuantitas mutasi');
    if (!qtyCheck.ok) {
      res.status(400).json({ error: qtyCheck.error });
      return;
    }

    let initialUnitCostIdr: number | null = null;
    if (movementType === 'initial' && unitCostIdr !== undefined && unitCostIdr !== null && unitCostIdr !== '') {
      const costCheck = validateNonNegativeInteger(unitCostIdr, 'Nilai modal per satuan input');
      if (!costCheck.ok) {
        res.status(400).json({ error: costCheck.error });
        return;
      }
      initialUnitCostIdr = costCheck.value;
    }

    const notesCheck = validateTextMaxLength(notes ?? '', 'Alasan / catatan mutasi', 300);
    if (!notesCheck.ok || notesCheck.value.length < 3) {
      res.status(400).json({ error: 'Catatan / alasan mutasi wajib diisi minimal 3 karakter.' });
      return;
    }

    const db = getDb();
    const ing = db
      .prepare(
        `SELECT i.id, i.name, i.sku, i.base_unit_id, i.current_stock, i.avg_cost_milli_idr, u.code AS base_unit_code
         FROM ingredients i
         INNER JOIN units u ON u.id = i.base_unit_id
         WHERE i.id = ? AND i.is_archived = 0`,
      )
      .get(ingId) as
      | {
          id: number;
          name: string;
          sku: string;
          base_unit_id: number;
          current_stock: number;
          avg_cost_milli_idr: number;
          base_unit_code: string;
        }
      | undefined;

    if (!ing) {
      res.status(404).json({ error: 'Bahan baku tidak ditemukan atau sedang diarsipkan.' });
      return;
    }

    const targetUnitId = unitId ? Number(unitId) : ing.base_unit_id;
    const conversions = db
      .prepare('SELECT from_unit_id, to_unit_id, multiplier, is_active FROM unit_conversions')
      .all() as Array<{ from_unit_id: number; to_unit_id: number; multiplier: number; is_active: number }>;

    const converted = validateConversionPrecision(
      qtyCheck.value,
      targetUnitId,
      ing.base_unit_id,
      conversions.map((c) => ({
        fromUnitId: c.from_unit_id,
        toUnitId: c.to_unit_id,
        multiplier: c.multiplier,
        isActive: c.is_active === 1,
      })),
    );
    if (!converted.ok) {
      res.status(400).json({ error: converted.error });
      return;
    }

    const allowNegRow = db
      .prepare(`SELECT value FROM settings WHERE key = 'allow_negative_stock'`)
      .get() as { value: string } | undefined;
    const allowNegativeStock = allowNegRow?.value === 'true';

    const isOutgoing = movementType === 'usage' || movementType === 'adjustment_out';
    const qtyBase = roundQuantity(converted.quantity);
    const delta = isOutgoing ? -qtyBase : qtyBase;

    const movement = withTransaction(db, () => {
      const freshIng = db
        .prepare('SELECT current_stock, avg_cost_milli_idr FROM ingredients WHERE id = ?')
        .get(ing.id) as { current_stock: number; avg_cost_milli_idr: number };

      const stockBefore = roundQuantity(freshIng.current_stock);
      const stockAfter = roundQuantity(stockBefore + delta);

      if (isOutgoing && !allowNegativeStock && stockAfter < -1e-9) {
        throw Object.assign(
          new Error(
            `Stok "${ing.name}" tidak mencukupi (tersedia ${stockBefore} ${ing.base_unit_code}, pengurangan ${qtyBase} ${ing.base_unit_code}).`,
          ),
          { statusCode: 409 },
        );
      }

      const now = new Date().toISOString();
      const prevAvgCostMilli = freshIng.avg_cost_milli_idr;
      let movementUnitCostMilli = prevAvgCostMilli;
      let totalCostMilli = computeLineCostMilliIdr(qtyBase, prevAvgCostMilli);
      let nextAvgCostMilli = prevAvgCostMilli;

      if (movementType === 'initial' && initialUnitCostIdr !== null) {
        const inputTotalMilli = Math.round(qtyCheck.value * initialUnitCostIdr * 1000);
        movementUnitCostMilli = Math.max(0, Math.round(inputTotalMilli / qtyBase));
        totalCostMilli = inputTotalMilli;
        nextAvgCostMilli = computeWeightedAverageCostMilliIdr({
          currentStockBase: stockBefore,
          currentAvgCostMilliIdr: prevAvgCostMilli,
          addedQtyBase: qtyBase,
          addedTotalCostMilliIdr: inputTotalMilli,
        });
      }

      db.prepare('UPDATE ingredients SET current_stock = ?, avg_cost_milli_idr = ?, updated_at = ? WHERE id = ?').run(
        stockAfter,
        nextAvgCostMilli,
        now,
        ing.id,
      );

      const info = db
        .prepare(
          `INSERT INTO stock_movements (
             ingredient_id, movement_type, quantity_delta_base, stock_before, stock_after,
             unit_cost_milli_idr, total_cost_milli_idr, reference_type, reference_id, reference_code,
             notes, actor_id, actor_name, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', NULL, 'MANUAL', ?, ?, ?, ?)`,
        )
        .run(
          ing.id,
          movementType,
          delta,
          stockBefore,
          stockAfter,
          movementUnitCostMilli,
          totalCostMilli,
          notesCheck.value,
          actor.id,
          actor.fullName,
          now,
        );
      const movementId = Number(info.lastInsertRowid);

      if (movementType === 'initial' && initialUnitCostIdr !== null && initialUnitCostIdr > 0) {
        db.prepare(
          `INSERT INTO cost_histories (
             ingredient_id, source_type, source_id, source_ref,
             prev_avg_cost_milli_idr, new_avg_cost_milli_idr, purchase_unit_cost_milli_idr,
             quantity_base_added, notes, created_by, created_by_name, created_at
           ) VALUES (?, 'manual_reference', ?, 'STOK-AWAL', ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          ing.id,
          String(movementId),
          prevAvgCostMilli,
          nextAvgCostMilli,
          movementUnitCostMilli,
          qtyBase,
          `Nilai modal stok awal (${notesCheck.value})`,
          actor.id,
          actor.fullName,
          now,
        );
      }

      postInventoryMovementJournal(db, {
        movementId,
        movementType: movementType as 'initial' | 'usage' | 'adjustment_in' | 'adjustment_out',
        ingredientName: ing.name,
        totalCostMilliIdr: totalCostMilli,
        notes: notesCheck.value,
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        createdAt: now,
      });

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'STOCK_MOVEMENT_RECORDED',
        entityType: 'ingredient',
        entityId: ing.id,
        summary: `Mencatat mutasi stok (${movementType}) "${ing.name}" ${delta >= 0 ? '+' : ''}${delta} ${ing.base_unit_code} (${notesCheck.value})`,
        before: { currentStock: stockBefore, avgCostMilliIdr: prevAvgCostMilli },
        after: {
          currentStock: stockAfter,
          avgCostMilliIdr: nextAvgCostMilli,
          movementType,
          deltaBase: delta,
          notes: notesCheck.value,
        },
      });

      return { id: movementId, stockBefore, stockAfter, delta };
    });

    res.status(201).json({
      movement,
      message: `Mutasi stok "${ing.name}" berhasil dicatat (${movement.stockBefore} → ${movement.stockAfter} ${ing.base_unit_code}).`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Create stock movement failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal mencatat mutasi stok.',
    });
  }
});

// --- STOCK OPNAME ---
inventoryOpsRouter.get(
  '/opnames',
  requireAnyPermission(['inventory.opname', 'inventory.view', 'inventory.manage']),
  (req: AuthRequest, res) => {
    try {
      const db = getDb();
      const canSeeCost = canViewIngredientCost(req.authUser!.permissions);

      const opnames = db
        .prepare(
          `SELECT id, opname_number, status, notes, item_count, total_variance_items, actor_name, created_at
           FROM stock_opnames
           ORDER BY id DESC
           LIMIT 50`,
        )
        .all() as Array<{
        id: number;
        opname_number: string;
        status: 'completed';
        notes: string;
        item_count: number;
        total_variance_items: number;
        actor_name: string;
        created_at: string;
      }>;

      const itemsStmt = db.prepare(
        `SELECT soi.id, soi.opname_id, soi.ingredient_id, i.sku AS ingredient_sku,
                soi.ingredient_name, soi.base_unit_code, soi.system_stock, soi.physical_stock,
                soi.discrepancy, soi.reason, soi.cost_milli_idr
         FROM stock_opname_items soi
         INNER JOIN ingredients i ON i.id = soi.ingredient_id
         WHERE soi.opname_id = ?
         ORDER BY soi.id ASC`,
      );

      res.json({
        opnames: opnames.map((o) => {
          const itemRows = itemsStmt.all(o.id) as Array<{
            id: number;
            opname_id: number;
            ingredient_id: number;
            ingredient_sku: string;
            ingredient_name: string;
            base_unit_code: string;
            system_stock: number;
            physical_stock: number;
            discrepancy: number;
            reason: string;
            cost_milli_idr: number;
          }>;
          return {
            id: o.id,
            opnameNumber: o.opname_number,
            status: o.status,
            notes: o.notes,
            itemCount: o.item_count,
            totalVarianceItems: o.total_variance_items,
            actorName: o.actor_name,
            createdAt: o.created_at,
            items: itemRows.map((it) => ({
              id: it.id,
              opnameId: it.opname_id,
              ingredientId: it.ingredient_id,
              ingredientSku: it.ingredient_sku,
              ingredientName: it.ingredient_name,
              baseUnitCode: it.base_unit_code,
              systemStock: it.system_stock,
              physicalStock: it.physical_stock,
              discrepancy: it.discrepancy,
              reason: it.reason,
              costMilliIdr: canSeeCost ? it.cost_milli_idr : null,
            })),
          };
        }),
      });
    } catch (error) {
      console.error('List stock opnames failed:', error);
      res.status(500).json({ error: 'Gagal memuat riwayat stock opname.' });
    }
  },
);

inventoryOpsRouter.post('/opnames', requirePermission('inventory.opname'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { notes, items } = req.body ?? {};
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan stock opname', 300);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu bahan baku untuk dilakukan stock opname.' });
      return;
    }

    const db = getDb();
    const result = withTransaction(db, () => {
      const now = new Date().toISOString();
      const opnameNumber = generateDailyOpnameNumber(db);
      const selectIng = db.prepare(
        `SELECT i.id, i.name, i.current_stock, i.avg_cost_milli_idr, u.code AS base_unit_code
         FROM ingredients i
         INNER JOIN units u ON u.id = i.base_unit_id
         WHERE i.id = ? AND i.is_archived = 0`,
      );

      const seenIngIds = new Set<number>();
      const prepared: Array<{
        ingredientId: number;
        ingredientName: string;
        baseUnitCode: string;
        systemStock: number;
        physicalStock: number;
        discrepancy: number;
        reason: string;
        avgCostMilliIdr: number;
      }> = [];

      for (const raw of items) {
        const ingredientId = Number(raw?.ingredientId);
        const physicalStock = Number(raw?.physicalStock);
        const reasonCheck = validateTextMaxLength(raw?.reason ?? '', 'Alasan selisih item opname', 200);
        if (!reasonCheck.ok) {
          throw Object.assign(new Error(reasonCheck.error), { statusCode: 400 });
        }
        if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
          throw Object.assign(new Error('Terdapat ID bahan baku yang tidak valid pada daftar opname.'), {
            statusCode: 400,
          });
        }
        if (seenIngIds.has(ingredientId)) {
          throw Object.assign(new Error('Bahan baku duplikat tidak diperbolehkan dalam satu dokumen opname.'), {
            statusCode: 400,
          });
        }
        seenIngIds.add(ingredientId);

        if (!Number.isFinite(physicalStock) || physicalStock < 0) {
          throw Object.assign(new Error('Stok fisik opname harus berupa angka non-negatif.'), { statusCode: 400 });
        }

        const ing = selectIng.get(ingredientId) as
          | {
              id: number;
              name: string;
              current_stock: number;
              avg_cost_milli_idr: number;
              base_unit_code: string;
            }
          | undefined;
        if (!ing) {
          throw Object.assign(new Error('Salah satu bahan baku tidak ditemukan atau sudah diarsipkan.'), {
            statusCode: 404,
          });
        }

        const systemStock = roundQuantity(ing.current_stock);
        const cleanPhysical = roundQuantity(physicalStock);
        const discrepancy = computeOpnameDiscrepancy(systemStock, cleanPhysical);

        if (Math.abs(discrepancy) > 1e-9 && (!reasonCheck.value || reasonCheck.value.length < 3)) {
          throw Object.assign(
            new Error(
              `Bahan "${ing.name}" memiliki selisih (${discrepancy} ${ing.base_unit_code}). Wajib mengisi alasan selisih minimal 3 karakter pada item tersebut.`,
            ),
            { statusCode: 400 },
          );
        }

        prepared.push({
          ingredientId: ing.id,
          ingredientName: ing.name,
          baseUnitCode: ing.base_unit_code,
          systemStock,
          physicalStock: cleanPhysical,
          discrepancy,
          reason: reasonCheck.value || 'Sesuai stok sistem',
          avgCostMilliIdr: ing.avg_cost_milli_idr,
        });
      }

      const varianceItemsCount = prepared.filter((p) => Math.abs(p.discrepancy) > 1e-9).length;
      const opInfo = db
        .prepare(
          `INSERT INTO stock_opnames (opname_number, status, notes, item_count, total_variance_items, actor_id, actor_name, created_at)
           VALUES (?, 'completed', ?, ?, ?, ?, ?, ?)`,
        )
        .run(opnameNumber, notesCheck.value, prepared.length, varianceItemsCount, actor.id, actor.fullName, now);

      const opnameId = Number(opInfo.lastInsertRowid);
      const insertItem = db.prepare(
        `INSERT INTO stock_opname_items (
           opname_id, ingredient_id, ingredient_name, base_unit_code,
           system_stock, physical_stock, discrepancy, reason, cost_milli_idr
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const updateIng = db.prepare('UPDATE ingredients SET current_stock = ?, updated_at = ? WHERE id = ?');
      const insertMovement = db.prepare(
        `INSERT INTO stock_movements (
           ingredient_id, movement_type, quantity_delta_base, stock_before, stock_after,
           unit_cost_milli_idr, total_cost_milli_idr, reference_type, reference_id, reference_code,
           notes, actor_id, actor_name, created_at
         ) VALUES (?, 'opname_adjustment', ?, ?, ?, ?, ?, 'stock_opname', ?, ?, ?, ?, ?, ?)`,
      );

      let totalLossMilliIdr = 0;
      let totalGainMilliIdr = 0;

      for (const line of prepared) {
        const varianceCostMilli = computeLineCostMilliIdr(Math.abs(line.discrepancy), line.avgCostMilliIdr);
        insertItem.run(
          opnameId,
          line.ingredientId,
          line.ingredientName,
          line.baseUnitCode,
          line.systemStock,
          line.physicalStock,
          line.discrepancy,
          line.reason,
          varianceCostMilli,
        );

        if (Math.abs(line.discrepancy) > 1e-9) {
          updateIng.run(line.physicalStock, now, line.ingredientId);
          insertMovement.run(
            line.ingredientId,
            line.discrepancy,
            line.systemStock,
            line.physicalStock,
            line.avgCostMilliIdr,
            varianceCostMilli,
            String(opnameId),
            opnameNumber,
            `Penyesuaian Stock Opname ${opnameNumber}: ${line.reason}`,
            actor.id,
            actor.fullName,
            now,
          );
          if (line.discrepancy < 0) {
            totalLossMilliIdr += varianceCostMilli;
          } else {
            totalGainMilliIdr += varianceCostMilli;
          }
        }
      }

      postStockOpnameJournal(db, {
        opnameId,
        opnameNumber,
        totalLossIdr: Math.round(totalLossMilliIdr / 1000),
        totalGainIdr: Math.round(totalGainMilliIdr / 1000),
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        createdAt: now,
      });

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'STOCK_OPNAME_COMPLETED',
        entityType: 'stock_opname',
        entityId: opnameId,
        summary: `Menyelesaikan Stock Opname ${opnameNumber} (${prepared.length} bahan diperiksa, ${varianceItemsCount} selisih disesuaikan)`,
        after: {
          opnameNumber,
          itemCount: prepared.length,
          totalVarianceItems: varianceItemsCount,
          notes: notesCheck.value,
        },
      });

      return { id: opnameId, opnameNumber, itemCount: prepared.length, totalVarianceItems: varianceItemsCount };
    });

    res.status(201).json({
      opname: result,
      message: `Stock Opname ${result.opnameNumber} berhasil disimpan (${result.totalVarianceItems} item disesuaikan).`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Create stock opname failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal menyimpan hasil stock opname.',
    });
  }
});
