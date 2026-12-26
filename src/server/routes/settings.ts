import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import {
  getDb,
  restoreDatabaseFromBuffer,
  verifyDatabaseIntegrity,
  verifyDoubleEntryIntegrity,
  withTransaction,
} from '../../db/database.ts';
import { getJakartaDateIso } from '../../lib/masterData.ts';
import {
  RECEIPT_SETTING_DESCRIPTIONS,
  RECEIPT_SETTING_KEYS,
  isValidReceiptLogoDataUrl,
} from '../../lib/receipt.ts';
import { recordAuditLog } from '../audit.ts';
import { requireAuth, requirePermission, type AuthRequest } from '../authMiddleware.ts';

export const settingsRouter = Router();

settingsRouter.use(requireAuth);

const RECEIPT_BOOL_KEYS = new Set<string>([
  RECEIPT_SETTING_KEYS.showLogo,
  RECEIPT_SETTING_KEYS.showAddress,
  RECEIPT_SETTING_KEYS.showPhone,
  RECEIPT_SETTING_KEYS.showCashier,
  RECEIPT_SETTING_KEYS.showCustomer,
  RECEIPT_SETTING_KEYS.showShiftCode,
  RECEIPT_SETTING_KEYS.showSku,
  RECEIPT_SETTING_KEYS.showItemNotes,
  RECEIPT_SETTING_KEYS.showOrderNotes,
  RECEIPT_SETTING_KEYS.showPaymentRef,
  RECEIPT_SETTING_KEYS.showThankYou,
  RECEIPT_SETTING_KEYS.showWifi,
  RECEIPT_SETTING_KEYS.showSocial,
  RECEIPT_SETTING_KEYS.autoCut,
]);

const RECEIPT_TEXT_MAX_LENGTH: Record<string, number> = {
  [RECEIPT_SETTING_KEYS.titleText]: 80,
  [RECEIPT_SETTING_KEYS.tagline]: 120,
  [RECEIPT_SETTING_KEYS.address]: 240,
  [RECEIPT_SETTING_KEYS.phone]: 48,
  [RECEIPT_SETTING_KEYS.headerNote]: 160,
  [RECEIPT_SETTING_KEYS.footerTitle]: 120,
  [RECEIPT_SETTING_KEYS.footerNote]: 240,
  [RECEIPT_SETTING_KEYS.socialText]: 120,
  [RECEIPT_SETTING_KEYS.wifiName]: 64,
  [RECEIPT_SETTING_KEYS.wifiPassword]: 64,
  [RECEIPT_SETTING_KEYS.wifiInfo]: 120,
};

const EDITABLE_SETTING_KEYS = new Set<string>([
  'outlet_name',
  'allow_negative_stock',
  'tax_enabled',
  'tax_rate_percent',
  'service_charge_enabled',
  'service_charge_percent',
  ...Object.values(RECEIPT_SETTING_KEYS),
]);

settingsRouter.get('/', requirePermission('dashboard.view'), (_req, res) => {
  try {
    const db = getDb();
    const rows = db.prepare('SELECT key, value, description, updated_at FROM settings ORDER BY key ASC').all() as Array<{
      key: string;
      value: string;
      description: string;
      updated_at: string;
    }>;

    const map: Record<string, string> = {};
    for (const row of rows) {
      map[row.key] = row.value;
    }

    res.json({ settings: map, details: rows });
  } catch (error) {
    console.error('Failed to read settings:', error);
    res.status(500).json({ error: 'Gagal memuat pengaturan sistem.' });
  }
});

settingsRouter.patch('/', requirePermission('settings.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const updates = req.body?.settings;
    if (!updates || typeof updates !== 'object') {
      res.status(400).json({ error: 'Payload pengaturan tidak valid.' });
      return;
    }

    const db = getDb();
    const entries = Object.entries(updates as Record<string, unknown>);
    const validatedUpdates: Array<[string, string]> = [];

    for (const [key, val] of entries) {
      if (!EDITABLE_SETTING_KEYS.has(key)) {
        continue;
      }
      if (
        typeof val !== 'string' &&
        typeof val !== 'boolean' &&
        !(typeof val === 'number' && Number.isFinite(val))
      ) {
        res.status(400).json({ error: `Nilai pengaturan "${key}" harus berupa teks, angka, atau boolean.` });
        return;
      }
      const strVal = String(val).trim();
      if (key === 'outlet_name' && strVal.length < 2) {
        res.status(400).json({ error: 'Nama outlet minimal 2 karakter.' });
        return;
      }
      if (
        key === 'tax_enabled' ||
        key === 'service_charge_enabled' ||
        key === 'allow_negative_stock' ||
        RECEIPT_BOOL_KEYS.has(key)
      ) {
        if (strVal !== 'true' && strVal !== 'false') {
          res.status(400).json({ error: `Nilai ${key} harus true atau false.` });
          return;
        }
      }
      if (key === 'tax_rate_percent' || key === 'service_charge_percent') {
        const num = strVal === '' ? Number.NaN : Number(strVal);
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          res.status(400).json({ error: 'Persentase pajak atau service charge harus di antara 0 dan 100.' });
          return;
        }
      }
      if (key === RECEIPT_SETTING_KEYS.paperWidth && strVal !== '58' && strVal !== '80') {
        res.status(400).json({ error: 'Lebar kertas struk harus 58 atau 80 mm.' });
        return;
      }
      if (key === RECEIPT_SETTING_KEYS.feedLines) {
        const num = strVal === '' ? Number.NaN : Number(strVal);
        if (!Number.isInteger(num) || num < 0 || num > 8) {
          res.status(400).json({ error: 'Jumlah baris feed akhir harus bilangan bulat antara 0 dan 8.' });
          return;
        }
      }
      if (key === RECEIPT_SETTING_KEYS.copies) {
        const num = strVal === '' ? Number.NaN : Number(strVal);
        if (!Number.isInteger(num) || num < 1 || num > 3) {
          res.status(400).json({ error: 'Jumlah salinan cetak default harus antara 1 dan 3.' });
          return;
        }
      }
      if (key === RECEIPT_SETTING_KEYS.logoDataUrl && !isValidReceiptLogoDataUrl(strVal)) {
        res.status(400).json({
          error: 'Format atau ukuran logo tidak valid. Gunakan gambar PNG, JPG, atau WebP berukuran wajar.',
        });
        return;
      }
      if (key in RECEIPT_TEXT_MAX_LENGTH && strVal.length > RECEIPT_TEXT_MAX_LENGTH[key]) {
        res.status(400).json({ error: `Teks ${key} melebihi batas maksimal ${RECEIPT_TEXT_MAX_LENGTH[key]} karakter.` });
        return;
      }
      validatedUpdates.push([key, strVal]);
    }

    if (validatedUpdates.length === 0) {
      res.status(400).json({ error: 'Tidak ada pengaturan yang dapat diperbarui.' });
      return;
    }

    const redactSettingForAudit = (key: string, value: string): string => {
      if (key === RECEIPT_SETTING_KEYS.logoDataUrl) {
        return value ? `[Logo tersimpan: ${value.length} karakter]` : '[Kosong]';
      }
      return value;
    };

    const now = new Date().toISOString();
    withTransaction(db, () => {
      const beforeRows = db.prepare('SELECT key, value FROM settings').all() as Array<{
        key: string;
        value: string;
      }>;
      const beforeMap = Object.fromEntries(beforeRows.map((r) => [r.key, redactSettingForAudit(r.key, r.value)]));
      const afterAuditMap = Object.fromEntries(
        validatedUpdates.map(([k, v]) => [k, redactSettingForAudit(k, v)]),
      );

      const stmt = db.prepare(`
        INSERT INTO settings (key, value, description, updated_by, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `);
      for (const [key, val] of validatedUpdates) {
        stmt.run(key, val, RECEIPT_SETTING_DESCRIPTIONS[key] ?? key, actor.id, now);
      }

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'SETTINGS_UPDATED',
        entityType: 'settings',
        entityId: 'outlet_config',
        summary: `Memperbarui konfigurasi outlet (${validatedUpdates.map(([k]) => k).join(', ')})`,
        before: beforeMap,
        after: afterAuditMap,
      });
    });

    res.json({ message: 'Pengaturan berhasil disimpan.' });
  } catch (error) {
    console.error('Update settings failed:', error);
    res.status(500).json({ error: 'Gagal menyimpan pengaturan.' });
  }
});

settingsRouter.post('/backup-verify', requirePermission('settings.manage'), (req: AuthRequest, res) => {
  try {
    const db = getDb();
    const actor = req.authUser!;
    const integrity = verifyDatabaseIntegrity(db);
    const doubleEntry = verifyDoubleEntryIntegrity(db);

    const userCount = (db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;
    const roleCount = (db.prepare('SELECT COUNT(*) AS cnt FROM roles').get() as { cnt: number }).cnt;
    const auditCount = (db.prepare('SELECT COUNT(*) AS cnt FROM audit_logs').get() as { cnt: number }).cnt;
    const productCount = (db.prepare('SELECT COUNT(*) AS cnt FROM products').get() as { cnt: number }).cnt;
    const ingredientCount = (db.prepare('SELECT COUNT(*) AS cnt FROM ingredients').get() as { cnt: number }).cnt;
    const saleCount = (db.prepare('SELECT COUNT(*) AS cnt FROM sales').get() as { cnt: number }).cnt;
    const purchaseCount = (db.prepare('SELECT COUNT(*) AS cnt FROM purchases').get() as { cnt: number }).cnt;
    const accountCount = (db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get() as { cnt: number }).cnt;
    const cashAccountCount = (db.prepare('SELECT COUNT(*) AS cnt FROM cash_accounts').get() as { cnt: number }).cnt;
    const journalCount = doubleEntry.journalCount;
    const hppSnapshotCount = (db.prepare('SELECT COUNT(*) AS cnt FROM hpp_snapshots').get() as { cnt: number }).cnt;
    const overallOk = integrity.ok && doubleEntry.ok;
    const overallDetails = !integrity.ok
      ? integrity.details
      : !doubleEntry.ok
        ? doubleEntry.details
        : integrity.details;

    recordAuditLog(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.roleCode,
      action: 'DATABASE_INTEGRITY_CHECK',
      entityType: 'system',
      summary: `Verifikasi integritas database: ${overallOk ? 'OK' : overallDetails} (${doubleEntry.details})`,
      after: {
        ok: overallOk,
        doubleEntryOk: doubleEntry.ok,
        userCount,
        roleCount,
        auditCount,
        productCount,
        ingredientCount,
        saleCount,
        purchaseCount,
        accountCount,
        cashAccountCount,
        journalCount,
        hppSnapshotCount,
      },
    });

    res.json({
      ok: overallOk,
      details: overallDetails,
      checkedAt: new Date().toISOString(),
      stats: {
        users: userCount,
        roles: roleCount,
        auditLogs: auditCount,
        products: productCount,
        ingredients: ingredientCount,
        sales: saleCount,
        purchases: purchaseCount,
        accounts: accountCount,
        cashAccounts: cashAccountCount,
        journalEntries: journalCount,
        hppSnapshots: hppSnapshotCount,
        doubleEntryOk: doubleEntry.ok,
        doubleEntryDetails: doubleEntry.details,
      },
    });
  } catch (error) {
    console.error('Database integrity check failed:', error);
    res.status(500).json({ error: 'Gagal menjalankan verifikasi database.' });
  }
});

settingsRouter.get('/backup-download', requirePermission('settings.manage'), (req: AuthRequest, res) => {
  const tmpFile = path.join(os.tmpdir(), `gavii-backup-${crypto.randomUUID()}.db`);
  try {
    const db = getDb();
    const actor = req.authUser!;

    // VACUUM INTO creates an atomic, consistent snapshot of the live SQLite DB
    db.prepare('VACUUM INTO ?').run(tmpFile);
    const buffer = fs.readFileSync(tmpFile);

    recordAuditLog(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.roleCode,
      action: 'BACKUP_DOWNLOADED',
      entityType: 'system',
      summary: `Mengunduh file backup database SQLite (${buffer.byteLength} bytes)`,
    });

    const dateTag = getJakartaDateIso();
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="gavii-backup-${dateTag}.db"`);
    res.send(buffer);
  } catch (error) {
    console.error('Database backup failed:', error);
    res.status(500).json({ error: 'Gagal membuat file backup database.' });
  } finally {
    if (fs.existsSync(tmpFile)) {
      fs.unlinkSync(tmpFile);
    }
  }
});

const MAX_RESTORE_BYTES = 15 * 1024 * 1024;

settingsRouter.post('/backup-restore', requirePermission('settings.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { fileBase64, fileName } = req.body ?? {};
    if (typeof fileBase64 !== 'string' || fileBase64.trim().length === 0) {
      res.status(400).json({ error: 'File backup tidak boleh kosong.' });
      return;
    }

    const cleanBase64 = fileBase64.includes(',') ? fileBase64.split(',').pop() ?? '' : fileBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');

    if (buffer.byteLength === 0) {
      res.status(400).json({ error: 'Isi file backup tidak dapat dibaca.' });
      return;
    }
    if (buffer.byteLength > MAX_RESTORE_BYTES) {
      res.status(413).json({ error: 'Ukuran file backup melebihi batas maksimal 15 MB.' });
      return;
    }

    const result = restoreDatabaseFromBuffer(buffer);
    const restoredDb = getDb();

    const sessionStillValid = req.authTokenHash
      ? Boolean(
          restoredDb
            .prepare(
              `SELECT s.token_hash FROM sessions s
               INNER JOIN users u ON u.id = s.user_id
               WHERE s.token_hash = ? AND u.is_active = 1`,
            )
            .get(req.authTokenHash),
        )
      : false;

    const safeFileName = typeof fileName === 'string' && fileName.trim() ? path.basename(fileName.trim()) : 'backup.db';
    const snapshotName = result.preRestoreSnapshot ? path.basename(result.preRestoreSnapshot) : null;

    recordAuditLog(restoredDb, {
      actorId: actor.id,
      actorName: actor.fullName,
      actorRole: actor.roleCode,
      action: 'DATABASE_RESTORED',
      entityType: 'system',
      entityId: safeFileName,
      summary: `Memulihkan database dari "${safeFileName}" (${result.restoredUsers} pengguna, ${result.restoredProducts} produk, ${result.restoredSales} transaksi POS, ${result.restoredJournalEntries} jurnal, ${result.restoredAuditLogs} log)`,
      after: {
        restoredFrom: safeFileName,
        preRestoreSnapshot: snapshotName,
        restoredUsers: result.restoredUsers,
        restoredAuditLogs: result.restoredAuditLogs,
        restoredProducts: result.restoredProducts,
        restoredIngredients: result.restoredIngredients,
        restoredSales: result.restoredSales,
        restoredPurchases: result.restoredPurchases,
        restoredAccounts: result.restoredAccounts,
        restoredCashAccounts: result.restoredCashAccounts,
        restoredJournalEntries: result.restoredJournalEntries,
        restoredHppSnapshots: result.restoredHppSnapshots,
        doubleEntryOk: result.doubleEntryOk,
      },
    });

    res.json({
      message: 'Database berhasil dipulihkan dan diverifikasi integritasnya.',
      restoredUsers: result.restoredUsers,
      restoredAuditLogs: result.restoredAuditLogs,
      restoredProducts: result.restoredProducts,
      restoredIngredients: result.restoredIngredients,
      restoredSales: result.restoredSales,
      restoredPurchases: result.restoredPurchases,
      restoredAccounts: result.restoredAccounts,
      restoredCashAccounts: result.restoredCashAccounts,
      restoredJournalEntries: result.restoredJournalEntries,
      restoredHppSnapshots: result.restoredHppSnapshots,
      doubleEntryOk: result.doubleEntryOk,
      preRestoreBackupFile: snapshotName,
      sessionStillValid,
    });
  } catch (error) {
    console.error('Database restore failed:', error);
    const message = error instanceof Error ? error.message : 'Gagal memulihkan database dari file backup.';
    res.status(400).json({ error: message });
  }
});
