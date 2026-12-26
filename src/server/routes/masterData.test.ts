import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { closeDb, createDatabaseConnection, getDb, withTransaction } from '../../db/database.ts';
import { hashPassword } from '../../lib/security.ts';
import { authRouter } from './auth.ts';
import { dashboardRouter } from './dashboard.ts';
import { masterInventoryRouter } from './masterInventory.ts';
import { masterProductsRouter } from './masterProducts.ts';
import { masterRecipesRouter, promoteDueScheduledRecipeVersions } from './masterRecipes.ts';
import { masterSuppliersRouter } from './masterSuppliers.ts';

let tmpDir = '';
let previousDbEnv: string | undefined;
let server: http.Server;
let baseUrl = '';
let ownerToken = '';
let kasirToken = '';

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
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-phase2-int-'));
  process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
  closeDb();

  const db = getDb();
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/master', masterProductsRouter);
  app.use('/api/master', masterInventoryRouter);
  app.use('/api/master/suppliers', masterSuppliersRouter);
  app.use('/api/master/recipes', masterRecipesRouter);

  server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  // Bootstrap Owner account via HTTP
  const setupRes = await apiFetch<{ token: string }>('/api/auth/setup-owner', {
    method: 'POST',
    body: {
      fullName: 'Owner Test',
      username: 'owner.test',
      email: 'owner.test@gavii.id',
      password: 'Password123!',
    },
  });
  assert.equal(setupRes.status, 201);
  ownerToken = setupRes.data.token;

  // Insert Kasir user and log in via HTTP
  const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
  const now = new Date().toISOString();
  withTransaction(db, () => {
    const info = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('kasir.test', 'kasir.test@gavii.id', 'Kasir Test', hashPassword('KasirPass123!'), kasirRole.id, now, now);
    db.prepare(
      `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
    ).run(Number(info.lastInsertRowid), kasirRole.id, now);
  });

  const kasirLogin = await apiFetch<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'kasir.test', password: 'KasirPass123!' },
  });
  assert.equal(kasirLogin.status, 200);
  kasirToken = kasirLogin.data.token;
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

describe('Phase 2 Master Data Integration & Audit Remediation Tests', () => {
  it('migrates legacy ON DELETE CASCADE constraints while preserving existing data', () => {
    const migPath = path.join(tmpDir, 'legacy-cascade.db');
    const raw = new DatabaseSync(migPath);
    raw.exec(`
      CREATE TABLE roles (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL, is_system INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, module TEXT NOT NULL, label TEXT NOT NULL, description TEXT NOT NULL, sensitive INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE role_permissions (role_id INTEGER NOT NULL, permission_id INTEGER NOT NULL, PRIMARY KEY (role_id, permission_id));
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, password_hash TEXT NOT NULL, role_id INTEGER NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE user_roles (user_id INTEGER NOT NULL, role_id INTEGER NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, assigned_by INTEGER, assigned_at TEXT NOT NULL, PRIMARY KEY (user_id, role_id));
      CREATE TABLE user_permissions (user_id INTEGER NOT NULL, permission_id INTEGER NOT NULL, granted INTEGER NOT NULL, updated_by INTEGER, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, permission_id));
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, description TEXT NOT NULL, updated_by INTEGER, updated_at TEXT NOT NULL);
      CREATE TABLE audit_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, actor_name TEXT NOT NULL, actor_role TEXT NOT NULL, action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT, summary TEXT NOT NULL, before_json TEXT, after_json TEXT, created_at TEXT NOT NULL);
      CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, slug TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, category_id INTEGER NOT NULL, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', selling_price_idr INTEGER NOT NULL, is_available INTEGER NOT NULL DEFAULT 1, is_archived INTEGER NOT NULL DEFAULT 0, has_variants INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE product_variants (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, price_idr INTEGER NOT NULL, is_available INTEGER NOT NULL DEFAULT 1, is_archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE);
      CREATE TABLE modifiers (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, group_name TEXT NOT NULL, price_delta_idr INTEGER NOT NULL DEFAULT 0, is_available INTEGER NOT NULL DEFAULT 1, is_archived INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE product_modifiers (product_id INTEGER NOT NULL, modifier_id INTEGER NOT NULL, PRIMARY KEY (product_id, modifier_id));
      CREATE TABLE product_price_histories (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, variant_id INTEGER, old_price_idr INTEGER, new_price_idr INTEGER NOT NULL, old_available INTEGER, new_available INTEGER NOT NULL, old_archived INTEGER, new_archived INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', changed_by INTEGER, changed_by_name TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE, FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE);
      CREATE TABLE units (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL, is_base INTEGER NOT NULL DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE unit_conversions (id INTEGER PRIMARY KEY AUTOINCREMENT, from_unit_id INTEGER NOT NULL, to_unit_id INTEGER NOT NULL, multiplier REAL NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY (from_unit_id) REFERENCES units(id) ON DELETE CASCADE, FOREIGN KEY (to_unit_id) REFERENCES units(id) ON DELETE CASCADE);
      CREATE TABLE ingredients (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Umum', base_unit_id INTEGER NOT NULL, current_stock REAL NOT NULL DEFAULT 0, minimum_stock REAL NOT NULL DEFAULT 0, avg_cost_milli_idr INTEGER NOT NULL DEFAULT 0, is_archived INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, contact_person TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', payment_terms TEXT NOT NULL DEFAULT 'Cash', notes TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE recipes (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, variant_id INTEGER, name TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', is_active INTEGER NOT NULL DEFAULT 1, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE, FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE);
      CREATE TABLE recipe_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, recipe_id INTEGER NOT NULL, version_number INTEGER NOT NULL, effective_from TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, created_by INTEGER, created_by_name TEXT NOT NULL, created_at TEXT NOT NULL, FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE);
      CREATE TABLE recipe_items (id INTEGER PRIMARY KEY AUTOINCREMENT, recipe_version_id INTEGER NOT NULL, ingredient_id INTEGER NOT NULL, quantity REAL NOT NULL, unit_id INTEGER NOT NULL, quantity_in_base_unit REAL NOT NULL, notes TEXT NOT NULL DEFAULT '', FOREIGN KEY (recipe_version_id) REFERENCES recipe_versions(id) ON DELETE CASCADE);

      INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (1, 'Kopi', 'kopi', '2026-01-01', '2026-01-01');
      INSERT INTO products (id, category_id, sku, name, selling_price_idr, has_variants, created_at, updated_at) VALUES (1, 1, 'ESP', 'Espresso', 15000, 1, '2026-01-01', '2026-01-01');
      INSERT INTO product_variants (id, product_id, sku, name, price_idr, created_at, updated_at) VALUES (1, 1, 'ESP-DBL', 'Double', 18000, '2026-01-01', '2026-01-01');
      INSERT INTO product_price_histories (id, product_id, variant_id, new_price_idr, new_available, new_archived, changed_by_name, created_at) VALUES (1, 1, 1, 18000, 1, 0, 'Owner', '2026-01-01');
      INSERT INTO units (id, code, name, category, is_base, created_at, updated_at) VALUES (1, 'g', 'Gram', 'weight', 1, '2026-01-01', '2026-01-01');
      INSERT INTO ingredients (id, sku, name, base_unit_id, created_at, updated_at) VALUES (1, 'BEAN', 'Kopi Arabika', 1, '2026-01-01', '2026-01-01');
      INSERT INTO recipes (id, product_id, variant_id, name, created_at, updated_at) VALUES (1, 1, 1, 'Resep Espresso Double', '2026-01-01', '2026-01-01');
      INSERT INTO recipe_versions (id, recipe_id, version_number, effective_from, status, created_by_name, created_at) VALUES (1, 1, 1, '2026-01-01', 'active', 'Owner', '2026-01-01');
      INSERT INTO recipe_items (id, recipe_version_id, ingredient_id, quantity, unit_id, quantity_in_base_unit) VALUES (1, 1, 1, 18, 1, 18);
    `);
    raw.close();

    const migrated = createDatabaseConnection(migPath);
    try {
      const sqlRows = migrated
        .prepare(
          `SELECT name, sql FROM sqlite_master WHERE type = 'table'
           AND name IN ('product_variants', 'product_price_histories', 'unit_conversions', 'recipes', 'recipe_versions', 'recipe_items')`,
        )
        .all() as Array<{ name: string; sql: string }>;

      for (const r of sqlRows) {
        assert.equal(/ON DELETE CASCADE/i.test(r.sql), false, `Expected cascade removed from ${r.name}`);
      }
      assert.equal((migrated.prepare('SELECT COUNT(*) c FROM recipe_items').get() as { c: number }).c, 1);
      assert.equal((migrated.prepare('SELECT COUNT(*) c FROM product_price_histories').get() as { c: number }).c, 1);
    } finally {
      migrated.close();
    }
  });

  it('enforces product validation, cross-table SKU uniqueness, and variant archival history', async () => {
    // Create active & inactive categories
    const catActive = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Minuman Signature', sortOrder: 1 },
    });
    assert.equal(catActive.status, 201);

    const catInactive = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Kategori Nonaktif', sortOrder: 2 },
    });
    assert.equal(catInactive.status, 201);
    await apiFetch(`/api/master/categories/${catInactive.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });

    // Reject creating product under inactive category
    const badCatProd = await apiFetch<{ error: string }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catInactive.data.id,
        sku: 'BAD-CAT-1',
        name: 'Produk Kategori Nonaktif',
        sellingPriceIdr: 15000,
      },
    });
    assert.equal(badCatProd.status, 400);

    // Create modifier, archive one modifier, reject archived modifier on new product
    const modActive = await apiFetch<{ id: number }>('/api/master/modifiers', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Oat Milk', groupName: 'Susu', priceDeltaIdr: 5000 },
    });
    assert.equal(modActive.status, 201);

    const modArchived = await apiFetch<{ id: number }>('/api/master/modifiers', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Lama Syrup', groupName: 'Sirup', priceDeltaIdr: 3000 },
    });
    await apiFetch(`/api/master/modifiers/${modArchived.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isArchived: true },
    });

    const badModProd = await apiFetch('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catActive.data.id,
        sku: 'BAD-MOD-1',
        name: 'Produk Modifier Arsip',
        sellingPriceIdr: 18000,
        modifierIds: [modArchived.data.id],
      },
    });
    assert.equal(badModProd.status, 400);

    // Create product with 2 variants
    const prodRes = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catActive.data.id,
        sku: 'KOP-SUSU',
        name: 'Es Kopi Susu Gavii',
        sellingPriceIdr: 20000,
        hasVariants: true,
        variants: [
          { name: 'Reguler', sku: 'KOP-SUSU-REG', priceIdr: 20000 },
          { name: 'Large', sku: 'KOP-SUSU-LRG', priceIdr: 25000 },
        ],
        modifierIds: [modActive.data.id],
      },
    });
    assert.equal(prodRes.status, 201);

    // Cross-table SKU collision: main SKU == existing variant SKU -> 409
    const crossCollision = await apiFetch('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: {
        categoryId: catActive.data.id,
        sku: 'KOP-SUSU-REG',
        name: 'Produk Tabrakan SKU Varian',
        sellingPriceIdr: 22000,
      },
    });
    assert.equal(crossCollision.status, 409);

    // Switch product to single mode (hasVariants: false) -> archives variants & logs price history
    const switchSingle = await apiFetch(`/api/master/products/${prodRes.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        hasVariants: false,
        changeReason: 'Penyederhanaan ukuran menu',
      },
    });
    assert.equal(switchSingle.status, 200);

    const histRes = await apiFetch<{ histories: Array<{ variantId: number | null; newArchived: boolean }> }>(
      `/api/master/products/price-history?productId=${prodRes.data.id}`,
      { token: ownerToken },
    );
    assert.equal(histRes.status, 200);
    const archivedVariantHist = histRes.data.histories.filter((h) => h.variantId !== null && h.newArchived === true);
    assert.equal(archivedVariantHist.length, 2);
  });

  it('enforces unit conversion dimension guard, recipe recalculation, and RBAC cost masking', async () => {
    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    assert.equal(unitsRes.status, 200);
    const unitByCode = new Map(unitsRes.data.units.map((u) => [u.code, u.id]));

    // Cross-dimension weight (g) <-> volume (ml) must reject 400
    const badConv = await apiFetch('/api/master/unit-conversions', {
      method: 'POST',
      token: ownerToken,
      body: { fromUnitId: unitByCode.get('g'), toUnitId: unitByCode.get('ml'), multiplier: 1 },
    });
    assert.equal(badConv.status, 400);

    // Create custom packaging unit 'btl' and conversion 1 btl = 500 ml
    const btlUnit = await apiFetch<{ id: number }>('/api/master/units', {
      method: 'POST',
      token: ownerToken,
      body: { code: 'btl', name: 'Botol', category: 'count' },
    });
    assert.equal(btlUnit.status, 201);

    const convBtlMl = await apiFetch<{ id: number }>('/api/master/unit-conversions', {
      method: 'POST',
      token: ownerToken,
      body: { fromUnitId: btlUnit.data.id, toUnitId: unitByCode.get('ml'), multiplier: 500 },
    });
    assert.equal(convBtlMl.status, 201);

    // Reject fractional referenceCostIdr
    const badCostIng = await apiFetch('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'SYR-AREN-BAD',
        name: 'Sirup Aren',
        baseUnitId: unitByCode.get('ml'),
        minimumStock: 100,
        referenceCostIdr: 25.5,
      },
    });
    assert.equal(badCostIng.status, 400);

    // Create ingredient with base unit 'ml'
    const ingRes = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: {
        sku: 'SYR-AREN',
        name: 'Sirup Gula Aren',
        baseUnitId: unitByCode.get('ml'),
        minimumStock: 500,
        referenceCostIdr: 30,
      },
    });
    assert.equal(ingRes.status, 201);

    // Kasir sees 200 on ingredients list, but avgCostMilliIdr MUST be masked as null
    const kasirIng = await apiFetch<{ ingredients: Array<{ id: number; avgCostMilliIdr: number | null }> }>(
      '/api/master/ingredients',
      { token: kasirToken },
    );
    assert.equal(kasirIng.status, 200);
    assert.equal(kasirIng.data.ingredients[0].avgCostMilliIdr, null);

    // Owner sees actual numeric avgCostMilliIdr = 30000
    const ownerIng = await apiFetch<{ ingredients: Array<{ id: number; avgCostMilliIdr: number | null }> }>(
      '/api/master/ingredients',
      { token: ownerToken },
    );
    assert.equal(ownerIng.status, 200);
    assert.equal(ownerIng.data.ingredients[0].avgCostMilliIdr, 30000);

    // Kasir blocked from recipes & mutations
    const kasirRec = await apiFetch('/api/master/recipes', { token: kasirToken });
    assert.equal(kasirRec.status, 403);

    // Create category + active product for recipe test
    const cat = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Resep Test', sortOrder: 5 },
    });
    const prod = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: cat.data.id, sku: 'AREN-LATTE', name: 'Aren Latte', sellingPriceIdr: 24000 },
    });

    // Recipe uses 0.1 btl of Sirup Gula Aren (initial conversion: 0.1 * 500 = 50 ml)
    const recRes = await apiFetch<{ recipeId: number; versionId: number }>('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prod.data.id,
        items: [{ ingredientId: ingRes.data.id, quantity: 0.1, unitId: btlUnit.data.id }],
      },
    });
    assert.equal(recRes.status, 201);

    // Attempting to change ingredient baseUnitId after recipe reference must fail with 409
    const lockBaseUnit = await apiFetch(`/api/master/ingredients/${ingRes.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { baseUnitId: unitByCode.get('g') },
    });
    assert.equal(lockBaseUnit.status, 409);

    // Attempting to deactivate unit 'btl' used in active recipe must fail with 409
    const lockUnitDisable = await apiFetch(`/api/master/units/${btlUnit.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });
    assert.equal(lockUnitDisable.status, 409);

    // Attempting to deactivate btl -> ml conversion relied upon by active recipe must fail with 409
    const lockConvDisable = await apiFetch(`/api/master/unit-conversions/${convBtlMl.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isActive: false },
    });
    assert.equal(lockConvDisable.status, 409);

    // Updating conversion multiplier 1 btl = 750 ml recalculates recipe_items.quantity_in_base_unit to 75 ml
    const updConv = await apiFetch<{ updatedRecipeItemsCount: number }>(
      `/api/master/unit-conversions/${convBtlMl.data.id}`,
      {
        method: 'PATCH',
        token: ownerToken,
        body: { multiplier: 750 },
      },
    );
    assert.equal(updConv.status, 200);
    assert.equal(updConv.data.updatedRecipeItemsCount, 1);

    const recipesList = await apiFetch<{
      recipes: Array<{ id: number; activeVersion: { items: Array<{ quantityInBaseUnit: number }> } }>;
    }>('/api/master/recipes', { token: ownerToken });
    const targetRec = recipesList.data.recipes.find((r) => r.id === recRes.data.recipeId);
    assert.equal(targetRec?.activeVersion.items[0].quantityInBaseUnit, 75);
  });

  it('auto-promotes due scheduled recipe versions and blocks recipes on archived products', async () => {
    const db = getDb();
    const cat = await apiFetch<{ id: number }>('/api/master/categories', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Promo Test', sortOrder: 6 },
    });
    const prod = await apiFetch<{ id: number }>('/api/master/products', {
      method: 'POST',
      token: ownerToken,
      body: { categoryId: cat.data.id, sku: 'MATCHA-STD', name: 'Matcha Latte', sellingPriceIdr: 26000 },
    });
    const unitsRes = await apiFetch<{ units: Array<{ id: number; code: string }> }>('/api/master/units', {
      token: ownerToken,
    });
    const gramId = unitsRes.data.units.find((u) => u.code === 'g')!.id;
    const ing = await apiFetch<{ id: number }>('/api/master/ingredients', {
      method: 'POST',
      token: ownerToken,
      body: { sku: 'MATCHA-PWD', name: 'Bubuk Matcha', baseUnitId: gramId, minimumStock: 50, referenceCostIdr: 900 },
    });

    // v1 active immediately
    const v1 = await apiFetch<{ recipeId: number }>('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prod.data.id,
        items: [{ ingredientId: ing.data.id, quantity: 10, unitId: gramId }],
      },
    });
    assert.equal(v1.status, 201);

    // v2 scheduled in future
    const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const v2 = await apiFetch<{ recipeId: number; versionNumber: number; status: string }>('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prod.data.id,
        effectiveFrom: futureIso,
        items: [{ ingredientId: ing.data.id, quantity: 12, unitId: gramId }],
      },
    });
    assert.equal(v2.status, 201);
    assert.equal(v2.data.status, 'scheduled');

    // Simulate time passing beyond futureIso and run promotion helper
    const promoted = promoteDueScheduledRecipeVersions(db, new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString());
    assert.equal(promoted, 1);

    const listAfter = await apiFetch<{
      recipes: Array<{ id: number; activeVersion: { versionNumber: number; effectiveFrom: string } }>;
    }>('/api/master/recipes', { token: ownerToken });
    const rec = listAfter.data.recipes.find((r) => r.id === v1.data.recipeId);
    assert.equal(rec?.activeVersion.versionNumber, 2);
    assert.equal(rec?.activeVersion.effectiveFrom, futureIso);

    // Archiving product prevents creating new recipe version
    await apiFetch(`/api/master/products/${prod.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: { isArchived: true, changeReason: 'Menu diarsipkan' },
    });
    const blockedRec = await apiFetch('/api/master/recipes', {
      method: 'POST',
      token: ownerToken,
      body: {
        productId: prod.data.id,
        items: [{ ingredientId: ing.data.id, quantity: 14, unitId: gramId }],
      },
    });
    assert.equal(blockedRec.status, 400);
  });

  it('validates supplier phone numbers and records full before/after snapshots in audit logs', async () => {
    const db = getDb();
    const badPhone = await apiFetch('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: {
        code: 'SUP-BAD',
        name: 'Supplier Nomor Salah',
        phone: 'bukan-nomor',
      },
    });
    assert.equal(badPhone.status, 400);

    const created = await apiFetch<{ id: number }>('/api/master/suppliers', {
      method: 'POST',
      token: ownerToken,
      body: {
        code: 'SUP-KOPI',
        name: 'PT Kopi Nusantara',
        contactPerson: 'Budi',
        phone: '+62 812-9000-1111',
        email: 'sales@kopi.id',
        address: 'Jl. Merdeka No. 1',
        paymentTerms: 'Net 14',
        notes: 'Pengiriman Senin',
      },
    });
    assert.equal(created.status, 201);

    const updated = await apiFetch(`/api/master/suppliers/${created.data.id}`, {
      method: 'PATCH',
      token: ownerToken,
      body: {
        contactPerson: 'Siti',
        paymentTerms: 'Net 30',
        notes: 'Pengiriman Senin & Kamis',
      },
    });
    assert.equal(updated.status, 200);

    const auditRow = db
      .prepare(
        `SELECT before_json, after_json FROM audit_logs WHERE action = 'SUPPLIER_UPDATED' AND entity_id = ? ORDER BY id DESC LIMIT 1`,
      )
      .get(String(created.data.id)) as { before_json: string; after_json: string } | undefined;
    assert.ok(auditRow);
    const beforeObj = JSON.parse(auditRow.before_json);
    const afterObj = JSON.parse(auditRow.after_json);
    assert.equal(beforeObj.contactPerson, 'Budi');
    assert.equal(beforeObj.paymentTerms, 'Net 14');
    assert.equal(afterObj.contactPerson, 'Siti');
    assert.equal(afterObj.paymentTerms, 'Net 30');
  });
});
