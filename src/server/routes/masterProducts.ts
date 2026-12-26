import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  normalizeSku,
  slugifyText,
  validateNonNegativeInteger,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const masterProductsRouter = Router();
masterProductsRouter.use(requireAuth);

// --- CATEGORIES ---
masterProductsRouter.get(
  '/categories',
  requireAnyPermission(['products.view', 'products.manage', 'recipes.view', 'recipes.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT c.id, c.name, c.slug, c.description, c.sort_order, c.is_active, c.created_at, c.updated_at,
                  (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.is_archived = 0) AS product_count
           FROM categories c
           ORDER BY c.sort_order ASC, c.name ASC`,
        )
        .all() as Array<{
        id: number;
        name: string;
        slug: string;
        description: string;
        sort_order: number;
        is_active: number;
        created_at: string;
        updated_at: string;
        product_count: number;
      }>;

      res.json({
        categories: rows.map((r) => ({
          id: r.id,
          name: r.name,
          slug: r.slug,
          description: r.description,
          sortOrder: r.sort_order,
          isActive: r.is_active === 1,
          productCount: r.product_count,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List categories failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar kategori.' });
    }
  },
);

masterProductsRouter.post('/categories', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { name, description, sortOrder } = req.body ?? {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const descCheck = validateTextMaxLength(description, 'Deskripsi kategori', 300);
    const orderCheck = validateNonNegativeInteger(sortOrder ?? 0, 'Urutan kategori');

    if (cleanName.length < 2 || cleanName.length > 60) {
      res.status(400).json({ error: 'Nama kategori harus 2–60 karakter.' });
      return;
    }
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }
    if (!orderCheck.ok) {
      res.status(400).json({ error: orderCheck.error });
      return;
    }
    const cleanDesc = descCheck.value;

    const slug = slugifyText(cleanName);
    if (!slug) {
      res.status(400).json({ error: 'Nama kategori tidak menghasilkan kode slug yang valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) OR slug = ?')
      .get(cleanName, slug);
    if (existing) {
      res.status(409).json({ error: 'Kategori dengan nama serupa sudah terdaftar.' });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO categories (name, slug, description, sort_order, is_active, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(cleanName, slug, cleanDesc, orderCheck.value, actor.id, now, now);

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'CATEGORY_CREATED',
        entityType: 'category',
        entityId: id,
        summary: `Menambahkan kategori produk "${cleanName}"`,
        after: { name: cleanName, slug, sortOrder: orderCheck.value, isActive: true },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Kategori berhasil dibuat.' });
  } catch (error) {
    console.error('Create category failed:', error);
    res.status(500).json({ error: 'Gagal membuat kategori.' });
  }
});

masterProductsRouter.patch('/categories/:id', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const categoryId = Number(req.params['id']);
    if (!Number.isInteger(categoryId) || categoryId <= 0) {
      res.status(400).json({ error: 'ID kategori tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id, name, slug, description, sort_order, is_active FROM categories WHERE id = ?')
      .get(categoryId) as
      | { id: number; name: string; slug: string; description: string; sort_order: number; is_active: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Kategori tidak ditemukan.' });
      return;
    }

    const { name, description, sortOrder, isActive } = req.body ?? {};
    const nextName = typeof name === 'string' && name.trim().length > 0 ? name.trim() : existing.name;
    if (nextName.length < 2 || nextName.length > 60) {
      res.status(400).json({ error: 'Nama kategori harus 2–60 karakter.' });
      return;
    }
    const nextSlug = slugifyText(nextName);
    if (!nextSlug) {
      res.status(400).json({ error: 'Nama kategori tidak valid.' });
      return;
    }

    const dup = db
      .prepare('SELECT id FROM categories WHERE (LOWER(name) = LOWER(?) OR slug = ?) AND id != ?')
      .get(nextName, nextSlug, categoryId);
    if (dup) {
      res.status(409).json({ error: 'Nama kategori sudah digunakan.' });
      return;
    }

    const orderCheck =
      sortOrder !== undefined
        ? validateNonNegativeInteger(sortOrder, 'Urutan kategori')
        : { ok: true as const, value: existing.sort_order };
    if (!orderCheck.ok) {
      res.status(400).json({ error: orderCheck.error });
      return;
    }

    const rawDesc = typeof description === 'string' ? description : existing.description;
    const descCheck = validateTextMaxLength(rawDesc, 'Deskripsi kategori', 300);
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }
    const nextDesc = descCheck.value;
    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;
    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare(
        `UPDATE categories SET name = ?, slug = ?, description = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      ).run(nextName, nextSlug, nextDesc, orderCheck.value, nextActive, now, categoryId);

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'CATEGORY_UPDATED',
        entityType: 'category',
        entityId: categoryId,
        summary: `Memperbarui kategori "${nextName}" (${nextActive === 1 ? 'Aktif' : 'Nonaktif'})`,
        before: {
          name: existing.name,
          sortOrder: existing.sort_order,
          isActive: existing.is_active === 1,
        },
        after: {
          name: nextName,
          sortOrder: orderCheck.value,
          isActive: nextActive === 1,
        },
      });
    });

    res.json({ message: 'Kategori berhasil diperbarui.' });
  } catch (error) {
    console.error('Update category failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui kategori.' });
  }
});

// --- MODIFIERS ---
masterProductsRouter.get(
  '/modifiers',
  requireAnyPermission(['products.view', 'products.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      const rows = db
        .prepare(
          `SELECT id, name, group_name, price_delta_idr, is_available, is_archived, created_at, updated_at
           FROM modifiers
           ORDER BY group_name ASC, name ASC`,
        )
        .all() as Array<{
        id: number;
        name: string;
        group_name: string;
        price_delta_idr: number;
        is_available: number;
        is_archived: number;
        created_at: string;
        updated_at: string;
      }>;

      res.json({
        modifiers: rows.map((r) => ({
          id: r.id,
          name: r.name,
          groupName: r.group_name,
          priceDeltaIdr: r.price_delta_idr,
          isAvailable: r.is_available === 1,
          isArchived: r.is_archived === 1,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        })),
      });
    } catch (error) {
      console.error('List modifiers failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar modifier.' });
    }
  },
);

masterProductsRouter.post('/modifiers', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { name, groupName, priceDeltaIdr } = req.body ?? {};
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanGroup = typeof groupName === 'string' ? groupName.trim() : '';
    const priceCheck = validateNonNegativeInteger(priceDeltaIdr ?? 0, 'Tambahan harga modifier');

    if (cleanName.length < 1 || cleanName.length > 60) {
      res.status(400).json({ error: 'Nama modifier harus 1–60 karakter.' });
      return;
    }
    if (cleanGroup.length < 2 || cleanGroup.length > 40) {
      res.status(400).json({ error: 'Nama grup modifier harus 2–40 karakter (misal: Topping / Level Gula).' });
      return;
    }
    if (!priceCheck.ok) {
      res.status(400).json({ error: priceCheck.error });
      return;
    }

    const db = getDb();
    const dup = db
      .prepare('SELECT id FROM modifiers WHERE LOWER(group_name) = LOWER(?) AND LOWER(name) = LOWER(?)')
      .get(cleanGroup, cleanName);
    if (dup) {
      res.status(409).json({ error: 'Modifier dengan nama dan grup yang sama sudah ada.' });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO modifiers (name, group_name, price_delta_idr, is_available, is_archived, created_by, created_at, updated_at)
           VALUES (?, ?, ?, 1, 0, ?, ?, ?)`,
        )
        .run(cleanName, cleanGroup, priceCheck.value, actor.id, now, now);

      const id = Number(info.lastInsertRowid);
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'MODIFIER_CREATED',
        entityType: 'modifier',
        entityId: id,
        summary: `Menambahkan modifier "${cleanGroup}: ${cleanName}" (+Rp${priceCheck.value})`,
        after: { name: cleanName, groupName: cleanGroup, priceDeltaIdr: priceCheck.value },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: 'Modifier berhasil ditambahkan.' });
  } catch (error) {
    console.error('Create modifier failed:', error);
    res.status(500).json({ error: 'Gagal membuat modifier.' });
  }
});

masterProductsRouter.patch('/modifiers/:id', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const modId = Number(req.params['id']);
    if (!Number.isInteger(modId) || modId <= 0) {
      res.status(400).json({ error: 'ID modifier tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare('SELECT id, name, group_name, price_delta_idr, is_available, is_archived FROM modifiers WHERE id = ?')
      .get(modId) as
      | {
          id: number;
          name: string;
          group_name: string;
          price_delta_idr: number;
          is_available: number;
          is_archived: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Modifier tidak ditemukan.' });
      return;
    }

    const { name, groupName, priceDeltaIdr, isAvailable, isArchived } = req.body ?? {};
    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    const nextGroup = typeof groupName === 'string' && groupName.trim() ? groupName.trim() : existing.group_name;
    const priceCheck =
      priceDeltaIdr !== undefined
        ? validateNonNegativeInteger(priceDeltaIdr, 'Tambahan harga modifier')
        : { ok: true as const, value: existing.price_delta_idr };

    if (nextName.length < 1 || nextName.length > 60 || nextGroup.length < 2 || nextGroup.length > 40) {
      res.status(400).json({ error: 'Nama atau grup modifier tidak valid.' });
      return;
    }
    if (!priceCheck.ok) {
      res.status(400).json({ error: priceCheck.error });
      return;
    }

    const dup = db
      .prepare('SELECT id FROM modifiers WHERE LOWER(group_name) = LOWER(?) AND LOWER(name) = LOWER(?) AND id != ?')
      .get(nextGroup, nextName, modId);
    if (dup) {
      res.status(409).json({ error: 'Modifier dengan nama dan grup yang sama sudah ada.' });
      return;
    }

    const nextAvail = typeof isAvailable === 'boolean' ? (isAvailable ? 1 : 0) : existing.is_available;
    const nextArch = typeof isArchived === 'boolean' ? (isArchived ? 1 : 0) : existing.is_archived;
    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare(
        `UPDATE modifiers SET name = ?, group_name = ?, price_delta_idr = ?, is_available = ?, is_archived = ?, updated_at = ? WHERE id = ?`,
      ).run(nextName, nextGroup, priceCheck.value, nextAvail, nextArch, now, modId);

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'MODIFIER_UPDATED',
        entityType: 'modifier',
        entityId: modId,
        summary: `Memperbarui modifier "${nextGroup}: ${nextName}"`,
        before: {
          name: existing.name,
          groupName: existing.group_name,
          priceDeltaIdr: existing.price_delta_idr,
          isAvailable: existing.is_available === 1,
          isArchived: existing.is_archived === 1,
        },
        after: {
          name: nextName,
          groupName: nextGroup,
          priceDeltaIdr: priceCheck.value,
          isAvailable: nextAvail === 1,
          isArchived: nextArch === 1,
        },
      });
    });

    res.json({ message: 'Modifier berhasil diperbarui.' });
  } catch (error) {
    console.error('Update modifier failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui modifier.' });
  }
});

// --- PRODUCTS, VARIANTS, & PRICE HISTORY ---
masterProductsRouter.get(
  '/products',
  requireAnyPermission(['products.view', 'products.manage', 'recipes.view', 'recipes.manage']),
  (_req, res) => {
    try {
      const db = getDb();
      const productRows = db
        .prepare(
          `SELECT p.id, p.category_id, c.name AS category_name, p.sku, p.name, p.description,
                  p.selling_price_idr, p.is_available, p.is_archived, p.has_variants, p.created_at, p.updated_at,
                  (SELECT COUNT(*) FROM recipes r WHERE r.product_id = p.id AND r.is_active = 1) AS recipe_count
           FROM products p
           INNER JOIN categories c ON c.id = p.category_id
           ORDER BY p.is_archived ASC, p.name ASC`,
        )
        .all() as Array<{
        id: number;
        category_id: number;
        category_name: string;
        sku: string;
        name: string;
        description: string;
        selling_price_idr: number;
        is_available: number;
        is_archived: number;
        has_variants: number;
        created_at: string;
        updated_at: string;
        recipe_count: number;
      }>;

      const variantRows = db
        .prepare(
          `SELECT id, product_id, sku, name, price_idr, is_available, is_archived, created_at, updated_at
           FROM product_variants
           ORDER BY id ASC`,
        )
        .all() as Array<{
        id: number;
        product_id: number;
        sku: string;
        name: string;
        price_idr: number;
        is_available: number;
        is_archived: number;
        created_at: string;
        updated_at: string;
      }>;

      const prodModRows = db
        .prepare('SELECT product_id, modifier_id FROM product_modifiers ORDER BY modifier_id ASC')
        .all() as Array<{ product_id: number; modifier_id: number }>;

      const variantsMap = new Map<number, typeof variantRows>();
      for (const v of variantRows) {
        const list = variantsMap.get(v.product_id) ?? [];
        list.push(v);
        variantsMap.set(v.product_id, list);
      }

      const modMap = new Map<number, number[]>();
      for (const pm of prodModRows) {
        const list = modMap.get(pm.product_id) ?? [];
        list.push(pm.modifier_id);
        modMap.set(pm.product_id, list);
      }

      res.json({
        products: productRows.map((p) => ({
          id: p.id,
          categoryId: p.category_id,
          categoryName: p.category_name,
          sku: p.sku,
          name: p.name,
          description: p.description,
          sellingPriceIdr: p.selling_price_idr,
          isAvailable: p.is_available === 1,
          isArchived: p.is_archived === 1,
          hasVariants: p.has_variants === 1,
          variants: (variantsMap.get(p.id) ?? []).map((v) => ({
            id: v.id,
            productId: v.product_id,
            sku: v.sku,
            name: v.name,
            priceIdr: v.price_idr,
            isAvailable: v.is_available === 1,
            isArchived: v.is_archived === 1,
            createdAt: v.created_at,
            updatedAt: v.updated_at,
          })),
          modifierIds: modMap.get(p.id) ?? [],
          recipeCount: p.recipe_count,
          createdAt: p.created_at,
          updatedAt: p.updated_at,
        })),
      });
    } catch (error) {
      console.error('List products failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar produk.' });
    }
  },
);

interface VariantInput {
  id?: number;
  name: string;
  sku: string;
  priceIdr: number;
  isAvailable?: boolean;
  isArchived?: boolean;
}

function parseVariantsInput(
  rawVariants: unknown,
  hasVariants: boolean,
): { ok: true; variants: VariantInput[] } | { ok: false; error: string } {
  if (!hasVariants) {
    return { ok: true, variants: [] };
  }
  if (!Array.isArray(rawVariants) || rawVariants.length === 0) {
    return { ok: false, error: 'Produk dengan varian wajib memiliki minimal 1 varian.' };
  }

  const parsed: VariantInput[] = [];
  const seenSkus = new Set<string>();

  for (const item of rawVariants) {
    if (!item || typeof item !== 'object') {
      return { ok: false, error: 'Format varian produk tidak valid.' };
    }
    const rec = item as Record<string, unknown>;
    const vName = typeof rec['name'] === 'string' ? rec['name'].trim() : '';
    const vSku = typeof rec['sku'] === 'string' ? normalizeSku(rec['sku']) : '';
    const priceCheck = validateNonNegativeInteger(rec['priceIdr'], `Harga varian "${vName || 'tanpa nama'}"`);

    if (vName.length < 1 || vName.length > 50) {
      return { ok: false, error: 'Nama setiap varian harus 1–50 karakter.' };
    }
    if (vSku.length < 2) {
      return { ok: false, error: `SKU varian "${vName}" minimal 2 karakter alfanumerik.` };
    }
    if (seenSkus.has(vSku)) {
      return { ok: false, error: `SKU varian "${vSku}" duplikat di dalam form.` };
    }
    if (!priceCheck.ok) {
      return { ok: false, error: priceCheck.error };
    }
    seenSkus.add(vSku);

    parsed.push({
      id: typeof rec['id'] === 'number' && Number.isInteger(rec['id']) ? rec['id'] : undefined,
      name: vName,
      sku: vSku,
      priceIdr: priceCheck.value,
      isAvailable: typeof rec['isAvailable'] === 'boolean' ? rec['isAvailable'] : true,
      isArchived: typeof rec['isArchived'] === 'boolean' ? rec['isArchived'] : false,
    });
  }

  return { ok: true, variants: parsed };
}

masterProductsRouter.post('/products', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const {
      categoryId,
      sku,
      name,
      description,
      sellingPriceIdr,
      isAvailable,
      hasVariants,
      variants,
      modifierIds,
    } = req.body ?? {};

    const catId = Number(categoryId);
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanSku = typeof sku === 'string' ? normalizeSku(sku) : '';
    const descCheck = validateTextMaxLength(description, 'Deskripsi produk', 300);
    const priceCheck = validateNonNegativeInteger(sellingPriceIdr, 'Harga jual produk');
    const useVariants = Boolean(hasVariants);

    if (!Number.isInteger(catId) || catId <= 0) {
      res.status(400).json({ error: 'Kategori produk wajib dipilih.' });
      return;
    }
    if (cleanName.length < 2 || cleanName.length > 80) {
      res.status(400).json({ error: 'Nama produk harus 2–80 karakter.' });
      return;
    }
    if (cleanSku.length < 2) {
      res.status(400).json({ error: 'SKU produk minimal 2 karakter alfanumerik.' });
      return;
    }
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }
    if (!priceCheck.ok) {
      res.status(400).json({ error: priceCheck.error });
      return;
    }
    const cleanDesc = descCheck.value;

    const parsedVariants = parseVariantsInput(variants, useVariants);
    if (!parsedVariants.ok) {
      res.status(400).json({ error: parsedVariants.error });
      return;
    }

    const cleanModifierIds: number[] = Array.isArray(modifierIds)
      ? Array.from(new Set(modifierIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)))
      : [];

    const db = getDb();
    const catRow = db.prepare('SELECT id, name, is_active FROM categories WHERE id = ?').get(catId) as
      | { id: number; name: string; is_active: number }
      | undefined;
    if (!catRow || catRow.is_active !== 1) {
      res.status(400).json({ error: 'Kategori produk tidak ditemukan atau sudah dinonaktifkan.' });
      return;
    }

    if (cleanModifierIds.length > 0) {
      const checkModStmt = db.prepare('SELECT id, is_archived FROM modifiers WHERE id = ?');
      for (const mId of cleanModifierIds) {
        const modRow = checkModStmt.get(mId) as { id: number; is_archived: number } | undefined;
        if (!modRow || modRow.is_archived === 1) {
          res.status(400).json({ error: 'Terdapat modifier yang tidak ditemukan atau sudah diarsipkan.' });
          return;
        }
      }
    }

    const existingSku = db.prepare('SELECT id FROM products WHERE sku = ?').get(cleanSku);
    if (existingSku) {
      res.status(409).json({ error: `SKU "${cleanSku}" sudah digunakan produk lain.` });
      return;
    }
    const existingMainInVar = db.prepare('SELECT id FROM product_variants WHERE sku = ?').get(cleanSku);
    if (existingMainInVar) {
      res.status(409).json({ error: `SKU "${cleanSku}" sudah digunakan oleh varian produk lain.` });
      return;
    }

    for (const v of parsedVariants.variants) {
      if (v.sku === cleanSku) {
        res.status(400).json({ error: `SKU varian "${v.sku}" tidak boleh sama dengan SKU produk utama.` });
        return;
      }
      const existingProdSku = db.prepare('SELECT id FROM products WHERE sku = ?').get(v.sku);
      if (existingProdSku) {
        res.status(409).json({ error: `SKU varian "${v.sku}" sudah digunakan oleh produk lain.` });
        return;
      }
      const existingVarSku = db.prepare('SELECT id FROM product_variants WHERE sku = ?').get(v.sku);
      if (existingVarSku) {
        res.status(409).json({ error: `SKU varian "${v.sku}" sudah digunakan.` });
        return;
      }
    }

    const availFlag = typeof isAvailable === 'boolean' ? (isAvailable ? 1 : 0) : 1;
    const now = new Date().toISOString();

    const newProductId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO products (category_id, sku, name, description, selling_price_idr, is_available, is_archived, has_variants, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        )
        .run(catId, cleanSku, cleanName, cleanDesc, priceCheck.value, availFlag, useVariants ? 1 : 0, actor.id, now, now);

      const productId = Number(info.lastInsertRowid);

      const insertVariant = db.prepare(
        `INSERT INTO product_variants (product_id, sku, name, price_idr, is_available, is_archived, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      );
      const insertHist = db.prepare(
        `INSERT INTO product_price_histories (product_id, variant_id, old_price_idr, new_price_idr, old_available, new_available, old_archived, new_archived, reason, changed_by, changed_by_name, created_at)
         VALUES (?, ?, NULL, ?, NULL, ?, NULL, 0, ?, ?, ?, ?)`,
      );

      insertHist.run(
        productId,
        null,
        priceCheck.value,
        availFlag,
        'Pendaftaran produk baru',
        actor.id,
        actor.fullName,
        now,
      );

      for (const v of parsedVariants.variants) {
        const vAvail = v.isAvailable === false ? 0 : 1;
        const vInfo = insertVariant.run(productId, v.sku, v.name, v.priceIdr, vAvail, now, now);
        insertHist.run(
          productId,
          Number(vInfo.lastInsertRowid),
          v.priceIdr,
          vAvail,
          `Pendaftaran varian awal (${v.name})`,
          actor.id,
          actor.fullName,
          now,
        );
      }

      if (cleanModifierIds.length > 0) {
        const insertMod = db.prepare('INSERT OR IGNORE INTO product_modifiers (product_id, modifier_id) VALUES (?, ?)');
        for (const mId of cleanModifierIds) {
          insertMod.run(productId, mId);
        }
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: productId,
        summary: `Menambahkan produk "${cleanName}" [${cleanSku}] pada kategori ${catRow.name}`,
        after: {
          sku: cleanSku,
          name: cleanName,
          categoryId: catId,
          sellingPriceIdr: priceCheck.value,
          hasVariants: useVariants,
          variantCount: parsedVariants.variants.length,
        },
      });

      return productId;
    });

    res.status(201).json({ id: newProductId, message: 'Produk berhasil ditambahkan.' });
  } catch (error) {
    console.error('Create product failed:', error);
    res.status(500).json({ error: 'Gagal menambahkan produk.' });
  }
});

masterProductsRouter.patch('/products/:id', requirePermission('products.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const productId = Number(req.params['id']);
    if (!Number.isInteger(productId) || productId <= 0) {
      res.status(400).json({ error: 'ID produk tidak valid.' });
      return;
    }

    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id, category_id, sku, name, description, selling_price_idr, is_available, is_archived, has_variants
         FROM products WHERE id = ?`,
      )
      .get(productId) as
      | {
          id: number;
          category_id: number;
          sku: string;
          name: string;
          description: string;
          selling_price_idr: number;
          is_available: number;
          is_archived: number;
          has_variants: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Produk tidak ditemukan.' });
      return;
    }

    const {
      categoryId,
      sku,
      name,
      description,
      sellingPriceIdr,
      isAvailable,
      isArchived,
      hasVariants,
      variants,
      modifierIds,
      changeReason,
    } = req.body ?? {};

    const nextCategoryId = categoryId !== undefined ? Number(categoryId) : existing.category_id;
    if (!Number.isInteger(nextCategoryId) || nextCategoryId <= 0) {
      res.status(400).json({ error: 'Kategori produk tidak valid.' });
      return;
    }

    const catRow = db.prepare('SELECT id, is_active FROM categories WHERE id = ?').get(nextCategoryId) as
      | { id: number; is_active: number }
      | undefined;
    if (!catRow) {
      res.status(400).json({ error: 'Kategori produk tidak ditemukan.' });
      return;
    }
    if (nextCategoryId !== existing.category_id && catRow.is_active !== 1) {
      res.status(400).json({ error: 'Kategori produk tujuan sudah dinonaktifkan.' });
      return;
    }

    const nextName = typeof name === 'string' && name.trim() ? name.trim() : existing.name;
    const nextSku = typeof sku === 'string' && sku.trim() ? normalizeSku(sku) : existing.sku;
    const rawDesc = typeof description === 'string' ? description : existing.description;
    const descCheck = validateTextMaxLength(rawDesc, 'Deskripsi produk', 300);
    const reasonCheck = validateTextMaxLength(changeReason, 'Alasan perubahan', 200);

    if (nextName.length < 2 || nextName.length > 80 || nextSku.length < 2) {
      res.status(400).json({ error: 'Nama atau SKU produk tidak valid.' });
      return;
    }
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }
    if (!reasonCheck.ok) {
      res.status(400).json({ error: reasonCheck.error });
      return;
    }
    const nextDesc = descCheck.value;

    const priceCheck =
      sellingPriceIdr !== undefined
        ? validateNonNegativeInteger(sellingPriceIdr, 'Harga jual produk')
        : { ok: true as const, value: existing.selling_price_idr };
    if (!priceCheck.ok) {
      res.status(400).json({ error: priceCheck.error });
      return;
    }

    const dupSku = db.prepare('SELECT id FROM products WHERE sku = ? AND id != ?').get(nextSku, productId);
    if (dupSku) {
      res.status(409).json({ error: `SKU "${nextSku}" sudah dipakai produk lain.` });
      return;
    }

    const existingVariants = db
      .prepare('SELECT id, sku, name, price_idr, is_available, is_archived FROM product_variants WHERE product_id = ?')
      .all(productId) as Array<{
      id: number;
      sku: string;
      name: string;
      price_idr: number;
      is_available: number;
      is_archived: number;
    }>;
    const existingVarMap = new Map(existingVariants.map((ev) => [ev.id, ev]));

    const nextAvail = typeof isAvailable === 'boolean' ? (isAvailable ? 1 : 0) : existing.is_available;
    const nextArch = typeof isArchived === 'boolean' ? (isArchived ? 1 : 0) : existing.is_archived;
    const nextHasVariants = typeof hasVariants === 'boolean' ? hasVariants : existing.has_variants === 1;
    const reasonText = reasonCheck.value || 'Pembaruan data produk';

    let parsedVariants: VariantInput[] | null = null;
    if (variants !== undefined || (typeof hasVariants === 'boolean' && hasVariants)) {
      const pVar = parseVariantsInput(variants ?? [], nextHasVariants);
      if (!pVar.ok) {
        res.status(400).json({ error: pVar.error });
        return;
      }
      for (const v of pVar.variants) {
        if (v.id !== undefined && !existingVarMap.has(v.id)) {
          res.status(400).json({ error: `Varian ID ${v.id} tidak valid untuk produk ini.` });
          return;
        }
        if (v.sku === nextSku) {
          res.status(400).json({ error: `SKU varian "${v.sku}" tidak boleh sama dengan SKU produk utama.` });
          return;
        }
        const conflictProd = db.prepare('SELECT id FROM products WHERE sku = ?').get(v.sku);
        if (conflictProd) {
          res.status(409).json({ error: `SKU varian "${v.sku}" sudah digunakan oleh produk lain.` });
          return;
        }
        const conflict = db
          .prepare('SELECT id, product_id FROM product_variants WHERE sku = ?')
          .get(v.sku) as { id: number; product_id: number } | undefined;
        if (conflict && conflict.id !== v.id) {
          res.status(409).json({ error: `SKU varian "${v.sku}" sudah digunakan.` });
          return;
        }
      }
      parsedVariants = pVar.variants;
    }

    const dupVarSkuForMain = db
      .prepare('SELECT id, product_id FROM product_variants WHERE sku = ?')
      .get(nextSku) as { id: number; product_id: number } | undefined;
    if (dupVarSkuForMain && (parsedVariants === null || dupVarSkuForMain.product_id !== productId)) {
      res.status(409).json({ error: `SKU "${nextSku}" sudah digunakan oleh varian produk.` });
      return;
    }

    const existingModRows = db
      .prepare('SELECT modifier_id FROM product_modifiers WHERE product_id = ? ORDER BY modifier_id ASC')
      .all(productId) as Array<{ modifier_id: number }>;
    const prevModifierIds = existingModRows.map((m) => m.modifier_id);
    const prevModifierSet = new Set(prevModifierIds);

    let nextModifierIdsToSave: number[] | null = null;
    if (Array.isArray(modifierIds)) {
      nextModifierIdsToSave = Array.from(
        new Set(modifierIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)),
      );
      const checkModStmt = db.prepare('SELECT id, is_archived FROM modifiers WHERE id = ?');
      for (const mId of nextModifierIdsToSave) {
        const modRow = checkModStmt.get(mId) as { id: number; is_archived: number } | undefined;
        if (!modRow || (modRow.is_archived === 1 && !prevModifierSet.has(mId))) {
          res.status(400).json({ error: 'Terdapat modifier yang tidak ditemukan atau sudah diarsipkan.' });
          return;
        }
      }
    }

    const now = new Date().toISOString();

    withTransaction(db, () => {
      db.prepare(
        `UPDATE products
         SET category_id = ?, sku = ?, name = ?, description = ?, selling_price_idr = ?,
             is_available = ?, is_archived = ?, has_variants = ?, updated_at = ?
         WHERE id = ?`,
      ).run(
        nextCategoryId,
        nextSku,
        nextName,
        nextDesc,
        priceCheck.value,
        nextAvail,
        nextArch,
        nextHasVariants ? 1 : 0,
        now,
        productId,
      );

      const priceOrStatusChanged =
        priceCheck.value !== existing.selling_price_idr ||
        nextAvail !== existing.is_available ||
        nextArch !== existing.is_archived;

      const insertHist = db.prepare(
        `INSERT INTO product_price_histories (product_id, variant_id, old_price_idr, new_price_idr, old_available, new_available, old_archived, new_archived, reason, changed_by, changed_by_name, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      if (priceOrStatusChanged) {
        insertHist.run(
          productId,
          null,
          existing.selling_price_idr,
          priceCheck.value,
          existing.is_available,
          nextAvail,
          existing.is_archived,
          nextArch,
          reasonText,
          actor.id,
          actor.fullName,
          now,
        );
      }

      if (parsedVariants !== null) {
        const retainedIds = new Set<number>();

        const updateVar = db.prepare(
          `UPDATE product_variants SET sku = ?, name = ?, price_idr = ?, is_available = ?, is_archived = ?, updated_at = ? WHERE id = ? AND product_id = ?`,
        );
        const insertVar = db.prepare(
          `INSERT INTO product_variants (product_id, sku, name, price_idr, is_available, is_archived, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const v of parsedVariants) {
          const vAvail = v.isAvailable === false ? 0 : 1;
          const vArch = v.isArchived ? 1 : 0;
          if (v.id && existingVarMap.has(v.id)) {
            const prev = existingVarMap.get(v.id)!;
            retainedIds.add(v.id);
            updateVar.run(v.sku, v.name, v.priceIdr, vAvail, vArch, now, v.id, productId);
            if (prev.price_idr !== v.priceIdr || prev.is_available !== vAvail || prev.is_archived !== vArch) {
              insertHist.run(
                productId,
                v.id,
                prev.price_idr,
                v.priceIdr,
                prev.is_available,
                vAvail,
                prev.is_archived,
                vArch,
                `${reasonText} (varian ${v.name})`,
                actor.id,
                actor.fullName,
                now,
              );
            }
          } else {
            const vInfo = insertVar.run(productId, v.sku, v.name, v.priceIdr, vAvail, vArch, now, now);
            insertHist.run(
              productId,
              Number(vInfo.lastInsertRowid),
              null,
              v.priceIdr,
              null,
              vAvail,
              null,
              vArch,
              `Varian baru ditambahkan (${v.name})`,
              actor.id,
              actor.fullName,
              now,
            );
          }
        }

        // Archive unretained variants cleanly instead of hard deleting to preserve historical references
        const archiveMissingVar = db.prepare(
          `UPDATE product_variants SET is_archived = 1, is_available = 0, updated_at = ? WHERE id = ?`,
        );
        for (const ev of existingVariants) {
          if (!retainedIds.has(ev.id) && ev.is_archived === 0) {
            archiveMissingVar.run(now, ev.id);
            insertHist.run(
              productId,
              ev.id,
              ev.price_idr,
              ev.price_idr,
              ev.is_available,
              0,
              0,
              1,
              `${reasonText} (varian ${ev.name} diarsipkan)`,
              actor.id,
              actor.fullName,
              now,
            );
          }
        }
      } else if (!nextHasVariants) {
        const archiveAllVar = db.prepare(
          `UPDATE product_variants SET is_archived = 1, is_available = 0, updated_at = ? WHERE id = ?`,
        );
        for (const ev of existingVariants) {
          if (ev.is_archived === 0) {
            archiveAllVar.run(now, ev.id);
            insertHist.run(
              productId,
              ev.id,
              ev.price_idr,
              ev.price_idr,
              ev.is_available,
              0,
              0,
              1,
              `${reasonText} (varian ${ev.name} dinonaktifkan karena produk menjadi tunggal)`,
              actor.id,
              actor.fullName,
              now,
            );
          }
        }
      }

      if (nextModifierIdsToSave !== null) {
        db.prepare('DELETE FROM product_modifiers WHERE product_id = ?').run(productId);
        const insertMod = db.prepare('INSERT OR IGNORE INTO product_modifiers (product_id, modifier_id) VALUES (?, ?)');
        for (const mId of nextModifierIdsToSave) {
          insertMod.run(productId, mId);
        }
      }

      const activeVarCountRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM product_variants WHERE product_id = ? AND is_archived = 0')
        .get(productId) as { cnt: number };

      const actionName =
        nextArch !== existing.is_archived
          ? nextArch === 1
            ? 'PRODUCT_ARCHIVED'
            : 'PRODUCT_RESTORED'
          : 'PRODUCT_UPDATED';

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: actionName,
        entityType: 'product',
        entityId: productId,
        summary: `Memperbarui produk "${nextName}" [${nextSku}] (${nextArch === 1 ? 'Diarsipkan' : nextAvail === 1 ? 'Tersedia POS' : 'Nonaktif POS'})`,
        before: {
          categoryId: existing.category_id,
          sku: existing.sku,
          name: existing.name,
          sellingPriceIdr: existing.selling_price_idr,
          hasVariants: existing.has_variants === 1,
          variantCount: existingVariants.filter((ev) => ev.is_archived === 0).length,
          modifierIds: prevModifierIds,
          isAvailable: existing.is_available === 1,
          isArchived: existing.is_archived === 1,
        },
        after: {
          categoryId: nextCategoryId,
          sku: nextSku,
          name: nextName,
          sellingPriceIdr: priceCheck.value,
          hasVariants: nextHasVariants,
          variantCount: activeVarCountRow.cnt,
          modifierIds: nextModifierIdsToSave ?? prevModifierIds,
          isAvailable: nextAvail === 1,
          isArchived: nextArch === 1,
          reason: reasonText,
        },
      });
    });

    res.json({ message: 'Produk berhasil diperbarui.' });
  } catch (error) {
    console.error('Update product failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui produk.' });
  }
});

masterProductsRouter.get(
  '/products/price-history',
  requireAnyPermission(['products.view', 'products.manage']),
  (req, res) => {
    try {
      const db = getDb();
      const productIdFilter = Number(req.query['productId']);
      const rawLimit = Number(req.query['limit'] ?? 200);
      const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(10, Math.trunc(rawLimit))) : 200;

      const conditions: string[] = [];
      const params: Array<string | number> = [];
      if (Number.isInteger(productIdFilter) && productIdFilter > 0) {
        conditions.push('h.product_id = ?');
        params.push(productIdFilter);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = db
        .prepare(
          `SELECT h.id, h.product_id, p.name AS product_name, p.sku AS product_sku,
                  h.variant_id, pv.name AS variant_name,
                  h.old_price_idr, h.new_price_idr, h.old_available, h.new_available,
                  h.old_archived, h.new_archived, h.reason, h.changed_by_name, h.created_at
           FROM product_price_histories h
           INNER JOIN products p ON p.id = h.product_id
           LEFT JOIN product_variants pv ON pv.id = h.variant_id
           ${whereClause}
           ORDER BY h.id DESC
           LIMIT ?`,
        )
        .all(...params, limit) as Array<{
        id: number;
        product_id: number;
        product_name: string;
        product_sku: string;
        variant_id: number | null;
        variant_name: string | null;
        old_price_idr: number | null;
        new_price_idr: number;
        old_available: number | null;
        new_available: number;
        old_archived: number | null;
        new_archived: number;
        reason: string;
        changed_by_name: string;
        created_at: string;
      }>;

      res.json({
        histories: rows.map((h) => ({
          id: h.id,
          productId: h.product_id,
          productName: h.product_name,
          productSku: h.product_sku,
          variantId: h.variant_id,
          variantName: h.variant_name,
          oldPriceIdr: h.old_price_idr,
          newPriceIdr: h.new_price_idr,
          oldAvailable: h.old_available === null ? null : h.old_available === 1,
          newAvailable: h.new_available === 1,
          oldArchived: h.old_archived === null ? null : h.old_archived === 1,
          newArchived: h.new_archived === 1,
          reason: h.reason,
          changedByName: h.changed_by_name,
          createdAt: h.created_at,
        })),
      });
    } catch (error) {
      console.error('List product price history failed:', error);
      res.status(500).json({ error: 'Gagal memuat histori harga produk.' });
    }
  },
);
