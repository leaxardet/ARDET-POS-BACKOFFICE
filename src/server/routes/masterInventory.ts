import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  canViewIngredientCost,
  convertUnitQuantity,
  idrToMilliIdr,
  isUnitCategoryConversionAllowed,
  normalizeSku,
  validateConversionPrecision,
  validateNonNegativeInteger,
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

export const masterInventoryRouter = Router();
masterInventoryRouter.use(requireAuth);

const ALLOWED_UNIT_CATEGORIES = new Set(['weight', 'volume', 'count']);
const MAX_CONVERSION_MULTIPLIER = 1_000_000;

// --- UNITS ---
masterInventoryRouter.get(
  '/units',
  requireAnyPermission([
    'inventory.view',
    'inventory.manage',
    'inventory.opname',
    'recipes.view',
    'recipes.manage',
    'purchasing.view',
    'purchasing.manage',
  ]),
  (_req, res) => {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT id, code, name, category, is_base, is_active, created_at, updated_at
           FROM units
           ORDER BY category ASC, is_base DESC, code ASC`,
        )
        .all() as Array<{
        id: number;
        code: string;
        name: string;
        category: 'weight' | 'volume' | 'count';
        is_base: number;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;

      res.json({
        units: rows.map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          category: r.category,
          isBase: r.is_base === 1,
          isActive: r.is_active === 1,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List units failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar satuan.' });
    }
  },
);

masterInventoryRouter.post('/units', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { code, name, category, isBase } = req.body ?? {};
    const cleanCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '') : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanCat = typeof category === 'string' ? category.trim().toLowerCase() : '';

    if (!cleanCode || cleanCode.length > 16 || !/^[A-Za-z0-9_-]+$/.test(cleanCode)) {
      res.status(400).json({ error: 'Kode satuan harus 1–16 karakter alfanumerik (misal: btl, cup, sachet).' });
      return;
    }
    if (cleanName.length < 2 || cleanName.length > 40) {
      res.status(400).json({ error: 'Nama satuan harus 2–40 karakter.' });
      return;
    }
    if (!ALLOWED_UNIT_CATEGORIES.has(cleanCat)) {
      res.status(400).json({ error: 'Kategori satuan harus weight, volume, atau count.' });
      return;
    }

    const db = getDb();
    const dup = db.prepare('SELECT id FROM units WHERE LOWER(code) = LOWER(?)').get(cleanCode);
    if (dup) {
      res.status(409).json({ error: `Kode satuan "${cleanCode}" sudah terdaftar.` });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO units (code, name, category, is_base, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(cleanCode, cleanName, cleanCat, isBase ? 1 : 0, now, now);

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'UNIT_CREATED',
        entityType: 'unit',
        entityId: id,
        summary: `Menambahkan satuan "${cleanName}" (${cleanCode})`,
        after: { code: cleanCode, name: cleanName, category: cleanCat, isActive: true },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Satuan berhasil ditambahkan.' });
  } catch (error) {
    console.error('Create unit failed:', error);
    res.status(500).json({ error: 'Gagal membuat satuan.' });
  }
});

masterInventoryRouter.patch('/units/:id', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const unitId = Number(req.params['id']);
    if (!Number.isInteger(unitId) || unitId <= 0) {
      res.status(400).json({ error: 'ID satuan tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id, code, name, category, is_base, is_active FROM units WHERE id = ?')
      .get(unitId) as
      | { id: number; code: string; name: string; category: string; is_base: number; is_active: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Satuan tidak ditemukan.' });
      return;
    }

    const { name, isActive } = req.body ?? {};
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    if (nextName.length < 2 || nextName.length > 40) {
      res.status(400).json({ error: 'Nama satuan harus 2–40 karakter.' });
      return;
    }

    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;

    if (nextActive === 0 && existing.is_active === 1) {
      const ingUsingUnit = db
        .prepare('SELECT COUNT(*) AS cnt FROM ingredients WHERE base_unit_id = ? AND is_archived = 0')
        .get(unitId) as { cnt: number };
      if (ingUsingUnit.cnt > 0) {
        res.status(409).json({
          error: `Satuan "${existing.code}" tidak dapat dinonaktifkan karena masih menjadi satuan dasar untuk ${ingUsingUnit.cnt} bahan baku aktif.`,
        });
        return;
      }

      const recipeUsingUnit = db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM recipe_items ri
           INNER JOIN recipe_versions rv ON rv.id = ri.recipe_version_id
           WHERE ri.unit_id = ? AND rv.status IN ('active', 'scheduled')`,
        )
        .get(unitId) as { cnt: number };
      if (recipeUsingUnit.cnt > 0) {
        res.status(409).json({
          error: `Satuan "${existing.code}" tidak dapat dinonaktifkan karena masih digunakan oleh komposisi resep aktif/terjadwal.`,
        });
        return;
      }
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('UPDATE units SET name = ?, is_active = ?, updated_at = ? WHERE id = ?').run(
        nextName,
        nextActive,
        now,
        unitId,
      );

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'UNIT_UPDATED',
        entityType: 'unit',
        entityId: unitId,
        summary: `Memperbarui satuan "${nextName}" (${existing.code}) (${nextActive === 1 ? 'Aktif' : 'Nonaktif'})`,
        before: { name: existing.name, isActive: existing.is_active === 1 },
        after: { name: nextName, isActive: nextActive === 1 },
      });
    });

    res.json({ message: 'Satuan berhasil diperbarui.' });
  } catch (error) {
    console.error('Update unit failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui satuan.' });
  }
});

// --- UNIT CONVERSIONS ---
masterInventoryRouter.get(
  '/unit-conversions',
  requireAnyPermission(['inventory.view', 'inventory.manage', 'inventory.opname', 'recipes.view', 'recipes.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT uc.id, uc.from_unit_id, uf.code AS from_code, uf.name AS from_name,
                  uc.to_unit_id, ut.code AS to_code, ut.name AS to_name,
                  uc.multiplier, uc.is_active, uc.created_at, uc.updated_at
           FROM unit_conversions uc
           INNER JOIN units uf ON uf.id = uc.from_unit_id
           INNER JOIN units ut ON ut.id = uc.to_unit_id
           ORDER BY uc.is_active DESC, uf.code ASC, ut.code ASC`,
        )
        .all() as Array<{
        id: number;
        from_unit_id: number;
        from_code: string;
        from_name: string;
        to_unit_id: number;
        to_code: string;
        to_name: string;
        multiplier: number;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>;

      res.json({
        conversions: rows.map((r) => ({
          id: r.id,
          fromUnitId: r.from_unit_id,
          fromUnitCode: r.from_code,
          fromUnitName: r.from_name,
          toUnitId: r.to_unit_id,
          toUnitCode: r.to_code,
          toUnitName: r.to_name,
          multiplier: r.multiplier,
          isActive: r.is_active === 1,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List unit conversions failed:', error);
      res.status(500).json({ error: 'Gagal memuat aturan konversi satuan.' });
    }
  },
);

masterInventoryRouter.post('/unit-conversions', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { fromUnitId, toUnitId, multiplier } = req.body ?? {};
    const fromId = Number(fromUnitId);
    const toId = Number(toUnitId);
    const multCheck = validatePositiveNumber(multiplier, 'Faktor pengali konversi');

    if (!Number.isInteger(fromId) || !Number.isInteger(toId) || fromId <= 0 || toId <= 0) {
      res.status(400).json({ error: 'Satuan asal dan tujuan wajib dipilih.' });
      return;
    }
    if (fromId === toId) {
      res.status(400).json({ error: 'Satuan asal dan satuan tujuan harus berbeda.' });
      return;
    }
    if (!multCheck.ok) {
      res.status(400).json({ error: multCheck.error });
      return;
    }
    if (multCheck.value > MAX_CONVERSION_MULTIPLIER) {
      res.status(400).json({ error: 'Faktor pengali konversi maksimal 1.000.000.' });
      return;
    }

    const db = getDb();
    const fromUnit = db.prepare('SELECT id, code, category, is_active FROM units WHERE id = ?').get(fromId) as
      | { id: number; code: string; category: 'weight' | 'volume' | 'count'; is_active: number }
      | undefined;
    const toUnit = db.prepare('SELECT id, code, category, is_active FROM units WHERE id = ?').get(toId) as
      | { id: number; code: string; category: 'weight' | 'volume' | 'count'; is_active: number }
      | undefined;
    if (!fromUnit || !toUnit) {
      res.status(400).json({ error: 'Salah satu satuan tidak ditemukan.' });
      return;
    }
    if (fromUnit.is_active !== 1 || toUnit.is_active !== 1) {
      res.status(400).json({ error: 'Satuan yang sudah dinonaktifkan tidak dapat digunakan pada aturan konversi.' });
      return;
    }
    if (!isUnitCategoryConversionAllowed(fromUnit.category, toUnit.category)) {
      res.status(400).json({
        error: `Konversi lintas dimensi antara satuan berat (${fromUnit.code}) dan volume (${toUnit.code}) tidak valid.`,
      });
      return;
    }

    const dup = db
      .prepare(
        `SELECT id FROM unit_conversions
         WHERE (from_unit_id = ? AND to_unit_id = ?) OR (from_unit_id = ? AND to_unit_id = ?)`,
      )
      .get(fromId, toId, toId, fromId);
    if (dup) {
      res.status(409).json({
        error: `Konversi antara "${fromUnit.code}" dan "${toUnit.code}" sudah terdaftar. Edit aturan yang ada jika ingin mengubah faktornya.`,
      });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO unit_conversions (from_unit_id, to_unit_id, multiplier, is_active, created_at, updated_at)
           VALUES (?, ?, ?, 1, ?, ?)`,
        )
        .run(fromId, toId, multCheck.value, now, now);

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'UNIT_CONVERSION_CREATED',
        entityType: 'unit_conversion',
        entityId: id,
        summary: `Menambahkan konversi satuan: 1 ${fromUnit.code} = ${multCheck.value} ${toUnit.code}`,
        after: {
          fromUnitCode: fromUnit.code,
          toUnitCode: toUnit.code,
          multiplier: multCheck.value,
          isActive: true,
        },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Konversi satuan berhasil disimpan.' });
  } catch (error) {
    console.error('Create unit conversion failed:', error);
    res.status(500).json({ error: 'Gagal menyimpan konversi satuan.' });
  }
});

masterInventoryRouter.patch('/unit-conversions/:id', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const convId = Number(req.params['id']);
    if (!Number.isInteger(convId) || convId <= 0) {
      res.status(400).json({ error: 'ID konversi tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare(
        `SELECT uc.id, uc.from_unit_id, uc.to_unit_id, uc.multiplier, uc.is_active,
                uf.code AS from_code, ut.code AS to_code
         FROM unit_conversions uc
         INNER JOIN units uf ON uf.id = uc.from_unit_id
         INNER JOIN units ut ON ut.id = uc.to_unit_id
         WHERE uc.id = ?`,
      )
      .get(convId) as
      | {
          id: number;
          from_unit_id: number;
          to_unit_id: number;
          multiplier: number;
          is_active: number;
          from_code: string;
          to_code: string;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Aturan konversi tidak ditemukan.' });
      return;
    }

    const { multiplier, isActive } = req.body ?? {};
    const multCheck =
      multiplier !== undefined
        ? validatePositiveNumber(multiplier, 'Faktor pengali konversi')
        : { ok: true as const, value: existing.multiplier };
    if (!multCheck.ok) {
      res.status(400).json({ error: multCheck.error });
      return;
    }
    if (multCheck.value > MAX_CONVERSION_MULTIPLIER) {
      res.status(400).json({ error: 'Faktor pengali konversi maksimal 1.000.000.' });
      return;
    }

    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;

    const allConversions = db
      .prepare('SELECT id, from_unit_id, to_unit_id, multiplier, is_active FROM unit_conversions')
      .all() as Array<{
      id: number;
      from_unit_id: number;
      to_unit_id: number;
      multiplier: number;
      is_active: number;
    }>;

    const oldEdges = allConversions.map((c) => ({
      fromUnitId: c.from_unit_id,
      toUnitId: c.to_unit_id,
      multiplier: c.multiplier,
      isActive: c.is_active === 1,
    }));
    const newEdges = allConversions.map((c) => ({
      fromUnitId: c.from_unit_id,
      toUnitId: c.to_unit_id,
      multiplier: c.id === convId ? multCheck.value : c.multiplier,
      isActive: c.id === convId ? nextActive === 1 : c.is_active === 1,
    }));

    const activeRecipeItems = db
      .prepare(
        `SELECT ri.id, ri.quantity, ri.unit_id, ri.quantity_in_base_unit,
                i.base_unit_id, i.name AS ingredient_name
         FROM recipe_items ri
         INNER JOIN recipe_versions rv ON rv.id = ri.recipe_version_id
         INNER JOIN ingredients i ON i.id = ri.ingredient_id
         WHERE rv.status IN ('active', 'scheduled') AND ri.unit_id != i.base_unit_id`,
      )
      .all() as Array<{
      id: number;
      quantity: number;
      unit_id: number;
      quantity_in_base_unit: number;
      base_unit_id: number;
      ingredient_name: string;
    }>;

    const updatesToApply: Array<{ id: number; nextBaseQty: number }> = [];

    for (const item of activeRecipeItems) {
      const prevConv = convertUnitQuantity(item.quantity, item.unit_id, item.base_unit_id, oldEdges);
      const nextConv = convertUnitQuantity(item.quantity, item.unit_id, item.base_unit_id, newEdges);

      if (prevConv.ok && !nextConv.ok && nextActive === 0) {
        res.status(409).json({
          error: `Aturan konversi tidak dapat dinonaktifkan karena masih dibutuhkan oleh komposisi resep aktif/terjadwal (${item.ingredient_name}).`,
        });
        return;
      }

      if (nextConv.ok && nextConv.quantity !== item.quantity_in_base_unit) {
        const precision = validateConversionPrecision(item.quantity, item.unit_id, item.base_unit_id, newEdges);
        if (!precision.ok) {
          res.status(400).json({ error: precision.error });
          return;
        }
        updatesToApply.push({ id: item.id, nextBaseQty: precision.quantity });
      }
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('UPDATE unit_conversions SET multiplier = ?, is_active = ?, updated_at = ? WHERE id = ?').run(
        multCheck.value,
        nextActive,
        now,
        convId,
      );

      if (updatesToApply.length > 0) {
        const updateRecipeItem = db.prepare('UPDATE recipe_items SET quantity_in_base_unit = ? WHERE id = ?');
        for (const u of updatesToApply) {
          updateRecipeItem.run(u.nextBaseQty, u.id);
        }
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'UNIT_CONVERSION_UPDATED',
        entityType: 'unit_conversion',
        entityId: convId,
        summary: `Memperbarui konversi 1 ${existing.from_code} = ${multCheck.value} ${existing.to_code} (${nextActive === 1 ? 'Aktif' : 'Nonaktif'})${updatesToApply.length > 0 ? `, sinkronisasi ${updatesToApply.length} baris resep` : ''}`,
        before: { multiplier: existing.multiplier, isActive: existing.is_active === 1 },
        after: {
          multiplier: multCheck.value,
          isActive: nextActive === 1,
          updatedRecipeItemsCount: updatesToApply.length,
        },
      });
    });

    res.json({
      message:
        updatesToApply.length > 0
          ? `Konversi satuan diperbarui dan ${updatesToApply.length} baris takaran resep aktif ikut disinkronkan.`
          : 'Konversi satuan berhasil diperbarui.',
      updatedRecipeItemsCount: updatesToApply.length,
    });
  } catch (error) {
    console.error('Update unit conversion failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui konversi satuan.' });
  }
});

// --- INGREDIENTS ---
masterInventoryRouter.get(
  '/ingredients',
  requireAnyPermission([
    'inventory.view',
    'inventory.manage',
    'inventory.opname',
    'recipes.view',
    'recipes.manage',
    'purchasing.view',
    'purchasing.manage',
  ]),
  (req: AuthRequest, res) => {
    try {
      const db = getDb();
      const includeCost = canViewIngredientCost(req.authUser!.permissions);
      const rows = db
        .prepare(
          `SELECT i.id, i.sku, i.name, i.category, i.base_unit_id,
                  u.code AS base_unit_code, u.name AS base_unit_name,
                  i.current_stock, i.minimum_stock, i.avg_cost_milli_idr,
                  i.is_archived, i.created_at, i.updated_at,
                  (SELECT COUNT(DISTINCT rv.recipe_id)
                   FROM recipe_items ri
                   INNER JOIN recipe_versions rv ON rv.id = ri.recipe_version_id
                   WHERE ri.ingredient_id = i.id AND rv.status = 'active') AS recipe_usage_count,
                  (SELECT COUNT(*) FROM recipe_items ri WHERE ri.ingredient_id = i.id) AS total_recipe_ref_count
           FROM ingredients i
           INNER JOIN units u ON u.id = i.base_unit_id
           ORDER BY i.is_archived ASC, i.name ASC`,
        )
        .all() as Array<{
        id: number;
        sku: string;
        name: string;
        category: string;
        base_unit_id: number;
        base_unit_code: string;
        base_unit_name: string;
        current_stock: number;
        minimum_stock: number;
        avg_cost_milli_idr: number;
        is_archived: number;
        created_at: string;
        updated_at: string;
        recipe_usage_count: number;
        total_recipe_ref_count: number;
      }>;

      res.json({
        ingredients: rows.map((r) => ({
          id: r.id,
          sku: r.sku,
          name: r.name,
          category: r.category,
          baseUnitId: r.base_unit_id,
          baseUnitCode: r.base_unit_code,
          baseUnitName: r.base_unit_name,
          currentStock: r.current_stock,
          minimumStock: r.minimum_stock,
          avgCostMilliIdr: includeCost ? r.avg_cost_milli_idr : null,
          isArchived: r.is_archived === 1,
          recipeUsageCount: r.recipe_usage_count,
          totalRecipeRefCount: r.total_recipe_ref_count,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List ingredients failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar bahan baku.' });
    }
  },
);

masterInventoryRouter.post('/ingredients', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { sku, name, category, baseUnitId, minimumStock, referenceCostIdr } = req.body ?? {};
    const cleanSku = typeof sku === 'string' ? normalizeSku(sku) : '';
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const rawCategory = typeof category === 'string' && category.trim() ? category.trim() : 'Umum';
    const catCheck = validateTextMaxLength(rawCategory, 'Kategori bahan', 50);
    const unitId = Number(baseUnitId);
    const minStockNum = Number(minimumStock ?? 0);
    const rawCost = referenceCostIdr === undefined || referenceCostIdr === '' ? 0 : Number(referenceCostIdr);
    const refCostCheck = validateNonNegativeInteger(rawCost, 'Harga referensi per satuan dasar');

    if (cleanSku.length < 2) {
      res.status(400).json({ error: 'SKU bahan baku minimal 2 karakter alfanumerik.' });
      return;
    }
    if (cleanName.length < 2 || cleanName.length > 80) {
      res.status(400).json({ error: 'Nama bahan baku harus 2–80 karakter.' });
      return;
    }
    if (!catCheck.ok) {
      res.status(400).json({ error: catCheck.error });
      return;
    }
    if (!Number.isInteger(unitId) || unitId <= 0) {
      res.status(400).json({ error: 'Satuan dasar bahan wajib dipilih.' });
      return;
    }
    if (!Number.isFinite(minStockNum) || minStockNum < 0) {
      res.status(400).json({ error: 'Batas minimum stok harus bernilai 0 atau lebih.' });
      return;
    }
    if (!refCostCheck.ok) {
      res.status(400).json({ error: refCostCheck.error });
      return;
    }

    const db = getDb();
    const unitRow = db.prepare('SELECT id, code, is_active FROM units WHERE id = ?').get(unitId) as
      | { id: number; code: string; is_active: number }
      | undefined;
    if (!unitRow || unitRow.is_active !== 1) {
      res.status(400).json({ error: 'Satuan dasar tidak ditemukan atau sudah dinonaktifkan.' });
      return;
    }

    const dup = db.prepare('SELECT id FROM ingredients WHERE sku = ?').get(cleanSku);
    if (dup) {
      res.status(409).json({ error: `SKU bahan "${cleanSku}" sudah terdaftar.` });
      return;
    }

    const avgMilli = idrToMilliIdr(refCostCheck.value);
    const now = new Date().toISOString();

    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO ingredients (sku, name, category, base_unit_id, current_stock, minimum_stock, avg_cost_milli_idr, is_archived, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?)`,
        )
        .run(cleanSku, cleanName, catCheck.value, unitId, minStockNum, avgMilli, actor.id, now, now);

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'INGREDIENT_CREATED',
        entityType: 'ingredient',
        entityId: id,
        summary: `Menambahkan bahan baku "${cleanName}" [${cleanSku}] (satuan dasar: ${unitRow.code})`,
        after: {
          sku: cleanSku,
          name: cleanName,
          category: catCheck.value,
          baseUnitId: unitId,
          baseUnitCode: unitRow.code,
          minimumStock: minStockNum,
          avgCostMilliIdr: avgMilli,
        },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Bahan baku berhasil ditambahkan.' });
  } catch (error) {
    console.error('Create ingredient failed:', error);
    res.status(500).json({ error: 'Gagal menambahkan bahan baku.' });
  }
});

masterInventoryRouter.patch('/ingredients/:id', requirePermission('inventory.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const ingredientId = Number(req.params['id']);
    if (!Number.isInteger(ingredientId) || ingredientId <= 0) {
      res.status(400).json({ error: 'ID bahan tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id, sku, name, category, base_unit_id, minimum_stock, avg_cost_milli_idr, is_archived
         FROM ingredients WHERE id = ?`,
      )
      .get(ingredientId) as
      | {
          id: number;
          sku: string;
          name: string;
          category: string;
          base_unit_id: number;
          minimum_stock: number;
          avg_cost_milli_idr: number;
          is_archived: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Bahan baku tidak ditemukan.' });
      return;
    }

    const { sku, name, category, baseUnitId, minimumStock, referenceCostIdr, isArchived } = req.body ?? {};
    const nextSku = typeof sku === 'string' && sku.trim() ? normalizeSku(sku) : existing.sku;
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    const nextCat = typeof category === 'string' && category.trim() ? category.trim() : existing.category;
    const catCheck = validateTextMaxLength(nextCat, 'Kategori bahan', 50);
    const nextUnitId = baseUnitId !== undefined ? Number(baseUnitId) : existing.base_unit_id;
    const nextMinStock = minimumStock !== undefined ? Number(minimumStock) : existing.minimum_stock;

    if (nextSku.length < 2 || nextName.length < 2 || nextName.length > 80) {
      res.status(400).json({ error: 'SKU atau nama bahan baku tidak valid.' });
      return;
    }
    if (!catCheck.ok) {
      res.status(400).json({ error: catCheck.error });
      return;
    }
    if (!Number.isInteger(nextUnitId) || nextUnitId <= 0) {
      res.status(400).json({ error: 'Satuan dasar bahan tidak valid.' });
      return;
    }
    if (!Number.isFinite(nextMinStock) || nextMinStock < 0) {
      res.status(400).json({ error: 'Batas minimum stok harus 0 atau lebih.' });
      return;
    }

    const unitRow = db.prepare('SELECT id, code, is_active FROM units WHERE id = ?').get(nextUnitId) as
      | { id: number; code: string; is_active: number }
      | undefined;
    if (!unitRow || (nextUnitId !== existing.base_unit_id && unitRow.is_active !== 1)) {
      res.status(400).json({ error: 'Satuan dasar bahan tidak ditemukan atau sudah dinonaktifkan.' });
      return;
    }

    if (nextUnitId !== existing.base_unit_id) {
      const recipeRef = db
        .prepare('SELECT COUNT(*) AS cnt FROM recipe_items WHERE ingredient_id = ?')
        .get(ingredientId) as { cnt: number };
      if (recipeRef.cnt > 0) {
        res.status(409).json({
          error: `Satuan dasar bahan baku tidak dapat diubah karena sudah digunakan pada ${recipeRef.cnt} baris komposisi resep.`,
        });
        return;
      }
    }

    const dup = db.prepare('SELECT id FROM ingredients WHERE sku = ? AND id != ?').get(nextSku, ingredientId);
    if (dup) {
      res.status(409).json({ error: `SKU bahan "${nextSku}" sudah digunakan.` });
      return;
    }

    let nextAvgMilli = existing.avg_cost_milli_idr;
    if (referenceCostIdr !== undefined && referenceCostIdr !== '') {
      const refCheck = validateNonNegativeInteger(Number(referenceCostIdr), 'Harga referensi per satuan dasar');
      if (!refCheck.ok) {
        res.status(400).json({ error: refCheck.error });
        return;
      }
      nextAvgMilli = idrToMilliIdr(refCheck.value);
    }

    const nextArch = typeof isArchived === 'boolean' ? (isArchived ? 1 : 0) : existing.is_archived;
    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare(
        `UPDATE ingredients
         SET sku = ?, name = ?, category = ?, base_unit_id = ?, minimum_stock = ?, avg_cost_milli_idr = ?, is_archived = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextSku, nextName, catCheck.value, nextUnitId, nextMinStock, nextAvgMilli, nextArch, now, ingredientId);

      if (nextAvgMilli !== existing.avg_cost_milli_idr) {
        db.prepare(
          `INSERT INTO cost_histories (
             ingredient_id, source_type, source_id, source_ref,
             prev_avg_cost_milli_idr, new_avg_cost_milli_idr, purchase_unit_cost_milli_idr,
             quantity_base_added, notes, created_by, created_by_name, created_at
           ) VALUES (?, 'manual_reference', ?, 'MANUAL-REF', ?, ?, ?, 0, ?, ?, ?, ?)`,
        ).run(
          ingredientId,
          String(ingredientId),
          existing.avg_cost_milli_idr,
          nextAvgMilli,
          nextAvgMilli,
          'Pembaruan manual biaya referensi bahan baku',
          actor.id,
          actor.fullName,
          now,
        );
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action:
          nextArch !== existing.is_archived
            ? nextArch === 1
              ? 'INGREDIENT_ARCHIVED'
              : 'INGREDIENT_RESTORED'
            : 'INGREDIENT_UPDATED',
        entityType: 'ingredient',
        entityId: ingredientId,
        summary: `Memperbarui bahan baku "${nextName}" [${nextSku}]`,
        before: {
          sku: existing.sku,
          name: existing.name,
          category: existing.category,
          baseUnitId: existing.base_unit_id,
          minimumStock: existing.minimum_stock,
          avgCostMilliIdr: existing.avg_cost_milli_idr,
          isArchived: existing.is_archived === 1,
        },
        after: {
          sku: nextSku,
          name: nextName,
          category: catCheck.value,
          baseUnitId: nextUnitId,
          minimumStock: nextMinStock,
          avgCostMilliIdr: nextAvgMilli,
          isArchived: nextArch === 1,
        },
      });
    });

    res.json({ message: 'Data bahan baku berhasil diperbarui.' });
  } catch (error) {
    console.error('Update ingredient failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui bahan baku.' });
  }
});
