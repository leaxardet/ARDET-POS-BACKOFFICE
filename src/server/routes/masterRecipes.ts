import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  computeLineCostMilliIdr,
  determineRecipeVersionStatus,
  milliIdrToIdr,
  validateConversionPrecision,
  validatePositiveNumber,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const masterRecipesRouter = Router();
masterRecipesRouter.use(requireAuth);

/**
 * Automatically promotes scheduled recipe versions whose effective_from timestamp has arrived.
 * Preserves the scheduled effective_from date while superseding previous active/bypassed versions.
 */
export function promoteDueScheduledRecipeVersions(
  db: DatabaseSync,
  nowIso: string = new Date().toISOString(),
  insideTransaction = false,
): number {
  const dueRows = db
    .prepare(
      `SELECT rv.id, rv.recipe_id, rv.version_number, rv.effective_from, r.name AS recipe_name
       FROM recipe_versions rv
       INNER JOIN recipes r ON r.id = rv.recipe_id
       WHERE rv.status = 'scheduled' AND rv.effective_from <= ?
       ORDER BY rv.recipe_id ASC, rv.effective_from DESC, rv.version_number DESC`,
    )
    .all(nowIso) as Array<{
    id: number;
    recipe_id: number;
    version_number: number;
    effective_from: string;
    recipe_name: string;
  }>;

  if (dueRows.length === 0) {
    return 0;
  }

  const latestDueByRecipe = new Map<
    number,
    { id: number; versionNumber: number; effectiveFrom: string; recipeName: string; skippedIds: number[] }
  >();

  for (const row of dueRows) {
    const existing = latestDueByRecipe.get(row.recipe_id);
    if (!existing) {
      latestDueByRecipe.set(row.recipe_id, {
        id: row.id,
        versionNumber: row.version_number,
        effectiveFrom: row.effective_from,
        recipeName: row.recipe_name,
        skippedIds: [],
      });
    } else {
      existing.skippedIds.push(row.id);
    }
  }

  const applyPromotions = () => {
    const supersedeActive = db.prepare(
      `UPDATE recipe_versions SET status = 'superseded' WHERE recipe_id = ? AND status = 'active'`,
    );
    const supersedeById = db.prepare(`UPDATE recipe_versions SET status = 'superseded' WHERE id = ?`);
    const activateVer = db.prepare(`UPDATE recipe_versions SET status = 'active' WHERE id = ?`);
    const touchRecipe = db.prepare(`UPDATE recipes SET updated_at = ? WHERE id = ?`);

    for (const [recipeId, target] of latestDueByRecipe.entries()) {
      const prevActive = db
        .prepare(`SELECT id, version_number FROM recipe_versions WHERE recipe_id = ? AND status = 'active'`)
        .get(recipeId) as { id: number; version_number: number } | undefined;

      supersedeActive.run(recipeId);
      for (const skippedId of target.skippedIds) {
        supersedeById.run(skippedId);
      }
      activateVer.run(target.id);
      touchRecipe.run(nowIso, recipeId);

      recordAuditLog(db, {
        actorId: null,
        actorName: 'Sistem (Jadwal Otomatis)',
        actorRole: 'system',
        action: 'RECIPE_VERSION_AUTO_ACTIVATED',
        entityType: 'recipe',
        entityId: recipeId,
        summary: `Mengaktifkan otomatis ${target.recipeName} v${target.versionNumber} sesuai tanggal berlaku (${target.effectiveFrom})`,
        before: prevActive ? { activeVersionId: prevActive.id, activeVersionNumber: prevActive.version_number } : null,
        after: {
          activeVersionId: target.id,
          activeVersionNumber: target.versionNumber,
          effectiveFrom: target.effectiveFrom,
        },
      });
    }
  };

  if (insideTransaction) {
    applyPromotions();
  } else {
    withTransaction(db, applyPromotions);
  }

  return latestDueByRecipe.size;
}

masterRecipesRouter.get(
  '/',
  requireAnyPermission(['recipes.view', 'recipes.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      promoteDueScheduledRecipeVersions(db);

      const recipeRows = db
        .prepare(
          `SELECT r.id, r.product_id, p.name AS product_name, p.sku AS product_sku,
                  p.selling_price_idr, r.variant_id, pv.name AS variant_name,
                  pv.price_idr AS variant_price_idr, r.name, r.notes, r.is_active,
                  r.created_at, r.updated_at
           FROM recipes r
           INNER JOIN products p ON p.id = r.product_id
           LEFT JOIN product_variants pv ON pv.id = r.variant_id
           ORDER BY r.is_active DESC, p.name ASC, r.id ASC`,
        )
        .all() as Array<{
        id: number;
        product_id: number;
        product_name: string;
        product_sku: string;
        selling_price_idr: number;
        variant_id: number | null;
        variant_name: string | null;
        variant_price_idr: number | null;
        name: string;
        notes: string;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;

      const versionRows = db
        .prepare(
          `SELECT id, recipe_id, version_number, effective_from, notes, status, created_by_name, created_at
           FROM recipe_versions
           ORDER BY version_number DESC`,
        )
        .all() as Array<{
        id: number;
        recipe_id: number;
        version_number: number;
        effective_from: string;
        notes: string;
        status: 'active' | 'scheduled' | 'superseded';
        created_by_name: string;
        created_at: string;
      }>;

      const itemRows = db
        .prepare(
          `SELECT ri.id, ri.recipe_version_id, ri.ingredient_id,
                  i.name AS ingredient_name, i.sku AS ingredient_sku,
                  i.base_unit_id, bu.code AS base_unit_code,
                  ri.quantity, ri.unit_id, u.code AS unit_code,
                  ri.quantity_in_base_unit, i.avg_cost_milli_idr, ri.notes
           FROM recipe_items ri
           INNER JOIN ingredients i ON i.id = ri.ingredient_id
           INNER JOIN units bu ON bu.id = i.base_unit_id
           INNER JOIN units u ON u.id = ri.unit_id
           ORDER BY ri.id ASC`,
        )
        .all() as Array<{
        id: number;
        recipe_version_id: number;
        ingredient_id: number;
        ingredient_name: string;
        ingredient_sku: string;
        base_unit_id: number;
        base_unit_code: string;
        quantity: number;
        unit_id: number;
        unit_code: string;
        quantity_in_base_unit: number;
        avg_cost_milli_idr: number;
        notes: string;
      }>;

      const itemsByVersion = new Map<number, typeof itemRows>();
      for (const item of itemRows) {
        const list = itemsByVersion.get(item.recipe_version_id) ?? [];
        list.push(item);
        itemsByVersion.set(item.recipe_version_id, list);
      }

      const versionsByRecipe = new Map<
        number,
        Array<{
          id: number;
          recipeId: number;
          versionNumber: number;
          effectiveFrom: string;
          notes: string;
          status: 'active' | 'scheduled' | 'superseded';
          createdByName: string;
          createdAt: string;
          estimatedCostIdr: number;
          items: Array<{
            id: number;
            recipeVersionId: number;
            ingredientId: number;
            ingredientName: string;
            ingredientSku: string;
            baseUnitId: number;
            baseUnitCode: string;
            quantity: number;
            unitId: number;
            unitCode: string;
            quantityInBaseUnit: number;
            avgCostMilliIdr: number;
            lineCostMilliIdr: number;
            notes: string;
          }>;
        }>
      >();

      for (const ver of versionRows) {
        const rawItems = itemsByVersion.get(ver.id) ?? [];
        let totalMilli = 0;
        const mappedItems = rawItems.map((ri) => {
          const lineCostMilliIdr = computeLineCostMilliIdr(ri.quantity_in_base_unit, ri.avg_cost_milli_idr);
          totalMilli += lineCostMilliIdr;
          return {
            id: ri.id,
            recipeVersionId: ri.recipe_version_id,
            ingredientId: ri.ingredient_id,
            ingredientName: ri.ingredient_name,
            ingredientSku: ri.ingredient_sku,
            baseUnitId: ri.base_unit_id,
            baseUnitCode: ri.base_unit_code,
            quantity: ri.quantity,
            unitId: ri.unit_id,
            unitCode: ri.unit_code,
            quantityInBaseUnit: ri.quantity_in_base_unit,
            avgCostMilliIdr: ri.avg_cost_milli_idr,
            lineCostMilliIdr,
            notes: ri.notes,
          };
        });

        const list = versionsByRecipe.get(ver.recipe_id) ?? [];
        list.push({
          id: ver.id,
          recipeId: ver.recipe_id,
          versionNumber: ver.version_number,
          effectiveFrom: ver.effective_from,
          notes: ver.notes,
          status: ver.status,
          createdByName: ver.created_by_name,
          createdAt: ver.created_at,
          estimatedCostIdr: milliIdrToIdr(totalMilli),
          items: mappedItems,
        });
        versionsByRecipe.set(ver.recipe_id, list);
      }

      res.json({
        recipes: recipeRows.map((r) => {
          const versions = versionsByRecipe.get(r.id) ?? [];
          const activeVersion = versions.find((v) => v.status === 'active') ?? versions[0] ?? null;
          return {
            id: r.id,
            productId: r.product_id,
            productName: r.product_name,
            productSku: r.product_sku,
            sellingPriceIdr: r.selling_price_idr,
            variantId: r.variant_id,
            variantName: r.variant_name,
            variantPriceIdr: r.variant_price_idr,
            name: r.name,
            notes: r.notes,
            isActive: r.is_active === 1,
            activeVersion,
            versions,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          };
        }),
      });
    } catch (error) {
      console.error('List recipes failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar resep.' });
    }
  },
);

masterRecipesRouter.post('/', requirePermission('recipes.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { productId, variantId, name, notes, effectiveFrom, versionNotes, items } = req.body ?? {};
    const prodId = Number(productId);
    const varId = variantId === null || variantId === undefined || variantId === '' ? null : Number(variantId);

    if (!Number.isInteger(prodId) || prodId <= 0) {
      res.status(400).json({ error: 'Produk untuk resep wajib dipilih.' });
      return;
    }
    if (varId !== null && (!Number.isInteger(varId) || varId <= 0)) {
      res.status(400).json({ error: 'Varian produk tidak valid.' });
      return;
    }
    if (!Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: 'Resep wajib memiliki minimal 1 bahan baku.' });
      return;
    }

    const recipeNotesCheck = validateTextMaxLength(notes, 'Catatan resep', 300);
    const versionNotesCheck = validateTextMaxLength(versionNotes, 'Catatan versi resep', 300);
    const customNameCheck = validateTextMaxLength(name, 'Nama resep', 100);
    if (!customNameCheck.ok) {
      res.status(400).json({ error: customNameCheck.error });
      return;
    }
    if (!recipeNotesCheck.ok) {
      res.status(400).json({ error: recipeNotesCheck.error });
      return;
    }
    if (!versionNotesCheck.ok) {
      res.status(400).json({ error: versionNotesCheck.error });
      return;
    }

    if (effectiveFrom !== undefined && effectiveFrom !== '' && Number.isNaN(Date.parse(String(effectiveFrom)))) {
      res.status(400).json({ error: 'Tanggal mulai berlaku versi tidak valid.' });
      return;
    }
    const effectiveIso =
      typeof effectiveFrom === 'string' && !Number.isNaN(Date.parse(effectiveFrom))
        ? new Date(effectiveFrom).toISOString()
        : new Date().toISOString();

    const db = getDb();
    promoteDueScheduledRecipeVersions(db);

    const product = db
      .prepare('SELECT id, name, sku, is_archived FROM products WHERE id = ?')
      .get(prodId) as { id: number; name: string; sku: string; is_archived: number } | undefined;
    if (!product) {
      res.status(404).json({ error: 'Produk tidak ditemukan.' });
      return;
    }
    if (product.is_archived === 1) {
      res.status(400).json({ error: 'Produk yang sudah diarsipkan tidak dapat dibuatkan atau diperbarui resepnya.' });
      return;
    }

    let variantName: string | null = null;
    if (varId !== null) {
      const variant = db
        .prepare('SELECT id, name, is_archived FROM product_variants WHERE id = ? AND product_id = ?')
        .get(varId, prodId) as { id: number; name: string; is_archived: number } | undefined;
      if (!variant) {
        res.status(400).json({ error: 'Varian tidak sesuai dengan produk yang dipilih.' });
        return;
      }
      if (variant.is_archived === 1) {
        res.status(400).json({ error: 'Varian produk yang sudah diarsipkan tidak dapat dibuatkan resep.' });
        return;
      }
      variantName = variant.name;
    }

    const conversionRows = db
      .prepare('SELECT from_unit_id, to_unit_id, multiplier, is_active FROM unit_conversions WHERE is_active = 1')
      .all() as Array<{ from_unit_id: number; to_unit_id: number; multiplier: number; is_active: number }>;
    const conversions = conversionRows.map((c) => ({
      fromUnitId: c.from_unit_id,
      toUnitId: c.to_unit_id,
      multiplier: c.multiplier,
      isActive: c.is_active === 1,
    }));

    const parsedItems: Array<{
      ingredientId: number;
      ingredientName: string;
      quantity: number;
      unitId: number;
      quantityInBaseUnit: number;
      notes: string;
    }> = [];
    const seenIngredients = new Set<number>();

    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') {
        res.status(400).json({ error: 'Format baris bahan resep tidak valid.' });
        return;
      }
      const rec = rawItem as Record<string, unknown>;
      const ingId = Number(rec['ingredientId']);
      const uId = Number(rec['unitId']);
      const qtyCheck = validatePositiveNumber(rec['quantity'], 'Takaran bahan');
      const itemNotesCheck = validateTextMaxLength(rec['notes'], 'Catatan bahan resep', 200);

      if (!Number.isInteger(ingId) || ingId <= 0 || !Number.isInteger(uId) || uId <= 0) {
        res.status(400).json({ error: 'Bahan baku dan satuan wajib dipilih pada setiap baris.' });
        return;
      }
      if (!qtyCheck.ok) {
        res.status(400).json({ error: qtyCheck.error });
        return;
      }
      if (!itemNotesCheck.ok) {
        res.status(400).json({ error: itemNotesCheck.error });
        return;
      }
      if (seenIngredients.has(ingId)) {
        res.status(400).json({ error: 'Satu bahan baku tidak boleh diduplikasi dalam versi resep yang sama.' });
        return;
      }

      const ing = db
        .prepare('SELECT id, name, base_unit_id, is_archived FROM ingredients WHERE id = ?')
        .get(ingId) as { id: number; name: string; base_unit_id: number; is_archived: number } | undefined;
      if (!ing || ing.is_archived === 1) {
        res.status(400).json({ error: 'Terdapat bahan baku yang tidak ditemukan atau sudah diarsipkan.' });
        return;
      }

      const unit = db.prepare('SELECT id, code, is_active FROM units WHERE id = ?').get(uId) as
        | { id: number; code: string; is_active: number }
        | undefined;
      if (!unit || unit.is_active !== 1) {
        res.status(400).json({ error: `Satuan pada bahan "${ing.name}" tidak valid atau nonaktif.` });
        return;
      }

      const converted = validateConversionPrecision(qtyCheck.value, uId, ing.base_unit_id, conversions);
      if (!converted.ok) {
        res.status(400).json({
          error: `Konversi satuan gagal untuk "${ing.name}": ${converted.error}`,
        });
        return;
      }

      seenIngredients.add(ingId);
      parsedItems.push({
        ingredientId: ingId,
        ingredientName: ing.name,
        quantity: qtyCheck.value,
        unitId: uId,
        quantityInBaseUnit: converted.quantity,
        notes: itemNotesCheck.value,
      });
    }

    const recipeDisplayName = customNameCheck.value
      ? customNameCheck.value
      : variantName
        ? `Resep ${product.name} (${variantName})`
        : `Resep ${product.name}`;
    const now = new Date().toISOString();
    const versionStatus = determineRecipeVersionStatus({ effectiveFrom: effectiveIso, referenceTime: now });

    const result = withTransaction(db, () => {
      const existingRecipe = db
        .prepare(
          `SELECT id FROM recipes WHERE product_id = ? AND COALESCE(variant_id, 0) = COALESCE(?, 0)`,
        )
        .get(prodId, varId) as { id: number } | undefined;

      let recipeId: number;
      let nextVersionNumber = 1;

      if (existingRecipe) {
        recipeId = existingRecipe.id;
        db.prepare('UPDATE recipes SET name = ?, notes = ?, is_active = 1, updated_at = ? WHERE id = ?').run(
          recipeDisplayName,
          recipeNotesCheck.value,
          now,
          recipeId,
        );
        const maxRow = db
          .prepare('SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM recipe_versions WHERE recipe_id = ?')
          .get(recipeId) as { max_ver: number };
        nextVersionNumber = maxRow.max_ver + 1;

        if (versionStatus === 'active') {
          db.prepare(
            `UPDATE recipe_versions SET status = 'superseded' WHERE recipe_id = ? AND status = 'active'`,
          ).run(recipeId);
        }
      } else {
        const info = db
          .prepare(
            `INSERT INTO recipes (product_id, variant_id, name, notes, is_active, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
          )
          .run(prodId, varId, recipeDisplayName, recipeNotesCheck.value, actor.id, now, now);
        recipeId = Number(info.lastInsertRowid);
      }

      const verInfo = db
        .prepare(
          `INSERT INTO recipe_versions (recipe_id, version_number, effective_from, notes, status, created_by, created_by_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          recipeId,
          nextVersionNumber,
          effectiveIso,
          versionNotesCheck.value,
          versionStatus,
          actor.id,
          actor.fullName,
          now,
        );
      const versionId = Number(verInfo.lastInsertRowid);

      const insertItem = db.prepare(
        `INSERT INTO recipe_items (recipe_version_id, ingredient_id, quantity, unit_id, quantity_in_base_unit, notes)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const item of parsedItems) {
        insertItem.run(versionId, item.ingredientId, item.quantity, item.unitId, item.quantityInBaseUnit, item.notes);
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'RECIPE_VERSION_CREATED',
        entityType: 'recipe',
        entityId: recipeId,
        summary: `Menyimpan ${recipeDisplayName} v${nextVersionNumber} (${versionStatus}, ${parsedItems.length} bahan)`,
        after: {
          recipeId,
          productId: prodId,
          variantId: varId,
          name: recipeDisplayName,
          versionNumber: nextVersionNumber,
          status: versionStatus,
          effectiveFrom: effectiveIso,
          itemsCount: parsedItems.length,
        },
      });

      return { recipeId, versionId, versionNumber: nextVersionNumber, status: versionStatus };
    });

    res.status(201).json({
      ...result,
      message: `Versi resep v${result.versionNumber} berhasil disimpan (${result.status === 'active' ? 'Aktif' : 'Terjadwal'}).`,
    });
  } catch (error) {
    console.error('Create recipe version failed:', error);
    res.status(500).json({ error: 'Gagal menyimpan versi resep.' });
  }
});

masterRecipesRouter.patch('/:id', requirePermission('recipes.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const recipeId = Number(req.params['id']);
    if (!Number.isInteger(recipeId) || recipeId <= 0) {
      res.status(400).json({ error: 'ID resep tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id, name, is_active FROM recipes WHERE id = ?')
      .get(recipeId) as { id: number; name: string; is_active: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Resep tidak ditemukan.' });
      return;
    }

    const { isActive, activateVersionId } = req.body ?? {};
    const now = new Date().toISOString();

    withTransaction(db, () => {
      const prevActiveVer = db
        .prepare(`SELECT id, version_number FROM recipe_versions WHERE recipe_id = ? AND status = 'active'`)
        .get(recipeId) as { id: number; version_number: number } | undefined;

      if (typeof isActive === 'boolean') {
        db.prepare('UPDATE recipes SET is_active = ?, updated_at = ? WHERE id = ?').run(
          isActive ? 1 : 0,
          now,
          recipeId,
        );
      }

      let activatedVersionNumber: number | null = null;
      if (activateVersionId !== undefined) {
        const verId = Number(activateVersionId);
        const ver = db
          .prepare('SELECT id, version_number FROM recipe_versions WHERE id = ? AND recipe_id = ?')
          .get(verId, recipeId) as { id: number; version_number: number } | undefined;
        if (!ver) {
          throw new Error('VERSION_NOT_FOUND');
        }
        activatedVersionNumber = ver.version_number;
        db.prepare(`UPDATE recipe_versions SET status = 'superseded' WHERE recipe_id = ? AND status = 'active'`).run(
          recipeId,
        );
        db.prepare(`UPDATE recipe_versions SET status = 'active', effective_from = ? WHERE id = ?`).run(now, ver.id);
        db.prepare(`UPDATE recipes SET updated_at = ? WHERE id = ?`).run(now, recipeId);
      }

      const nextIsActive = typeof isActive === 'boolean' ? isActive : existing.is_active === 1;
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'RECIPE_UPDATED',
        entityType: 'recipe',
        entityId: recipeId,
        summary: `Memperbarui status resep "${existing.name}"`,
        before: {
          isActive: existing.is_active === 1,
          activeVersionId: prevActiveVer?.id ?? null,
          activeVersionNumber: prevActiveVer?.version_number ?? null,
        },
        after: {
          isActive: nextIsActive,
          activeVersionId: activateVersionId !== undefined ? Number(activateVersionId) : prevActiveVer?.id ?? null,
          activeVersionNumber: activatedVersionNumber ?? prevActiveVer?.version_number ?? null,
        },
      });
    });

    res.json({ message: 'Status resep berhasil diperbarui.' });
  } catch (error) {
    if (error instanceof Error && error.message === 'VERSION_NOT_FOUND') {
      res.status(404).json({ error: 'Versi resep tidak ditemukan.' });
      return;
    }
    console.error('Update recipe failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui resep.' });
  }
});
