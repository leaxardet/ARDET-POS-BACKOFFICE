import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  closeDb,
  createDatabaseConnection,
  restoreDatabaseFromBuffer,
  verifyDatabaseIntegrity,
  verifyDoubleEntryIntegrity,
  withTransaction,
} from './database';
import { hashPassword, verifyPassword } from '../lib/security';
import { loadUserWithEffectivePermissions } from '../server/authMiddleware';
import { recordAuditLog } from '../server/audit';

test('Database seeds 5 PRD roles, 25 granular permissions, and Gavii baseline settings', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    const rolesCount = db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number };
    const permsCount = db.prepare('SELECT COUNT(*) AS cnt FROM permissions').get() as { cnt: number };
    const settingsRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
      key: string;
      value: string;
    }>;

    assert.equal(rolesCount.cnt, 5);
    assert.equal(permsCount.cnt, 25);

    const settingsMap = new Map(settingsRows.map((s) => [s.key, s.value]));
    assert.equal(settingsMap.get('outlet_name'), 'Gavii');
    assert.equal(settingsMap.get('inventory_valuation_method'), 'weighted_average');
    assert.equal(settingsMap.get('allow_negative_stock'), 'false');
    assert.equal(settingsMap.get('tax_enabled'), 'false');

    const integrity = verifyDatabaseIntegrity(db);
    assert.equal(integrity.ok, true);
  } finally {
    db.close();
  }
});

test('User permissions respect role defaults and granular per-user overrides in DB', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    const now = new Date().toISOString();
    const adminRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('admin') as { id: number };
    const financeManagePerm = db
      .prepare('SELECT id FROM permissions WHERE code = ?')
      .get('finance.manage') as { id: number };
    const usersManagePerm = db
      .prepare('SELECT id FROM permissions WHERE code = ?')
      .get('users.manage') as { id: number };

    const passwordHash = hashPassword('AdminGavii2026');

    const userId = withTransaction(db, () => {
      const res = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run('admin.gavii', 'admin@gavii.id', 'Admin Gavii', passwordHash, adminRole.id, now, now);

      const id = Number(res.lastInsertRowid);

      // Owner restricts finance.manage from this Admin, and grants users.manage
      db.prepare(
        `INSERT INTO user_permissions (user_id, permission_id, granted, updated_by, updated_at)
         VALUES (?, ?, 0, NULL, ?)`,
      ).run(id, financeManagePerm.id, now);
      db.prepare(
        `INSERT INTO user_permissions (user_id, permission_id, granted, updated_by, updated_at)
         VALUES (?, ?, 1, NULL, ?)`,
      ).run(id, usersManagePerm.id, now);

      recordAuditLog(db, {
        actorId: null,
        actorName: 'System',
        actorRole: 'owner',
        action: 'USER_CREATED',
        entityType: 'user',
        entityId: id,
        summary: 'Membuat akun Admin dengan batasan akses keuangan',
      });

      return id;
    });

    const loaded = loadUserWithEffectivePermissions(db, userId);
    assert.ok(loaded);
    assert.equal(loaded.roleCode, 'admin');
    assert.equal(loaded.permissions.includes('finance.manage'), false);
    assert.equal(loaded.permissions.includes('users.manage'), true);
    assert.equal(verifyPassword('AdminGavii2026', passwordHash), true);

    const auditCount = db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number };
    assert.equal(auditCount.cnt, 1);
  } finally {
    db.close();
  }
});

test('Multi-role assignment via user_roles unions permissions and honors explicit overrides', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    const now = new Date().toISOString();
    const kasirRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('kasir') as { id: number };
    const invRole = db.prepare('SELECT id FROM roles WHERE code = ?').get('inventory_staff') as { id: number };
    const opnamePerm = db.prepare('SELECT id FROM permissions WHERE code = ?').get('inventory.opname') as {
      id: number;
    };

    const passwordHash = hashPassword('MultiRole2026');
    const userId = withTransaction(db, () => {
      const res = db
        .prepare(
          `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run('staff.combo', 'combo@gavii.id', 'Staff Combo', passwordHash, kasirRole.id, now, now);
      const id = Number(res.lastInsertRowid);

      db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 1, NULL, ?)`,
      ).run(id, kasirRole.id, now);
      db.prepare(
        `INSERT INTO user_roles (user_id, role_id, is_primary, assigned_by, assigned_at) VALUES (?, ?, 0, NULL, ?)`,
      ).run(id, invRole.id, now);
      db.prepare(
        `INSERT INTO user_permissions (user_id, permission_id, granted, updated_by, updated_at) VALUES (?, ?, 0, NULL, ?)`,
      ).run(id, opnamePerm.id, now);

      return id;
    });

    const loaded = loadUserWithEffectivePermissions(db, userId);
    assert.ok(loaded);
    assert.equal(loaded.roleCode, 'kasir');
    assert.equal(loaded.roles.length, 2);
    assert.equal(loaded.permissions.includes('pos.access'), true);
    assert.equal(loaded.permissions.includes('inventory.manage'), true);
    assert.equal(loaded.permissions.includes('inventory.opname'), false);
  } finally {
    db.close();
  }
});

test('withTransaction rolls back partial changes on error', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    assert.throws(() => {
      withTransaction(db, () => {
        recordAuditLog(db, {
          actorId: null,
          actorName: 'Tester',
          actorRole: 'owner',
          action: 'TEST_ROLLBACK',
          entityType: 'system',
          summary: 'Should roll back',
        });
        throw new Error('Simulated failure');
      });
    });

    const count = db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number };
    assert.equal(count.cnt, 0);
  } finally {
    db.close();
  }
});

test('restoreDatabaseFromBuffer rejects invalid payloads and restores valid backup with pre-restore snapshot', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-restore-test-'));
  const liveDbPath = path.join(tmpDir, 'live.db');
  const backupSrcPath = path.join(tmpDir, 'source.db');
  const backupDumpPath = path.join(tmpDir, 'valid-backup.db');
  const fakeDbPath = path.join(tmpDir, 'incomplete.db');
  const previousEnv = process.env['GAVII_DB_PATH'];

  try {
    // Reject non-SQLite buffer
    assert.throws(
      () => restoreDatabaseFromBuffer(Buffer.from('not a sqlite file at all'.repeat(300)), liveDbPath),
      /bukan file database SQLite/i,
    );

    // Reject SQLite DB missing Gavii schema
    const fakeDb = new DatabaseSync(fakeDbPath);
    fakeDb.exec('CREATE TABLE random_table (id INTEGER PRIMARY KEY);');
    fakeDb.close();
    assert.throws(
      () => restoreDatabaseFromBuffer(fs.readFileSync(fakeDbPath), liveDbPath),
      /Struktur file backup tidak lengkap/i,
    );

    // Build valid live DB & backup DB
    process.env['GAVII_DB_PATH'] = liveDbPath;
    const liveDb = createDatabaseConnection(liveDbPath);
    const now = new Date().toISOString();
    const ownerRole = liveDb.prepare('SELECT id FROM roles WHERE code = ?').get('owner') as { id: number };
    liveDb
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('owner.live', 'live@gavii.id', 'Owner Live', hashPassword('OwnerLive2026'), ownerRole.id, now, now);
    liveDb.close();

    const backupDb = createDatabaseConnection(backupSrcPath);
    const bOwnerRole = backupDb.prepare('SELECT id FROM roles WHERE code = ?').get('owner') as { id: number };
    backupDb
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, role_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run('owner.restored', 'restored@gavii.id', 'Owner Restored', hashPassword('OwnerRest2026'), bOwnerRole.id, now, now);
    backupDb.prepare('VACUUM INTO ?').run(backupDumpPath);
    backupDb.close();

    const result = restoreDatabaseFromBuffer(fs.readFileSync(backupDumpPath), liveDbPath);
    assert.equal(result.restoredUsers, 1);
    assert.equal(result.restoredProducts, 0);
    assert.equal(result.restoredIngredients, 0);
    assert.equal(result.restoredSales, 0);
    assert.equal(result.restoredPurchases, 0);
    assert.equal(result.restoredAccounts, 21);
    assert.equal(result.restoredCashAccounts, 3);
    assert.equal(result.restoredJournalEntries, 0);
    assert.equal(result.restoredHppSnapshots, 0);
    assert.equal(result.doubleEntryOk, true);
    assert.ok(result.preRestoreSnapshot && fs.existsSync(result.preRestoreSnapshot));

    // Reject SQLite backup missing a Phase 3 table (e.g. cost_histories)
    const partialBackupPath = path.join(tmpDir, 'partial-no-phase3.db');
    const partialSrc = new DatabaseSync(partialBackupPath);
    const liveBytes = fs.readFileSync(backupDumpPath);
    partialSrc.close();
    const partialSeedPath = path.join(tmpDir, 'partial-seed.db');
    fs.writeFileSync(partialSeedPath, liveBytes);
    const partialEdit = new DatabaseSync(partialSeedPath);
    partialEdit.exec('DROP TABLE cost_histories;');
    partialEdit.close();
    assert.throws(
      () => restoreDatabaseFromBuffer(fs.readFileSync(partialSeedPath), liveDbPath),
      /Struktur file backup tidak lengkap/i,
    );

    const reopened = createDatabaseConnection(liveDbPath);
    const restoredUser = reopened.prepare('SELECT username FROM users').get() as { username: string };
    assert.equal(restoredUser.username, 'owner.restored');
    reopened.close();
  } finally {
    closeDb();
    if (previousEnv === undefined) {
      delete process.env['GAVII_DB_PATH'];
    } else {
      process.env['GAVII_DB_PATH'] = previousEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Database seeds 8 standard F&B units, 5 unit conversions, and creates Phase 2 Master Data tables', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    const unitsCount = db.prepare('SELECT COUNT(*) AS cnt FROM units').get() as { cnt: number };
    const convCount = db.prepare('SELECT COUNT(*) AS cnt FROM unit_conversions').get() as { cnt: number };
    assert.equal(unitsCount.cnt, 8);
    assert.equal(convCount.cnt, 5);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((t) => t.name));

    for (const required of [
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
    ]) {
      assert.equal(tableSet.has(required), true, `Missing Phase 2 table: ${required}`);
    }
  } finally {
    db.close();
  }
});

test('Database seeds 21 CoA accounts (incl. 1202), 3 default cash accounts, unique cash CoA index, and double-entry integrity check', () => {
  const db = createDatabaseConnection(':memory:');
  try {
    const accountsCount = db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number };
    const cashAccountsCount = db.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts').get() as { cnt: number };
    const advanceAcc = db
      .prepare('SELECT code, account_type, normal_balance FROM accounts WHERE code = ?')
      .get('1202') as { code: string; account_type: string; normal_balance: string } | undefined;
    const defaultCash = db
      .prepare('SELECT code FROM cash_accounts WHERE is_default = 1')
      .get() as { code: string } | undefined;

    assert.equal(accountsCount.cnt, 21);
    assert.ok(advanceAcc);
    assert.equal(advanceAcc.account_type, 'asset');
    assert.equal(advanceAcc.normal_balance, 'debit');
    assert.equal(cashAccountsCount.cnt, 3);
    assert.ok(defaultCash);
    assert.equal(defaultCash.code, 'KAS-OUTLET');

    // Enforce unique CoA mapping on cash_accounts
    const kasCoa = db.prepare('SELECT id FROM accounts WHERE code = ?').get('1101') as { id: number };
    const now = new Date().toISOString();
    assert.throws(() => {
      db.prepare(
        `INSERT INTO cash_accounts (code, name, account_type, coa_account_id, account_number, bank_name, is_default, is_active, created_at, updated_at)
         VALUES ('KAS-DUP', 'Kas Duplikat', 'cash', ?, '', 'Test', 0, 1, ?, ?)`,
      ).run(kasCoa.id, now, now);
    });

    assert.equal(verifyDoubleEntryIntegrity(db).ok, true);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((t) => t.name));

    for (const required of ['accounts', 'cash_accounts', 'journal_entries', 'journal_lines', 'hpp_snapshots']) {
      assert.equal(tableSet.has(required), true, `Missing Phase 4 table: ${required}`);
    }

    // Verify restore rejects backup missing journal_entries
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-restore-p4-'));
    const srcPath = path.join(tmpDir, 'src.db');
    const livePath = path.join(tmpDir, 'live.db');
    try {
      const srcDb = createDatabaseConnection(srcPath);
      srcDb.exec('PRAGMA foreign_keys = OFF; DROP TABLE journal_lines; DROP TABLE journal_entries;');
      srcDb.close();
      assert.throws(
        () => restoreDatabaseFromBuffer(fs.readFileSync(srcPath), livePath),
        /Struktur file backup tidak lengkap/i,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    db.close();
  }
});


