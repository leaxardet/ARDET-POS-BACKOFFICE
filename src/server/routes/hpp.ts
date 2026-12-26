import type { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import { buildProductHppBreakdown } from '../../lib/accounting.ts';
import { getJakartaDateCompact, validateTextMaxLength } from '../../lib/masterData.ts';
import type { HppIngredientBreakdown, HppProductOverviewItem, HppSnapshotItem } from '../../types/financial.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';
import { promoteDueScheduledRecipeVersions } from './masterRecipes.ts';

export const hppRouter = Router();
hppRouter.use(requireAuth);

function generateDailySnapshotCode(db: DatabaseSync): string {
  const datePart = getJakartaDateCompact();
  const prefix = `HPP-${datePart}-`;
  const last = db
    .prepare('SELECT snapshot_code FROM hpp_snapshots WHERE snapshot_code LIKE ? ORDER BY id DESC LIMIT 1')
    .get(`${prefix}%`) as { snapshot_code: string } | undefined;

  let seq = 1;
  if (last?.snapshot_code) {
    const parsed = Number.parseInt(last.snapshot_code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) seq = parsed + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

function computeLiveHppOverview(db: DatabaseSync): HppProductOverviewItem[] {
  promoteDueScheduledRecipeVersions(db);

  const products = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.selling_price_idr, p.has_variants, c.name AS category_name
       FROM products p
       INNER JOIN categories c ON c.id = p.category_id
       WHERE p.is_archived = 0
       ORDER BY c.sort_order ASC, p.name ASC`,
    )
    .all() as Array<{
    id: number;
    sku: string;
    name: string;
    selling_price_idr: number;
    has_variants: number;
    category_name: string;
  }>;

  const variants = db
    .prepare(
      `SELECT id, product_id, sku, name, price_idr
       FROM product_variants
       WHERE is_archived = 0
       ORDER BY price_idr ASC, name ASC`,
    )
    .all() as Array<{
    id: number;
    product_id: number;
    sku: string;
    name: string;
    price_idr: number;
  }>;

  const variantsByProduct = new Map<number, typeof variants>();
  for (const v of variants) {
    const list = variantsByProduct.get(v.product_id) ?? [];
    list.push(v);
    variantsByProduct.set(v.product_id, list);
  }

  const activeRecipes = db
    .prepare(
      `SELECT r.id AS recipe_id, r.product_id, COALESCE(r.variant_id, 0) AS variant_key,
              rv.id AS version_id, rv.version_number
       FROM recipes r
       INNER JOIN recipe_versions rv ON rv.recipe_id = r.id
       WHERE r.is_active = 1 AND rv.status = 'active'`,
    )
    .all() as Array<{
    recipe_id: number;
    product_id: number;
    variant_key: number;
    version_id: number;
    version_number: number;
  }>;

  const recipeMap = new Map<string, (typeof activeRecipes)[number]>();
  for (const r of activeRecipes) {
    recipeMap.set(`${r.product_id}:${r.variant_key}`, r);
  }

  const selectRecipeItems = db.prepare(
    `SELECT ri.ingredient_id, i.sku AS ingredient_sku, i.name AS ingredient_name,
            u.code AS base_unit_code, ri.quantity_in_base_unit, i.avg_cost_milli_idr
     FROM recipe_items ri
     INNER JOIN ingredients i ON i.id = ri.ingredient_id
     INNER JOIN units u ON u.id = i.base_unit_id
     WHERE ri.recipe_version_id = ?
     ORDER BY i.name ASC`,
  );

  const lastSnapRows = db
    .prepare(
      `SELECT hs.product_id, COALESCE(hs.variant_id, 0) AS variant_key, hs.hpp_idr, hs.created_at
       FROM hpp_snapshots hs
       INNER JOIN (
         SELECT product_id, COALESCE(variant_id, 0) AS vk, MAX(id) AS max_id
         FROM hpp_snapshots
         GROUP BY product_id, vk
       ) latest ON latest.max_id = hs.id`,
    )
    .all() as Array<{ product_id: number; variant_key: number; hpp_idr: number; created_at: string }>;

  const lastSnapMap = new Map<string, { hppIdr: number; createdAt: string }>();
  for (const s of lastSnapRows) {
    lastSnapMap.set(`${s.product_id}:${s.variant_key}`, { hppIdr: s.hpp_idr, createdAt: s.created_at });
  }

  const rows: HppProductOverviewItem[] = [];

  for (const p of products) {
    const pVariants = p.has_variants === 1 ? variantsByProduct.get(p.id) ?? [] : [];
    const targets: Array<{ variantId: number | null; variantName: string | null; sku: string; priceIdr: number }> =
      pVariants.length > 0
        ? pVariants.map((v) => ({
            variantId: v.id,
            variantName: v.name,
            sku: v.sku,
            priceIdr: v.price_idr,
          }))
        : [{ variantId: null, variantName: null, sku: p.sku, priceIdr: p.selling_price_idr }];

    for (const target of targets) {
      const exactKey = `${p.id}:${target.variantId ?? 0}`;
      const activeRecipe = recipeMap.get(exactKey) ?? recipeMap.get(`${p.id}:0`) ?? null;

      const rawItems = activeRecipe
        ? (selectRecipeItems.all(activeRecipe.version_id) as Array<{
            ingredient_id: number;
            ingredient_sku: string;
            ingredient_name: string;
            base_unit_code: string;
            quantity_in_base_unit: number;
            avg_cost_milli_idr: number;
          }>)
        : [];

      const calc = buildProductHppBreakdown({
        sellingPriceIdr: target.priceIdr,
        items: rawItems.map((it) => ({
          ingredientId: it.ingredient_id,
          ingredientSku: it.ingredient_sku,
          ingredientName: it.ingredient_name,
          baseUnitCode: it.base_unit_code,
          quantityInBaseUnit: it.quantity_in_base_unit,
          avgCostMilliIdr: it.avg_cost_milli_idr,
        })),
      });

      const lastSnap = lastSnapMap.get(exactKey) ?? null;

      rows.push({
        key: exactKey,
        productId: p.id,
        productSku: p.sku,
        productName: p.name,
        categoryName: p.category_name,
        variantId: target.variantId,
        variantName: target.variantName,
        effectiveSku: target.sku,
        sellingPriceIdr: target.priceIdr,
        recipeId: activeRecipe?.recipe_id ?? null,
        recipeVersionId: activeRecipe?.version_id ?? null,
        recipeVersionNumber: activeRecipe?.version_number ?? null,
        hasActiveRecipe: Boolean(activeRecipe),
        hasZeroCostIngredient: calc.hasZeroCostIngredient,
        hppMilliIdr: calc.hppMilliIdr,
        hppIdr: calc.hppIdr,
        grossProfitIdr: calc.grossProfitIdr,
        marginPercent: calc.marginPercent,
        ingredients: calc.ingredients,
        lastSnapshotAt: lastSnap?.createdAt ?? null,
        lastSnapshotHppIdr: lastSnap?.hppIdr ?? null,
      });
    }
  }

  return rows;
}

hppRouter.get('/overview', requireAnyPermission(['hpp.view', 'hpp.manage']), (_req, res) => {
  try {
    const db = getDb();
    const items = computeLiveHppOverview(db);
    const withRecipe = items.filter((i) => i.hasActiveRecipe);
    const avgMargin =
      withRecipe.length > 0
        ? Math.round((withRecipe.reduce((acc, i) => acc + i.marginPercent, 0) / withRecipe.length) * 100) / 100
        : 0;
    const lowMarginCount = withRecipe.filter((i) => i.marginPercent < 30).length;
    const missingRecipeCount = items.filter((i) => !i.hasActiveRecipe).length;
    const zeroCostWarningCount = withRecipe.filter((i) => i.hasZeroCostIngredient).length;

    res.json({
      items,
      summary: {
        totalItems: items.length,
        withRecipeCount: withRecipe.length,
        missingRecipeCount,
        lowMarginCount,
        zeroCostWarningCount,
        averageMarginPercent: avgMargin,
      },
    });
  } catch (error) {
    console.error('Load HPP overview failed:', error);
    res.status(500).json({ error: 'Gagal menghitung ringkasan HPP produk.' });
  }
});

hppRouter.get('/snapshots', requireAnyPermission(['hpp.view', 'hpp.manage']), (req, res) => {
  try {
    const db = getDb();
    const productId = Number(req.query['productId'] ?? 0);
    const page = Math.max(1, Number.parseInt(String(req.query['page'] ?? '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query['pageSize'] ?? '25'), 10) || 25));

    const whereSql = Number.isInteger(productId) && productId > 0 ? 'WHERE product_id = ?' : '';
    const params = Number.isInteger(productId) && productId > 0 ? [productId] : [];

    const totalCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM hpp_snapshots ${whereSql}`).get(...params) as { cnt: number }
    ).cnt;
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = db
      .prepare(
        `SELECT id, snapshot_code, product_id, variant_id, product_name, variant_name,
                recipe_version_id, recipe_version_number, selling_price_idr, hpp_milli_idr,
                hpp_idr, gross_profit_idr, margin_percent, items_json, notes, created_by_name, created_at
         FROM hpp_snapshots
         ${whereSql}
         ORDER BY id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Array<{
      id: number;
      snapshot_code: string;
      product_id: number;
      variant_id: number | null;
      product_name: string;
      variant_name: string | null;
      recipe_version_id: number | null;
      recipe_version_number: number | null;
      selling_price_idr: number;
      hpp_milli_idr: number;
      hpp_idr: number;
      gross_profit_idr: number;
      margin_percent: number;
      items_json: string;
      notes: string;
      created_by_name: string;
      created_at: string;
    }>;

    const snapshots: HppSnapshotItem[] = rows.map((r) => {
      let items: HppIngredientBreakdown[] = [];
      try {
        const parsed = JSON.parse(r.items_json);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
      return {
        id: r.id,
        snapshotCode: r.snapshot_code,
        productId: r.product_id,
        variantId: r.variant_id,
        productName: r.product_name,
        variantName: r.variant_name,
        recipeVersionId: r.recipe_version_id,
        recipeVersionNumber: r.recipe_version_number,
        sellingPriceIdr: r.selling_price_idr,
        hppMilliIdr: r.hpp_milli_idr,
        hppIdr: r.hpp_idr,
        grossProfitIdr: r.gross_profit_idr,
        marginPercent: r.margin_percent,
        items,
        notes: r.notes,
        createdByName: r.created_by_name,
        createdAt: r.created_at,
      };
    });

    res.json({ snapshots, totalCount, page: safePage, pageSize, totalPages });
  } catch (error) {
    console.error('List HPP snapshots failed:', error);
    res.status(500).json({ error: 'Gagal memuat riwayat snapshot HPP.' });
  }
});

hppRouter.post('/snapshots', requirePermission('hpp.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { mode, productId, variantId, notes } = req.body ?? {};
    const notesCheck = validateTextMaxLength(notes ?? '', 'Catatan snapshot HPP', 250);
    if (!notesCheck.ok) {
      res.status(400).json({ error: notesCheck.error });
      return;
    }

    const db = getDb();
    const created = withTransaction(db, () => {
      const overview = computeLiveHppOverview(db);
      let targets: HppProductOverviewItem[];

      if (mode === 'all') {
        targets = overview.filter((it) => it.hasActiveRecipe);
      } else {
        const pid = Number(productId);
        const vid = variantId === null || variantId === undefined || variantId === '' ? null : Number(variantId);
        if (!Number.isInteger(pid) || pid <= 0) {
          throw Object.assign(new Error('Pilih produk yang valid untuk menyimpan snapshot HPP.'), {
            statusCode: 400,
          });
        }
        const match = overview.find((it) => it.productId === pid && (it.variantId ?? null) === vid);
        if (!match) {
          throw Object.assign(new Error('Produk atau varian tidak ditemukan.'), { statusCode: 404 });
        }
        if (!match.hasActiveRecipe) {
          throw Object.assign(new Error('Produk ini belum memiliki resep aktif sehingga HPP belum dapat dikunci.'), {
            statusCode: 400,
          });
        }
        targets = [match];
      }

      if (targets.length === 0) {
        throw Object.assign(new Error('Belum ada produk dengan resep aktif untuk disimpan sebagai snapshot HPP.'), {
          statusCode: 400,
        });
      }

      const now = new Date().toISOString();
      const insertStmt = db.prepare(
        `INSERT INTO hpp_snapshots (
           snapshot_code, product_id, variant_id, product_name, variant_name,
           recipe_version_id, recipe_version_number, selling_price_idr, hpp_milli_idr,
           hpp_idr, gross_profit_idr, margin_percent, items_json, notes, created_by, created_by_name, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const savedCodes: string[] = [];
      for (const item of targets) {
        const snapshotCode = generateDailySnapshotCode(db);
        const info = insertStmt.run(
          snapshotCode,
          item.productId,
          item.variantId,
          item.productName,
          item.variantName,
          item.recipeVersionId,
          item.recipeVersionNumber,
          item.sellingPriceIdr,
          item.hppMilliIdr,
          item.hppIdr,
          item.grossProfitIdr,
          item.marginPercent,
          JSON.stringify(item.ingredients),
          notesCheck.value || (mode === 'all' ? 'Snapshot massal berkala' : 'Snapshot HPP produk'),
          actor.id,
          actor.fullName,
          now,
        );
        savedCodes.push(snapshotCode);

        recordAuditLog(db, {
          actorId: actor.id,
          actorName: actor.fullName,
          actorRole: actor.roleCode,
          action: 'HPP_SNAPSHOT_CREATED',
          entityType: 'hpp_snapshot',
          entityId: Number(info.lastInsertRowid),
          summary: `Mengunci snapshot HPP ${snapshotCode} untuk ${item.productName}${item.variantName ? ` (${item.variantName})` : ''}: HPP Rp${item.hppIdr.toLocaleString('id-ID')} · Margin ${item.marginPercent}%`,
          after: {
            snapshotCode,
            productId: item.productId,
            variantId: item.variantId,
            sellingPriceIdr: item.sellingPriceIdr,
            hppIdr: item.hppIdr,
            marginPercent: item.marginPercent,
          },
        });
      }

      return { count: savedCodes.length, codes: savedCodes };
    });

    res.status(201).json({
      count: created.count,
      codes: created.codes,
      message:
        created.count === 1
          ? `Snapshot HPP ${created.codes[0]} berhasil disimpan.`
          : `${created.count} snapshot HPP produk berhasil dikunci ke histori.`,
    });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Create HPP snapshot failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal menyimpan snapshot HPP.',
    });
  }
});
