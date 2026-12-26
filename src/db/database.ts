import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS_CATALOG,
  ROLES_CATALOG,
  type PermissionCode,
  type RoleCode,
} from '../lib/rbac.ts';

let singletonDb: DatabaseSync | null = null;
let singletonDbPath: string | null = null;

export function getDefaultDbPath(): string {
  return path.resolve(process.cwd(), 'data', 'gavii.db');
}

export function createDatabaseConnection(dbPath: string = getDefaultDbPath()): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initializeFoundationSchema(db);
  seedFoundationData(db);
  return db;
}

export function getDb(): DatabaseSync {
  const targetPath = process.env['GAVII_DB_PATH'] || getDefaultDbPath();
  if (!singletonDb || singletonDbPath !== targetPath) {
    if (singletonDb) {
      singletonDb.close();
    }
    singletonDb = createDatabaseConnection(targetPath);
    singletonDbPath = targetPath;
  }
  return singletonDb;
}

export function closeDb(): void {
  if (singletonDb) {
    singletonDb.close();
    singletonDb = null;
    singletonDbPath = null;
  }
}

export function withTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw error;
  }
}

function initializeFoundationSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      module TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      sensitive INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INTEGER NOT NULL,
      permission_id INTEGER NOT NULL,
      PRIMARY KEY (role_id, permission_id),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role_id INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (role_id) REFERENCES roles(id)
    );

    CREATE TABLE IF NOT EXISTS user_roles (
      user_id INTEGER NOT NULL,
      role_id INTEGER NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0,
      assigned_by INTEGER,
      assigned_at TEXT NOT NULL,
      PRIMARY KEY (user_id, role_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_permissions (
      user_id INTEGER NOT NULL,
      permission_id INTEGER NOT NULL,
      granted INTEGER NOT NULL CHECK (granted IN (0, 1)),
      updated_by INTEGER,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, permission_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      description TEXT NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_name TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      summary TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_username ON users(username);
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users(role_id);
    CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, action);

    -- Phase 2: Master Data (PRD Section 8.1)
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category_id INTEGER NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      selling_price_idr INTEGER NOT NULL CHECK (selling_price_idr >= 0),
      is_available INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      has_variants INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE TABLE IF NOT EXISTS product_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      price_idr INTEGER NOT NULL CHECK (price_idr >= 0),
      is_available INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE TABLE IF NOT EXISTS modifiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      group_name TEXT NOT NULL,
      price_delta_idr INTEGER NOT NULL DEFAULT 0 CHECK (price_delta_idr >= 0),
      is_available INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (group_name, name)
    );

    CREATE TABLE IF NOT EXISTS product_modifiers (
      product_id INTEGER NOT NULL,
      modifier_id INTEGER NOT NULL,
      PRIMARY KEY (product_id, modifier_id),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (modifier_id) REFERENCES modifiers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS product_price_histories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      variant_id INTEGER,
      old_price_idr INTEGER,
      new_price_idr INTEGER NOT NULL,
      old_available INTEGER,
      new_available INTEGER NOT NULL,
      old_archived INTEGER,
      new_archived INTEGER NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      changed_by INTEGER,
      changed_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (variant_id) REFERENCES product_variants(id)
    );

    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('weight', 'volume', 'count')),
      is_base INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS unit_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      from_unit_id INTEGER NOT NULL,
      to_unit_id INTEGER NOT NULL,
      multiplier REAL NOT NULL CHECK (multiplier > 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (from_unit_id, to_unit_id),
      CHECK (from_unit_id != to_unit_id),
      FOREIGN KEY (from_unit_id) REFERENCES units(id),
      FOREIGN KEY (to_unit_id) REFERENCES units(id)
    );

    CREATE TABLE IF NOT EXISTS ingredients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Umum',
      base_unit_id INTEGER NOT NULL,
      current_stock REAL NOT NULL DEFAULT 0,
      minimum_stock REAL NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
      avg_cost_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (avg_cost_milli_idr >= 0),
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (base_unit_id) REFERENCES units(id)
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Cash',
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recipes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      variant_id INTEGER,
      name TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (variant_id) REFERENCES product_variants(id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_product_variant
      ON recipes(product_id, COALESCE(variant_id, 0));

    CREATE TABLE IF NOT EXISTS recipe_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipe_id INTEGER NOT NULL,
      version_number INTEGER NOT NULL CHECK (version_number >= 1),
      effective_from TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('active', 'scheduled', 'superseded')),
      created_by INTEGER,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (recipe_id, version_number),
      FOREIGN KEY (recipe_id) REFERENCES recipes(id)
    );

    CREATE TABLE IF NOT EXISTS recipe_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipe_version_id INTEGER NOT NULL,
      ingredient_id INTEGER NOT NULL,
      quantity REAL NOT NULL CHECK (quantity > 0),
      unit_id INTEGER NOT NULL,
      quantity_in_base_unit REAL NOT NULL CHECK (quantity_in_base_unit > 0),
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (recipe_version_id) REFERENCES recipe_versions(id),
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    );

    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
    CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);
    CREATE INDEX IF NOT EXISTS idx_price_hist_product ON product_price_histories(product_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ingredients_name ON ingredients(name);
    CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);
    CREATE INDEX IF NOT EXISTS idx_recipe_versions_recipe ON recipe_versions(recipe_id, version_number DESC);
    CREATE INDEX IF NOT EXISTS idx_recipe_items_version ON recipe_items(recipe_version_id);

    -- Phase 3: Core Operations (PRD Sections 5.3, 5.4, 5.7, 5.8, 6.1-6.5, 8.1)
    CREATE TABLE IF NOT EXISTS cash_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_code TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      user_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
      opening_cash_idr INTEGER NOT NULL CHECK (opening_cash_idr >= 0),
      expected_cash_idr INTEGER,
      actual_cash_idr INTEGER,
      discrepancy_idr INTEGER,
      discrepancy_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      opened_at TEXT NOT NULL,
      closed_by INTEGER,
      closed_by_name TEXT,
      closed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (closed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      client_request_id TEXT NOT NULL UNIQUE,
      cash_session_id INTEGER NOT NULL,
      cashier_id INTEGER NOT NULL,
      cashier_name TEXT NOT NULL,
      customer_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('completed', 'voided', 'refunded')),
      subtotal_idr INTEGER NOT NULL CHECK (subtotal_idr >= 0),
      discount_idr INTEGER NOT NULL DEFAULT 0 CHECK (discount_idr >= 0),
      tax_enabled INTEGER NOT NULL DEFAULT 0 CHECK (tax_enabled IN (0, 1)),
      tax_rate_percent REAL NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
      tax_idr INTEGER NOT NULL DEFAULT 0 CHECK (tax_idr >= 0),
      service_charge_enabled INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_enabled IN (0, 1)),
      service_charge_rate_percent REAL NOT NULL DEFAULT 0 CHECK (service_charge_rate_percent >= 0),
      service_charge_idr INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_idr >= 0),
      total_idr INTEGER NOT NULL CHECK (total_idr >= 0),
      total_hpp_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_hpp_milli_idr >= 0),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id),
      FOREIGN KEY (cashier_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      product_name TEXT NOT NULL,
      product_sku TEXT NOT NULL,
      variant_id INTEGER,
      variant_name TEXT,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_idr INTEGER NOT NULL CHECK (unit_price_idr >= 0),
      modifier_total_idr INTEGER NOT NULL DEFAULT 0 CHECK (modifier_total_idr >= 0),
      line_total_idr INTEGER NOT NULL CHECK (line_total_idr >= 0),
      recipe_version_id INTEGER,
      hpp_unit_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (hpp_unit_milli_idr >= 0),
      hpp_total_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (hpp_total_milli_idr >= 0),
      modifiers_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (sale_id) REFERENCES sales(id),
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (variant_id) REFERENCES product_variants(id),
      FOREIGN KEY (recipe_version_id) REFERENCES recipe_versions(id)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL,
      cash_session_id INTEGER NOT NULL,
      method TEXT NOT NULL CHECK (method IN ('cash', 'qris', 'transfer', 'card', 'other')),
      cash_account_id INTEGER,
      amount_idr INTEGER NOT NULL CHECK (amount_idr >= 0),
      cash_received_idr INTEGER,
      change_idr INTEGER NOT NULL DEFAULT 0 CHECK (change_idr >= 0),
      reference_code TEXT NOT NULL DEFAULT '',
      paid_at TEXT NOT NULL,
      FOREIGN KEY (sale_id) REFERENCES sales(id),
      FOREIGN KEY (cash_session_id) REFERENCES cash_sessions(id),
      FOREIGN KEY (cash_account_id) REFERENCES cash_accounts(id)
    );

    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL,
      refund_cash_session_id INTEGER,
      refund_type TEXT NOT NULL CHECK (refund_type IN ('void', 'refund')),
      amount_idr INTEGER NOT NULL CHECK (amount_idr >= 0),
      method TEXT NOT NULL CHECK (method IN ('cash', 'qris', 'transfer', 'card', 'other')),
      cash_account_id INTEGER,
      reason TEXT NOT NULL,
      authorized_by INTEGER NOT NULL,
      authorized_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (sale_id) REFERENCES sales(id),
      FOREIGN KEY (refund_cash_session_id) REFERENCES cash_sessions(id),
      FOREIGN KEY (cash_account_id) REFERENCES cash_accounts(id),
      FOREIGN KEY (authorized_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ingredient_id INTEGER NOT NULL,
      movement_type TEXT NOT NULL CHECK (
        movement_type IN (
          'initial',
          'purchase_receipt',
          'sale_deduction',
          'sale_reversal',
          'usage',
          'adjustment_in',
          'adjustment_out',
          'opname_adjustment'
        )
      ),
      quantity_delta_base REAL NOT NULL,
      stock_before REAL NOT NULL,
      stock_after REAL NOT NULL,
      unit_cost_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (unit_cost_milli_idr >= 0),
      total_cost_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_cost_milli_idr >= 0),
      reference_type TEXT NOT NULL DEFAULT '',
      reference_id TEXT,
      reference_code TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      actor_id INTEGER,
      actor_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
      FOREIGN KEY (actor_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS stock_opnames (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opname_number TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('completed')),
      notes TEXT NOT NULL DEFAULT '',
      item_count INTEGER NOT NULL CHECK (item_count >= 1),
      total_variance_items INTEGER NOT NULL DEFAULT 0,
      actor_id INTEGER NOT NULL,
      actor_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (actor_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS stock_opname_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opname_id INTEGER NOT NULL,
      ingredient_id INTEGER NOT NULL,
      ingredient_name TEXT NOT NULL,
      base_unit_code TEXT NOT NULL,
      system_stock REAL NOT NULL,
      physical_stock REAL NOT NULL CHECK (physical_stock >= 0),
      discrepancy REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      cost_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (cost_milli_idr >= 0),
      FOREIGN KEY (opname_id) REFERENCES stock_opnames(id),
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      po_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL,
      supplier_name TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'ordered', 'partial_received', 'received', 'cancelled')),
      subtotal_idr INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_idr >= 0),
      discount_idr INTEGER NOT NULL DEFAULT 0 CHECK (discount_idr >= 0),
      extra_cost_idr INTEGER NOT NULL DEFAULT 0 CHECK (extra_cost_idr >= 0),
      total_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_idr >= 0),
      paid_amount_idr INTEGER NOT NULL DEFAULT 0 CHECK (paid_amount_idr >= 0),
      payment_status TEXT NOT NULL CHECK (payment_status IN ('unpaid', 'partial', 'paid')),
      expected_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL,
      ingredient_id INTEGER NOT NULL,
      ingredient_name TEXT NOT NULL,
      quantity_ordered REAL NOT NULL CHECK (quantity_ordered > 0),
      quantity_received REAL NOT NULL DEFAULT 0 CHECK (quantity_received >= 0),
      unit_id INTEGER NOT NULL,
      unit_code TEXT NOT NULL,
      quantity_in_base_ordered REAL NOT NULL CHECK (quantity_in_base_ordered > 0),
      unit_price_idr INTEGER NOT NULL CHECK (unit_price_idr >= 0),
      line_total_idr INTEGER NOT NULL CHECK (line_total_idr >= 0),
      notes TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (purchase_id) REFERENCES purchases(id),
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    );

    CREATE TABLE IF NOT EXISTS goods_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      purchase_id INTEGER NOT NULL,
      supplier_id INTEGER NOT NULL,
      supplier_name TEXT NOT NULL,
      discount_idr INTEGER NOT NULL DEFAULT 0 CHECK (discount_idr >= 0),
      extra_cost_idr INTEGER NOT NULL DEFAULT 0 CHECK (extra_cost_idr >= 0),
      total_received_idr INTEGER NOT NULL DEFAULT 0 CHECK (total_received_idr >= 0),
      notes TEXT NOT NULL DEFAULT '',
      received_by INTEGER NOT NULL,
      received_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (purchase_id) REFERENCES purchases(id),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id),
      FOREIGN KEY (received_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS goods_receipt_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_id INTEGER NOT NULL,
      purchase_item_id INTEGER NOT NULL,
      ingredient_id INTEGER NOT NULL,
      quantity_received REAL NOT NULL CHECK (quantity_received > 0),
      unit_id INTEGER NOT NULL,
      unit_code TEXT NOT NULL,
      quantity_in_base_unit REAL NOT NULL CHECK (quantity_in_base_unit > 0),
      unit_price_idr INTEGER NOT NULL CHECK (unit_price_idr >= 0),
      effective_cost_per_base_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (effective_cost_per_base_milli_idr >= 0),
      FOREIGN KEY (receipt_id) REFERENCES goods_receipts(id),
      FOREIGN KEY (purchase_item_id) REFERENCES purchase_items(id),
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
      FOREIGN KEY (unit_id) REFERENCES units(id)
    );

    CREATE TABLE IF NOT EXISTS cost_histories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ingredient_id INTEGER NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('purchase_receipt', 'manual_reference')),
      source_id TEXT,
      source_ref TEXT NOT NULL DEFAULT '',
      prev_avg_cost_milli_idr INTEGER NOT NULL CHECK (prev_avg_cost_milli_idr >= 0),
      new_avg_cost_milli_idr INTEGER NOT NULL CHECK (new_avg_cost_milli_idr >= 0),
      purchase_unit_cost_milli_idr INTEGER NOT NULL DEFAULT 0 CHECK (purchase_unit_cost_milli_idr >= 0),
      quantity_base_added REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_cash_sessions_status ON cash_sessions(status, opened_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sales_session ON sales(cash_session_id, status);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS idx_payments_sale ON payments(sale_id);
    CREATE INDEX IF NOT EXISTS idx_refunds_sale ON refunds(sale_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_ing ON stock_movements(ingredient_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_stock_opnames_created ON stock_opnames(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_purchases_status ON purchases(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_purchase_items_po ON purchase_items(purchase_id);
    CREATE INDEX IF NOT EXISTS idx_goods_receipts_po ON goods_receipts(purchase_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cost_histories_ing ON cost_histories(ingredient_id, created_at DESC);

    -- Phase 4: Financial System (HPP Snapshots, CoA, Cash/Bank Accounts, Double-Entry Journals)
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'cogs', 'expense')),
      normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
      parent_id INTEGER,
      is_system INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (parent_id) REFERENCES accounts(id)
    );

    CREATE TABLE IF NOT EXISTS cash_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      account_type TEXT NOT NULL CHECK (account_type IN ('cash', 'bank', 'ewallet')),
      coa_account_id INTEGER NOT NULL,
      account_number TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (coa_account_id) REFERENCES accounts(id)
    );

    CREATE TABLE IF NOT EXISTS journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_number TEXT NOT NULL UNIQUE,
      entry_date TEXT NOT NULL,
      description TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (
        source_type IN (
          'manual',
          'reversal',
          'pos_sale',
          'pos_refund',
          'pos_void',
          'purchase_receipt',
          'purchase_payment',
          'inventory_initial',
          'inventory_adjustment',
          'inventory_opname',
          'cash_transfer',
          'expense',
          'income'
        )
      ),
      source_id TEXT,
      source_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
      reversed_by_journal_id INTEGER,
      reverses_journal_id INTEGER,
      total_debit_idr INTEGER NOT NULL CHECK (total_debit_idr > 0),
      total_credit_idr INTEGER NOT NULL CHECK (total_credit_idr > 0),
      created_by INTEGER,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      CHECK (total_debit_idr = total_credit_idr),
      FOREIGN KEY (reversed_by_journal_id) REFERENCES journal_entries(id),
      FOREIGN KEY (reverses_journal_id) REFERENCES journal_entries(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      debit_idr INTEGER NOT NULL DEFAULT 0 CHECK (debit_idr >= 0),
      credit_idr INTEGER NOT NULL DEFAULT 0 CHECK (credit_idr >= 0),
      description TEXT NOT NULL DEFAULT '',
      CHECK ((debit_idr > 0 AND credit_idr = 0) OR (credit_idr > 0 AND debit_idr = 0)),
      FOREIGN KEY (journal_id) REFERENCES journal_entries(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );

    CREATE TABLE IF NOT EXISTS hpp_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snapshot_code TEXT NOT NULL UNIQUE,
      product_id INTEGER NOT NULL,
      variant_id INTEGER,
      product_name TEXT NOT NULL,
      variant_name TEXT,
      recipe_version_id INTEGER,
      recipe_version_number INTEGER,
      selling_price_idr INTEGER NOT NULL CHECK (selling_price_idr >= 0),
      hpp_milli_idr INTEGER NOT NULL CHECK (hpp_milli_idr >= 0),
      hpp_idr INTEGER NOT NULL CHECK (hpp_idr >= 0),
      gross_profit_idr INTEGER NOT NULL,
      margin_percent REAL NOT NULL,
      items_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_by_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id),
      FOREIGN KEY (variant_id) REFERENCES product_variants(id),
      FOREIGN KEY (recipe_version_id) REFERENCES recipe_versions(id),
      FOREIGN KEY (created_by) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_accounts_type ON accounts(account_type, code);
    CREATE INDEX IF NOT EXISTS idx_cash_accounts_coa ON cash_accounts(coa_account_id);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(entry_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_journal_entries_source ON journal_entries(source_type, source_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_journal ON journal_lines(journal_id);
    CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
    CREATE INDEX IF NOT EXISTS idx_hpp_snapshots_product ON hpp_snapshots(product_id, created_at DESC);
  `);

  migratePhase2CascadeConstraintsIfNeeded(db);
  migratePhase3RefundSessionIfNeeded(db);
  migratePhase4PosCashAccountIfNeeded(db);
  migrateSalesCustomerNameIfNeeded(db);
}

function migratePhase3RefundSessionIfNeeded(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(refunds)`).all() as Array<{ name: string }>;
  const hasCol = cols.some((c) => c.name === 'refund_cash_session_id');
  if (!hasCol) {
    db.exec(`ALTER TABLE refunds ADD COLUMN refund_cash_session_id INTEGER REFERENCES cash_sessions(id);`);
  }
}

function migratePhase4PosCashAccountIfNeeded(db: DatabaseSync): void {
  const payCols = db.prepare(`PRAGMA table_info(payments)`).all() as Array<{ name: string }>;
  if (!payCols.some((c) => c.name === 'cash_account_id')) {
    db.exec(`ALTER TABLE payments ADD COLUMN cash_account_id INTEGER REFERENCES cash_accounts(id);`);
  }
  const refCols = db.prepare(`PRAGMA table_info(refunds)`).all() as Array<{ name: string }>;
  if (!refCols.some((c) => c.name === 'cash_account_id')) {
    db.exec(`ALTER TABLE refunds ADD COLUMN cash_account_id INTEGER REFERENCES cash_accounts(id);`);
  }
}

function migrateSalesCustomerNameIfNeeded(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(sales)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'customer_name')) {
    db.exec(`ALTER TABLE sales ADD COLUMN customer_name TEXT NOT NULL DEFAULT '';`);
  }
}

function migratePhase2CascadeConstraintsIfNeeded(db: DatabaseSync): void {
  const rows = db
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'table'
         AND name IN ('product_variants', 'product_price_histories', 'unit_conversions', 'recipes', 'recipe_versions', 'recipe_items')`,
    )
    .all() as Array<{ name: string; sql: string | null }>;

  const needsMigration = rows.some((r) => typeof r.sql === 'string' && /ON DELETE CASCADE/i.test(r.sql));
  if (!needsMigration) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE recipe_items_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipe_version_id INTEGER NOT NULL,
          ingredient_id INTEGER NOT NULL,
          quantity REAL NOT NULL CHECK (quantity > 0),
          unit_id INTEGER NOT NULL,
          quantity_in_base_unit REAL NOT NULL CHECK (quantity_in_base_unit > 0),
          notes TEXT NOT NULL DEFAULT '',
          FOREIGN KEY (recipe_version_id) REFERENCES recipe_versions(id),
          FOREIGN KEY (ingredient_id) REFERENCES ingredients(id),
          FOREIGN KEY (unit_id) REFERENCES units(id)
        );
        INSERT INTO recipe_items_v2 (id, recipe_version_id, ingredient_id, quantity, unit_id, quantity_in_base_unit, notes)
          SELECT id, recipe_version_id, ingredient_id, quantity, unit_id, quantity_in_base_unit, notes FROM recipe_items;
        DROP TABLE recipe_items;
        ALTER TABLE recipe_items_v2 RENAME TO recipe_items;
        CREATE INDEX IF NOT EXISTS idx_recipe_items_version ON recipe_items(recipe_version_id);

        CREATE TABLE recipe_versions_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipe_id INTEGER NOT NULL,
          version_number INTEGER NOT NULL CHECK (version_number >= 1),
          effective_from TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL CHECK (status IN ('active', 'scheduled', 'superseded')),
          created_by INTEGER,
          created_by_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (recipe_id, version_number),
          FOREIGN KEY (recipe_id) REFERENCES recipes(id)
        );
        INSERT INTO recipe_versions_v2 (id, recipe_id, version_number, effective_from, notes, status, created_by, created_by_name, created_at)
          SELECT id, recipe_id, version_number, effective_from, notes, status, created_by, created_by_name, created_at FROM recipe_versions;
        DROP TABLE recipe_versions;
        ALTER TABLE recipe_versions_v2 RENAME TO recipe_versions;
        CREATE INDEX IF NOT EXISTS idx_recipe_versions_recipe ON recipe_versions(recipe_id, version_number DESC);

        CREATE TABLE recipes_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          variant_id INTEGER,
          name TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          is_active INTEGER NOT NULL DEFAULT 1,
          created_by INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (variant_id) REFERENCES product_variants(id)
        );
        INSERT INTO recipes_v2 (id, product_id, variant_id, name, notes, is_active, created_by, created_at, updated_at)
          SELECT id, product_id, variant_id, name, notes, is_active, created_by, created_at, updated_at FROM recipes;
        DROP TABLE recipes;
        ALTER TABLE recipes_v2 RENAME TO recipes;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_product_variant ON recipes(product_id, COALESCE(variant_id, 0));

        CREATE TABLE product_price_histories_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          variant_id INTEGER,
          old_price_idr INTEGER,
          new_price_idr INTEGER NOT NULL,
          old_available INTEGER,
          new_available INTEGER NOT NULL,
          old_archived INTEGER,
          new_archived INTEGER NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          changed_by INTEGER,
          changed_by_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id),
          FOREIGN KEY (variant_id) REFERENCES product_variants(id)
        );
        INSERT INTO product_price_histories_v2 (id, product_id, variant_id, old_price_idr, new_price_idr, old_available, new_available, old_archived, new_archived, reason, changed_by, changed_by_name, created_at)
          SELECT id, product_id, variant_id, old_price_idr, new_price_idr, old_available, new_available, old_archived, new_archived, reason, changed_by, changed_by_name, created_at FROM product_price_histories;
        DROP TABLE product_price_histories;
        ALTER TABLE product_price_histories_v2 RENAME TO product_price_histories;
        CREATE INDEX IF NOT EXISTS idx_price_hist_product ON product_price_histories(product_id, created_at DESC);

        CREATE TABLE product_variants_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          product_id INTEGER NOT NULL,
          sku TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          price_idr INTEGER NOT NULL CHECK (price_idr >= 0),
          is_available INTEGER NOT NULL DEFAULT 1,
          is_archived INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (product_id) REFERENCES products(id)
        );
        INSERT INTO product_variants_v2 (id, product_id, sku, name, price_idr, is_available, is_archived, created_at, updated_at)
          SELECT id, product_id, sku, name, price_idr, is_available, is_archived, created_at, updated_at FROM product_variants;
        DROP TABLE product_variants;
        ALTER TABLE product_variants_v2 RENAME TO product_variants;
        CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);

        CREATE TABLE unit_conversions_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          from_unit_id INTEGER NOT NULL,
          to_unit_id INTEGER NOT NULL,
          multiplier REAL NOT NULL CHECK (multiplier > 0),
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (from_unit_id, to_unit_id),
          CHECK (from_unit_id != to_unit_id),
          FOREIGN KEY (from_unit_id) REFERENCES units(id),
          FOREIGN KEY (to_unit_id) REFERENCES units(id)
        );
        INSERT INTO unit_conversions_v2 (id, from_unit_id, to_unit_id, multiplier, is_active, created_at, updated_at)
          SELECT id, from_unit_id, to_unit_id, multiplier, is_active, created_at, updated_at FROM unit_conversions;
        DROP TABLE unit_conversions;
        ALTER TABLE unit_conversions_v2 RENAME TO unit_conversions;
      `);
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

function seedFoundationData(db: DatabaseSync): void {
  const now = new Date().toISOString();

  withTransaction(db, () => {
    const upsertRole = db.prepare(`
      INSERT INTO roles (code, name, description, is_system)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(code) DO UPDATE SET
        name = excluded.name,
        description = excluded.description
    `);
    for (const role of ROLES_CATALOG) {
      upsertRole.run(role.code, role.name, role.description);
    }

    const upsertPerm = db.prepare(`
      INSERT INTO permissions (code, module, label, description, sensitive)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET
        module = excluded.module,
        label = excluded.label,
        description = excluded.description,
        sensitive = excluded.sensitive
    `);
    for (const perm of PERMISSIONS_CATALOG) {
      upsertPerm.run(perm.code, perm.module, perm.label, perm.description, perm.sensitive ? 1 : 0);
    }

    const roleRows = db.prepare('SELECT id, code FROM roles').all() as Array<{ id: number; code: RoleCode }>;
    const permRows = db.prepare('SELECT id, code FROM permissions').all() as Array<{ id: number; code: PermissionCode }>;

    const roleIdByCode = new Map(roleRows.map((r) => [r.code, r.id]));
    const permIdByCode = new Map(permRows.map((p) => [p.code, p.id]));

    const insertRolePerm = db.prepare(`
      INSERT OR IGNORE INTO role_permissions (role_id, permission_id)
      VALUES (?, ?)
    `);

    for (const [roleCode, permCodes] of Object.entries(DEFAULT_ROLE_PERMISSIONS) as Array<
      [RoleCode, PermissionCode[]]
    >) {
      const roleId = roleIdByCode.get(roleCode);
      if (!roleId) continue;
      for (const permCode of permCodes) {
        const permId = permIdByCode.get(permCode);
        if (!permId) continue;
        insertRolePerm.run(roleId, permId);
      }
    }

    const defaultSettings: Array<{ key: string; value: string; description: string }> = [
      { key: 'outlet_name', value: 'Gavii', description: 'Nama outlet utama UMKM F&B' },
      {
        key: 'inventory_valuation_method',
        value: 'weighted_average',
        description: 'Metode penilaian persediaan & HPP (disepakati: Weighted Average)',
      },
      {
        key: 'allow_negative_stock',
        value: 'false',
        description: 'Kebijakan stok negatif POS (disepakati: tolak transaksi jika stok kurang)',
      },
      { key: 'tax_enabled', value: 'false', description: 'Status aktivasi pajak transaksi POS' },
      { key: 'tax_rate_percent', value: '0', description: 'Persentase pajak restoran / PB1 (%)' },
      { key: 'service_charge_enabled', value: 'false', description: 'Status aktivasi service charge POS' },
      { key: 'service_charge_percent', value: '0', description: 'Persentase service charge (%)' },
      { key: 'currency', value: 'IDR', description: 'Mata uang operasional sistem' },
      { key: 'receipt_paper_width', value: '58', description: 'Lebar kertas printer thermal struk (58 atau 80 mm)' },
      { key: 'receipt_logo_data_url', value: '', description: 'Logo outlet pada bagian atas struk (data URL PNG/JPEG/WebP)' },
      { key: 'receipt_show_logo', value: 'true', description: 'Tampilkan logo outlet pada bagian atas struk' },
      { key: 'receipt_title_text', value: '', description: 'Judul utama di header struk (kosongkan untuk nama outlet)' },
      { key: 'receipt_tagline', value: 'Coffee & Eatery', description: 'Subjudul / slogan di bawah nama toko pada struk' },
      { key: 'receipt_address', value: '', description: 'Alamat outlet yang dicetak di struk' },
      { key: 'receipt_phone', value: '', description: 'Nomor telepon / WhatsApp outlet di struk' },
      { key: 'receipt_header_note', value: '', description: 'Catatan tambahan di bagian atas struk' },
      { key: 'receipt_footer_title', value: 'Terima kasih atas kunjungan Anda!', description: 'Judul pesan penutup struk' },
      { key: 'receipt_footer_note', value: 'Barang yang sudah dibeli tidak dapat ditukar kecuali kesalahan pesanan.', description: 'Catatan kebijakan di bawah struk' },
      { key: 'receipt_social_text', value: '', description: 'Info media sosial / website pada struk' },
      { key: 'receipt_wifi_name', value: '', description: 'Nama jaringan WiFi pelanggan pada footer struk' },
      { key: 'receipt_wifi_password', value: '', description: 'Password WiFi pelanggan pada footer struk' },
      { key: 'receipt_wifi_info', value: '', description: 'Info WiFi pelanggan (format gabungan lama)' },
      { key: 'receipt_show_address', value: 'true', description: 'Tampilkan alamat outlet pada struk' },
      { key: 'receipt_show_phone', value: 'true', description: 'Tampilkan nomor telepon pada struk' },
      { key: 'receipt_show_cashier', value: 'true', description: 'Tampilkan nama kasir pada struk' },
      { key: 'receipt_show_customer', value: 'true', description: 'Tampilkan nama customer pada struk' },
      { key: 'receipt_show_shift_code', value: 'false', description: 'Tampilkan kode shift kasir pada struk' },
      { key: 'receipt_show_sku', value: 'false', description: 'Tampilkan kode SKU produk pada struk' },
      { key: 'receipt_show_item_notes', value: 'true', description: 'Tampilkan catatan per item pada struk' },
      { key: 'receipt_show_order_notes', value: 'true', description: 'Tampilkan catatan pesanan pada struk' },
      { key: 'receipt_show_payment_ref', value: 'true', description: 'Tampilkan kode referensi pembayaran non-tunai' },
      { key: 'receipt_show_thank_you', value: 'true', description: 'Tampilkan pesan terima kasih di footer struk' },
      { key: 'receipt_show_wifi', value: 'true', description: 'Tampilkan info & password WiFi di footer struk' },
      { key: 'receipt_show_social', value: 'false', description: 'Tampilkan akun media sosial di footer struk' },
      { key: 'receipt_auto_cut', value: 'true', description: 'Kirim perintah potong kertas otomatis (ESC/POS auto-cut)' },
      { key: 'receipt_feed_lines', value: '3', description: 'Jumlah baris kosong setelah struk (0-8)' },
      { key: 'receipt_copies', value: '1', description: 'Jumlah salinan cetak default per klik (1-3)' },
    ];

    const insertSetting = db.prepare(`
      INSERT OR IGNORE INTO settings (key, value, description, updated_by, updated_at)
      VALUES (?, ?, ?, NULL, ?)
    `);
    for (const setting of defaultSettings) {
      insertSetting.run(setting.key, setting.value, setting.description, now);
    }

    // Backfill primary roles into user_roles pivot table for PRD 8.1 alignment
    db.exec(`
      INSERT OR IGNORE INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at)
      SELECT id, role_id, 1, created_by, created_at FROM users;
    `);

    // Seed standard F&B units and default unit conversions for Master Data (idempotent)
    const defaultUnits: Array<{ code: string; name: string; category: 'weight' | 'volume' | 'count'; isBase: number }> = [
      { code: 'g', name: 'Gram', category: 'weight', isBase: 1 },
      { code: 'kg', name: 'Kilogram', category: 'weight', isBase: 0 },
      { code: 'mg', name: 'Miligram', category: 'weight', isBase: 0 },
      { code: 'ml', name: 'Mililiter', category: 'volume', isBase: 1 },
      { code: 'L', name: 'Liter', category: 'volume', isBase: 0 },
      { code: 'pcs', name: 'Pcs / Buah', category: 'count', isBase: 1 },
      { code: 'pack', name: 'Pack', category: 'count', isBase: 0 },
      { code: 'box', name: 'Box / Dus', category: 'count', isBase: 0 },
    ];

    const insertUnit = db.prepare(`
      INSERT OR IGNORE INTO units (code, name, category, is_base, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `);
    for (const u of defaultUnits) {
      insertUnit.run(u.code, u.name, u.category, u.isBase, now, now);
    }

    const unitRows = db.prepare('SELECT id, code FROM units').all() as Array<{ id: number; code: string }>;
    const unitIdByCode = new Map(unitRows.map((u) => [u.code, u.id]));
    const defaultConversions: Array<{ from: string; to: string; multiplier: number }> = [
      { from: 'kg', to: 'g', multiplier: 1000 },
      { from: 'g', to: 'mg', multiplier: 1000 },
      { from: 'L', to: 'ml', multiplier: 1000 },
      { from: 'pack', to: 'pcs', multiplier: 10 },
      { from: 'box', to: 'pcs', multiplier: 12 },
    ];
    const insertConv = db.prepare(`
      INSERT OR IGNORE INTO unit_conversions (from_unit_id, to_unit_id, multiplier, is_active, created_at, updated_at)
      VALUES (?, ?, ?, 1, ?, ?)
    `);
    for (const c of defaultConversions) {
      const fromId = unitIdByCode.get(c.from);
      const toId = unitIdByCode.get(c.to);
      if (fromId && toId) {
        insertConv.run(fromId, toId, c.multiplier, now, now);
      }
    }

    // Seed standard Indonesian F&B Chart of Accounts (Phase 4, idempotent)
    const defaultAccounts: Array<{
      code: string;
      name: string;
      accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'cogs' | 'expense';
      normalBalance: 'debit' | 'credit';
      isSystem: number;
      description: string;
    }> = [
      { code: '1101', name: 'Kas Tunai Laci/Outlet', accountType: 'asset', normalBalance: 'debit', isSystem: 1, description: 'Kas fisik outlet dan penerimaan tunai POS.' },
      { code: '1102', name: 'Bank / Transfer & Kartu', accountType: 'asset', normalBalance: 'debit', isSystem: 1, description: 'Rekening bank operasional untuk transfer, debit/kredit, dan pembayaran PO.' },
      { code: '1103', name: 'Saldo QRIS / E-Wallet', accountType: 'asset', normalBalance: 'debit', isSystem: 1, description: 'Settlement pembayaran digital QRIS dan e-wallet.' },
      { code: '1201', name: 'Persediaan Bahan Baku', accountType: 'asset', normalBalance: 'debit', isSystem: 1, description: 'Nilai persediaan bahan baku metode Weighted Average.' },
      { code: '1202', name: 'Uang Muka Pembelian', accountType: 'asset', normalBalance: 'debit', isSystem: 1, description: 'Uang muka / DP pembelian bahan baku ke supplier sebelum barang diterima.' },
      { code: '2101', name: 'Hutang Usaha Supplier', accountType: 'liability', normalBalance: 'credit', isSystem: 1, description: 'Kewajiban pembelian bahan baku dari supplier (PO) atas barang yang telah diterima.' },
      { code: '2102', name: 'Hutang Pajak Restoran (PB1)', accountType: 'liability', normalBalance: 'credit', isSystem: 1, description: 'Titipan pajak restoran / PB1 yang dipungut dari penjualan POS.' },
      { code: '2103', name: 'Hutang Service Charge', accountType: 'liability', normalBalance: 'credit', isSystem: 1, description: 'Titipan service charge transaksi POS.' },
      { code: '3101', name: 'Modal Pemilik', accountType: 'equity', normalBalance: 'credit', isSystem: 1, description: 'Modal awal usaha dan setoran pemilik.' },
      { code: '3201', name: 'Laba Ditahan', accountType: 'equity', normalBalance: 'credit', isSystem: 1, description: 'Akumulasi laba bersih periode sebelumnya.' },
      { code: '4101', name: 'Penjualan F&B', accountType: 'revenue', normalBalance: 'credit', isSystem: 1, description: 'Pendapatan kotor penjualan produk dari POS.' },
      { code: '4102', name: 'Diskon Penjualan', accountType: 'revenue', normalBalance: 'debit', isSystem: 1, description: 'Akun kontra-pendapatan untuk diskon transaksi POS.' },
      { code: '4103', name: 'Retur & Void Penjualan', accountType: 'revenue', normalBalance: 'debit', isSystem: 1, description: 'Akun kontra-pendapatan untuk pembatalan atau refund transaksi POS.' },
      { code: '4201', name: 'Pendapatan Lain-lain', accountType: 'revenue', normalBalance: 'credit', isSystem: 1, description: 'Pendapatan di luar penjualan menu utama.' },
      { code: '5101', name: 'HPP Bahan Baku', accountType: 'cogs', normalBalance: 'debit', isSystem: 1, description: 'Harga Pokok Penjualan otomatis dari pemakaian resep.' },
      { code: '5201', name: 'Beban Selisih / Kerusakan Persediaan', accountType: 'cogs', normalBalance: 'debit', isSystem: 1, description: 'Selisih stok opname, waste, atau penyesuaian manual persediaan.' },
      { code: '6101', name: 'Beban Operasional Umum', accountType: 'expense', normalBalance: 'debit', isSystem: 1, description: 'Biaya operasional harian outlet (listrik, gas, kemasan non-resep, dll.).' },
      { code: '6102', name: 'Beban Gaji & Upah', accountType: 'expense', normalBalance: 'debit', isSystem: 0, description: 'Gaji, uang makan, dan tunjangan karyawan.' },
      { code: '6103', name: 'Beban Sewa & Utilitas', accountType: 'expense', normalBalance: 'debit', isSystem: 0, description: 'Sewa tempat, listrik, air, dan internet.' },
      { code: '6104', name: 'Beban Pemasaran', accountType: 'expense', normalBalance: 'debit', isSystem: 0, description: 'Promosi, iklan, dan materi pemasaran.' },
      { code: '6105', name: 'Beban Lain-lain', accountType: 'expense', normalBalance: 'debit', isSystem: 0, description: 'Pengeluaran operasional lain yang tidak masuk kategori utama.' },
    ];

    const insertAccount = db.prepare(`
      INSERT OR IGNORE INTO accounts (
        code, name, account_type, normal_balance, parent_id, is_system, is_active, description, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, ?, 1, ?, ?, ?)
    `);
    for (const acc of defaultAccounts) {
      insertAccount.run(
        acc.code,
        acc.name,
        acc.accountType,
        acc.normalBalance,
        acc.isSystem,
        acc.description,
        now,
        now,
      );
    }

    const accountRows = db.prepare('SELECT id, code FROM accounts').all() as Array<{ id: number; code: string }>;
    const accountIdByCode = new Map(accountRows.map((a) => [a.code, a.id]));

    const defaultCashAccounts: Array<{
      code: string;
      name: string;
      accountType: 'cash' | 'bank' | 'ewallet';
      coaCode: string;
      bankName: string;
      isDefault: number;
    }> = [
      { code: 'KAS-OUTLET', name: 'Kas Tunai Outlet', accountType: 'cash', coaCode: '1101', bankName: 'Laci Kasir', isDefault: 1 },
      { code: 'BANK-UTAMA', name: 'Rekening Bank Utama', accountType: 'bank', coaCode: '1102', bankName: 'Bank Operasional', isDefault: 0 },
      { code: 'QRIS-SETTLE', name: 'Settlement QRIS & E-Wallet', accountType: 'ewallet', coaCode: '1103', bankName: 'QRIS / E-Wallet', isDefault: 0 },
    ];

    const insertCashAcc = db.prepare(`
      INSERT OR IGNORE INTO cash_accounts (
        code, name, account_type, coa_account_id, account_number, bank_name, is_default, is_active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, '', ?, ?, 1, ?, ?)
    `);
    for (const ca of defaultCashAccounts) {
      const coaId = accountIdByCode.get(ca.coaCode);
      if (coaId) {
        insertCashAcc.run(ca.code, ca.name, ca.accountType, coaId, ca.bankName, ca.isDefault, now, now);
      }
    }
    // Ensure 1:1 CoA uniqueness on cash_accounts when legacy DB has no duplicate mappings
    const dupCashCoa = db
      .prepare(
        `SELECT coa_account_id, COUNT(*) AS cnt FROM cash_accounts GROUP BY coa_account_id HAVING cnt > 1 LIMIT 1`,
      )
      .get() as { coa_account_id: number; cnt: number } | undefined;
    if (!dupCashCoa) {
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_sessions_user_open ON cash_sessions(user_id) WHERE status = 'open';`);
      db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_accounts_coa_unique ON cash_accounts(coa_account_id);`);
    } else {
      const dupOpenShift = db
        .prepare(
          `SELECT user_id, COUNT(*) AS cnt FROM cash_sessions WHERE status = 'open' GROUP BY user_id HAVING cnt > 1 LIMIT 1`,
        )
        .get() as { user_id: number; cnt: number } | undefined;
      if (!dupOpenShift) {
        db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_sessions_user_open ON cash_sessions(user_id) WHERE status = 'open';`);
      }
    }
  });
}

export function verifyDatabaseIntegrity(db: DatabaseSync): { ok: boolean; details: string } {
  const row = db.prepare('PRAGMA integrity_check;').get() as { integrity_check: string } | undefined;
  const result = row?.integrity_check ?? 'unknown';
  return {
    ok: result === 'ok',
    details: result,
  };
}

export function verifyDoubleEntryIntegrity(db: DatabaseSync): {
  ok: boolean;
  journalCount: number;
  unbalancedCount: number;
  lineMismatchCount: number;
  details: string;
} {
  const journalCount = (db.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt;
  const unbalancedCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM journal_entries je
         LEFT JOIN (
           SELECT journal_id, COALESCE(SUM(debit_idr), 0) AS sum_d, COALESCE(SUM(credit_idr), 0) AS sum_c
           FROM journal_lines
           GROUP BY journal_id
         ) jl ON jl.journal_id = je.id
         WHERE COALESCE(jl.sum_d, 0) != COALESCE(jl.sum_c, 0) OR je.total_debit_idr != je.total_credit_idr`,
      )
      .get() as { cnt: number }
  ).cnt;
  const lineMismatchCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM journal_entries je
         LEFT JOIN (
           SELECT journal_id, COALESCE(SUM(debit_idr), 0) AS sum_d, COALESCE(SUM(credit_idr), 0) AS sum_c
           FROM journal_lines
           GROUP BY journal_id
         ) jl ON jl.journal_id = je.id
         WHERE COALESCE(jl.sum_d, 0) != je.total_debit_idr OR COALESCE(jl.sum_c, 0) != je.total_credit_idr`,
      )
      .get() as { cnt: number }
  ).cnt;

  const ok = unbalancedCount === 0 && lineMismatchCount === 0;
  const details = ok
    ? `Seluruh ${journalCount} jurnal seimbang (double-entry OK).`
    : `Ditemukan ${unbalancedCount} jurnal tidak seimbang dan ${lineMismatchCount} ketidaksesuaian total baris.`;

  return { ok, journalCount, unbalancedCount, lineMismatchCount, details };
}

const SQLITE_MAGIC_HEADER = 'SQLite format 3\0';
const REQUIRED_RESTORE_TABLES = [
  // Phase 1
  'roles',
  'permissions',
  'role_permissions',
  'users',
  'user_roles',
  'user_permissions',
  'sessions',
  'settings',
  'audit_logs',
  // Phase 2
  'categories',
  'products',
  'product_variants',
  'modifiers',
  'product_modifiers',
  'product_price_histories',
  'units',
  'unit_conversions',
  'ingredients',
  'suppliers',
  'recipes',
  'recipe_versions',
  'recipe_items',
  // Phase 3
  'cash_sessions',
  'sales',
  'sale_items',
  'payments',
  'refunds',
  'stock_movements',
  'stock_opnames',
  'stock_opname_items',
  'purchases',
  'purchase_items',
  'goods_receipts',
  'goods_receipt_items',
  'cost_histories',
  // Phase 4
  'accounts',
  'cash_accounts',
  'journal_entries',
  'journal_lines',
  'hpp_snapshots',
];

export function restoreDatabaseFromBuffer(
  buffer: Buffer,
  targetDbPath: string = process.env['GAVII_DB_PATH'] || getDefaultDbPath(),
): {
  preRestoreSnapshot: string | null;
  restoredUsers: number;
  restoredAuditLogs: number;
  restoredProducts: number;
  restoredIngredients: number;
  restoredSales: number;
  restoredPurchases: number;
  restoredAccounts: number;
  restoredCashAccounts: number;
  restoredJournalEntries: number;
  restoredHppSnapshots: number;
  doubleEntryOk: boolean;
} {
  if (targetDbPath === ':memory:') {
    throw new Error('Restore tidak didukung untuk database in-memory.');
  }
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 4096) {
    throw new Error('File backup tidak valid atau ukurannya terlalu kecil.');
  }
  if (buffer.subarray(0, SQLITE_MAGIC_HEADER.length).toString('utf8') !== SQLITE_MAGIC_HEADER) {
    throw new Error('File yang diunggah bukan file database SQLite (.db) yang valid.');
  }

  const tmpFile = path.join(os.tmpdir(), `gavii-restore-check-${crypto.randomUUID()}.db`);
  let checkDb: DatabaseSync | null = null;
  let restoredUsers = 0;
  let restoredAuditLogs = 0;
  let restoredProducts = 0;
  let restoredIngredients = 0;
  let restoredSales = 0;
  let restoredPurchases = 0;
  let restoredAccounts = 0;
  let restoredCashAccounts = 0;
  let restoredJournalEntries = 0;
  let restoredHppSnapshots = 0;
  let doubleEntryOk = true;

  try {
    fs.writeFileSync(tmpFile, buffer);
    checkDb = new DatabaseSync(tmpFile, { readOnly: true });

    const integrity = verifyDatabaseIntegrity(checkDb);
    if (!integrity.ok) {
      throw new Error(`File backup gagal verifikasi integritas: ${integrity.details}`);
    }

    const existingTables = new Set(
      (
        checkDb
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((t) => t.name),
    );

    for (const table of REQUIRED_RESTORE_TABLES) {
      if (!existingTables.has(table)) {
        throw new Error(`Struktur file backup tidak lengkap (tabel "${table}" tidak ditemukan).`);
      }
    }

    const activeOwners = (
      checkDb
        .prepare(
          `SELECT COUNT(DISTINCT u.id) AS cnt FROM users u
           INNER JOIN roles r ON r.id = u.role_id
           WHERE u.is_active = 1
             AND (
               r.code = 'owner'
               OR EXISTS (
                 SELECT 1 FROM user_roles ur
                 INNER JOIN roles r2 ON r2.id = ur.role_id
                 WHERE ur.user_id = u.id AND r2.code = 'owner'
               )
             )`,
        )
        .get() as { cnt: number }
    ).cnt;

    if (activeOwners < 1) {
      throw new Error('File backup harus memiliki minimal satu akun Owner aktif.');
    }

    restoredUsers = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
    restoredAuditLogs = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number }).cnt;
    restoredProducts = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM products').get() as { cnt: number }).cnt;
    restoredIngredients = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM ingredients').get() as { cnt: number }).cnt;
    restoredSales = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM sales').get() as { cnt: number }).cnt;
    restoredPurchases = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM purchases').get() as { cnt: number }).cnt;
    restoredAccounts = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number }).cnt;
    restoredCashAccounts = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts').get() as { cnt: number }).cnt;
    restoredJournalEntries = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM journal_entries').get() as { cnt: number }).cnt;
    restoredHppSnapshots = (checkDb.prepare('SELECT COUNT(*) AS cnt FROM hpp_snapshots').get() as { cnt: number }).cnt;
    doubleEntryOk = verifyDoubleEntryIntegrity(checkDb).ok;
  } finally {
    if (checkDb) {
      checkDb.close();
    }
  }

  let preRestoreSnapshot: string | null = null;
  const resolvedTarget = path.resolve(targetDbPath);
  const backupsDir = path.join(path.dirname(resolvedTarget), 'backups');

  try {
    if (fs.existsSync(resolvedTarget)) {
      fs.mkdirSync(backupsDir, { recursive: true });
      const snapName = `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
      preRestoreSnapshot = path.join(backupsDir, snapName);
      const currentDb = getDb();
      currentDb.prepare('VACUUM INTO ?').run(preRestoreSnapshot);
    }

    closeDb();

    for (const suffix of ['', '-wal', '-shm']) {
      const candidate = `${resolvedTarget}${suffix}`;
      if (fs.existsSync(candidate)) {
        fs.unlinkSync(candidate);
      }
    }

    fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
    fs.copyFileSync(tmpFile, resolvedTarget);

    // Reopen and ensure schema upgrades (e.g., user_roles, refund_cash_session_id) and integrity pass
    const reopened = getDb();
    const postCheck = verifyDatabaseIntegrity(reopened);
    if (!postCheck.ok) {
      throw new Error('Integritas database setelah restore gagal diverifikasi.');
    }

    return {
      preRestoreSnapshot,
      restoredUsers,
      restoredAuditLogs,
      restoredProducts,
      restoredIngredients,
      restoredSales,
      restoredPurchases,
      restoredAccounts,
      restoredCashAccounts,
      restoredJournalEntries,
      restoredHppSnapshots,
      doubleEntryOk,
    };
  } catch (error) {
    // Best-effort rollback if the restore failed after closing/removing the original file
    if (preRestoreSnapshot && fs.existsSync(preRestoreSnapshot)) {
      try {
        closeDb();
        for (const suffix of ['', '-wal', '-shm']) {
          const candidate = `${resolvedTarget}${suffix}`;
          if (fs.existsSync(candidate)) {
            fs.unlinkSync(candidate);
          }
        }
        fs.copyFileSync(preRestoreSnapshot, resolvedTarget);
        getDb();
      } catch (rollbackErr) {
        console.error('Failed to rollback pre-restore snapshot:', rollbackErr);
      }
    }
    throw error;
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
}
