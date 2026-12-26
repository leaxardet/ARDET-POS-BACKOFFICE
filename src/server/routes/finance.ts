import { Router } from 'express';
import { getDb, withTransaction } from '../../db/database.ts';
import {
  computeSignedBalance,
  getNormalBalanceForAccountType,
  isValidYmdDate,
} from '../../lib/accounting.ts';
import {
  getJakartaDateIso,
  normalizeSku,
  validatePositiveNumber,
  validateTextMaxLength,
} from '../../lib/masterData.ts';
import type { AccountItem, AccountType, CashAccountItem, CashAccountType, JournalEntryItem } from '../../types/financial.ts';
import { loadJournalEntryById, postJournalEntry, postReversalJournal } from '../accountingService.ts';
import { recordAuditLog } from '../audit.ts';
import {
  requireAnyPermission,
  requireAuth,
  requirePermission,
  type AuthRequest,
} from '../authMiddleware.ts';

export const financeRouter = Router();
financeRouter.use(requireAuth);

const VALID_ACCOUNT_TYPES = new Set<AccountType>(['asset', 'liability', 'equity', 'revenue', 'cogs', 'expense']);
const VALID_CASH_TYPES = new Set<CashAccountType>(['cash', 'bank', 'ewallet']);

function loadAccountsWithBalances(db: ReturnType<typeof getDb>): AccountItem[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.code, a.name, a.account_type, a.normal_balance, a.parent_id,
              a.is_system, a.is_active, a.description, a.created_at, a.updated_at,
              COALESCE(SUM(jl.debit_idr), 0) AS debit_total,
              COALESCE(SUM(jl.credit_idr), 0) AS credit_total
       FROM accounts a
       LEFT JOIN journal_lines jl ON jl.account_id = a.id
       GROUP BY a.id
       ORDER BY a.code ASC`,
    )
    .all() as Array<{
    id: number;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: 'debit' | 'credit';
    parent_id: number | null;
    is_system: number;
    is_active: number;
    description: string;
    created_at: string;
    updated_at: string;
    debit_total: number;
    credit_total: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    normalBalance: r.normal_balance,
    parentId: r.parent_id,
    isSystem: r.is_system === 1,
    isActive: r.is_active === 1,
    description: r.description,
    debitTotalIdr: r.debit_total,
    creditTotalIdr: r.credit_total,
    balanceIdr: computeSignedBalance(r.normal_balance, r.debit_total, r.credit_total),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

function loadCashAccountsWithBalances(db: ReturnType<typeof getDb>): CashAccountItem[] {
  const rows = db
    .prepare(
      `SELECT ca.id, ca.code, ca.name, ca.account_type, ca.coa_account_id,
              a.code AS coa_code, a.name AS coa_name, a.normal_balance,
              ca.account_number, ca.bank_name, ca.is_default, ca.is_active,
              ca.created_at, ca.updated_at,
              COALESCE(SUM(jl.debit_idr), 0) AS debit_total,
              COALESCE(SUM(jl.credit_idr), 0) AS credit_total
       FROM cash_accounts ca
       INNER JOIN accounts a ON a.id = ca.coa_account_id
       LEFT JOIN journal_lines jl ON jl.account_id = ca.coa_account_id
       GROUP BY ca.id
       ORDER BY ca.is_default DESC, ca.code ASC`,
    )
    .all() as Array<{
    id: number;
    code: string;
    name: string;
    account_type: CashAccountType;
    coa_account_id: number;
    coa_code: string;
    coa_name: string;
    normal_balance: 'debit' | 'credit';
    account_number: string;
    bank_name: string;
    is_default: number;
    is_active: number;
    created_at: string;
    updated_at: string;
    debit_total: number;
    credit_total: number;
  }>;

  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    coaAccountId: r.coa_account_id,
    coaCode: r.coa_code,
    coaName: r.coa_name,
    accountNumber: r.account_number,
    bankName: r.bank_name,
    isDefault: r.is_default === 1,
    isActive: r.is_active === 1,
    balanceIdr: computeSignedBalance(r.normal_balance, r.debit_total, r.credit_total),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

// --- CHART OF ACCOUNTS ---
financeRouter.get('/accounts', requireAnyPermission(['finance.view', 'finance.manage', 'reports.financial']), (_req, res) => {
  try {
    const db = getDb();
    res.json({ accounts: loadAccountsWithBalances(db) });
  } catch (error) {
    console.error('List accounts failed:', error);
    res.status(500).json({ error: 'Gagal memuat daftar Chart of Accounts.' });
  }
});

financeRouter.post('/accounts', requirePermission('finance.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { code, name, accountType, normalBalance, description } = req.body ?? {};

    const cleanCode = normalizeSku(String(code ?? ''));
    if (cleanCode.length < 2 || cleanCode.length > 16) {
      res.status(400).json({ error: 'Kode akun harus 2–16 karakter alfanumerik.' });
      return;
    }
    const nameCheck = validateTextMaxLength(name ?? '', 'Nama akun', 120);
    if (!nameCheck.ok || nameCheck.value.length < 3) {
      res.status(400).json({ error: 'Nama akun wajib diisi minimal 3 karakter.' });
      return;
    }
    if (!VALID_ACCOUNT_TYPES.has(accountType)) {
      res.status(400).json({ error: 'Tipe akun tidak valid.' });
      return;
    }
    const finalNormalBalance: 'debit' | 'credit' =
      normalBalance === 'debit' || normalBalance === 'credit'
        ? normalBalance
        : getNormalBalanceForAccountType(accountType);
    const descCheck = validateTextMaxLength(description ?? '', 'Deskripsi akun', 250);
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }

    const db = getDb();
    const exists = db.prepare('SELECT id FROM accounts WHERE code = ?').get(cleanCode);
    if (exists) {
      res.status(409).json({ error: `Kode akun "${cleanCode}" sudah digunakan.` });
      return;
    }

    const now = new Date().toISOString();
    const newId = withTransaction(db, () => {
      const info = db
        .prepare(
          `INSERT INTO accounts (code, name, account_type, normal_balance, parent_id, is_system, is_active, description, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 0, 1, ?, ?, ?)`,
        )
        .run(cleanCode, nameCheck.value, accountType, finalNormalBalance, descCheck.value, now, now);
      const id = Number(info.lastInsertRowid);

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'ACCOUNT_CREATED',
        entityType: 'account',
        entityId: id,
        summary: `Membuat akun CoA ${cleanCode} · ${nameCheck.value} (${accountType})`,
        after: { code: cleanCode, name: nameCheck.value, accountType, normalBalance: finalNormalBalance },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: `Akun ${cleanCode} berhasil ditambahkan.` });
  } catch (error) {
    console.error('Create account failed:', error);
    res.status(500).json({ error: 'Gagal menambahkan akun Chart of Accounts.' });
  }
});

financeRouter.patch('/accounts/:id', requirePermission('finance.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params['id']);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID akun tidak valid.' });
      return;
    }

    const { name, description, isActive } = req.body ?? {};
    const db = getDb();
    const existing = db
      .prepare('SELECT id, code, name, description, is_system, is_active FROM accounts WHERE id = ?')
      .get(id) as
      | { id: number; code: string; name: string; description: string; is_system: number; is_active: number }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Akun tidak ditemukan.' });
      return;
    }

    const nameCheck = validateTextMaxLength(name ?? existing.name, 'Nama akun', 120);
    if (!nameCheck.ok || nameCheck.value.length < 3) {
      res.status(400).json({ error: 'Nama akun wajib diisi minimal 3 karakter.' });
      return;
    }
    const descCheck = validateTextMaxLength(description ?? existing.description, 'Deskripsi akun', 250);
    if (!descCheck.ok) {
      res.status(400).json({ error: descCheck.error });
      return;
    }

    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;
    if (existing.is_system === 1 && nextActive === 0) {
      res.status(409).json({ error: 'Akun sistem inti tidak dapat dinonaktifkan agar jurnal otomatis tetap berjalan.' });
      return;
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      db.prepare('UPDATE accounts SET name = ?, description = ?, is_active = ?, updated_at = ? WHERE id = ?').run(
        nameCheck.value,
        descCheck.value,
        nextActive,
        now,
        id,
      );
      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'ACCOUNT_UPDATED',
        entityType: 'account',
        entityId: id,
        summary: `Memperbarui akun CoA ${existing.code} (${nameCheck.value})`,
        before: { name: existing.name, isActive: existing.is_active === 1 },
        after: { name: nameCheck.value, isActive: nextActive === 1 },
      });
    });

    res.json({ message: `Akun ${existing.code} berhasil diperbarui.` });
  } catch (error) {
    console.error('Update account failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui akun Chart of Accounts.' });
  }
});

// --- CASH / BANK / E-WALLET ACCOUNTS ---
financeRouter.get(
  '/cash-accounts',
  requireAnyPermission(['finance.view', 'finance.manage', 'purchasing.manage', 'reports.financial']),
  (_req, res) => {
    try {
      const db = getDb();
      res.json({ cashAccounts: loadCashAccountsWithBalances(db) });
    } catch (error) {
      console.error('List cash accounts failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar akun kas & bank.' });
    }
  },
);

financeRouter.post('/cash-accounts', requirePermission('finance.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { code, name, accountType, coaAccountId, accountNumber, bankName, isDefault } = req.body ?? {};
    const cleanCode = normalizeSku(String(code ?? ''));
    if (cleanCode.length < 2 || cleanCode.length > 24) {
      res.status(400).json({ error: 'Kode kas/bank harus 2–24 karakter alfanumerik.' });
      return;
    }
    const nameCheck = validateTextMaxLength(name ?? '', 'Nama akun kas/bank', 100);
    if (!nameCheck.ok || nameCheck.value.length < 3) {
      res.status(400).json({ error: 'Nama akun kas/bank minimal 3 karakter.' });
      return;
    }
    if (!VALID_CASH_TYPES.has(accountType)) {
      res.status(400).json({ error: 'Jenis akun harus cash, bank, atau ewallet.' });
      return;
    }
    const numCheck = validateTextMaxLength(accountNumber ?? '', 'Nomor rekening', 60);
    const bankCheck = validateTextMaxLength(bankName ?? '', 'Nama bank/provider', 80);
    if (!numCheck.ok || !bankCheck.ok) {
      res.status(400).json({ error: 'Nomor rekening atau nama bank melebihi batas karakter.' });
      return;
    }

    const db = getDb();
    const exists = db.prepare('SELECT id FROM cash_accounts WHERE code = ?').get(cleanCode);
    if (exists) {
      res.status(409).json({ error: `Kode akun kas/bank "${cleanCode}" sudah terdaftar.` });
      return;
    }

    const coaId = Number(coaAccountId);
    const coa = db
      .prepare('SELECT id, code, account_type, is_active FROM accounts WHERE id = ?')
      .get(coaId) as { id: number; code: string; account_type: AccountType; is_active: number } | undefined;

    if (!coa || coa.account_type !== 'asset' || coa.is_active !== 1 || !coa.code.startsWith('11')) {
      res.status(400).json({
        error: 'Akun kas/bank harus terhubung ke akun CoA Kas & Setara Kas (kode 11xx) yang aktif.',
      });
      return;
    }

    const existingMapping = db
      .prepare('SELECT id, code FROM cash_accounts WHERE coa_account_id = ? LIMIT 1')
      .get(coa.id) as { id: number; code: string } | undefined;
    if (existingMapping) {
      res.status(409).json({
        error: `Akun CoA ${coa.code} sudah tertaut dengan akun kas/bank "${existingMapping.code}". Gunakan akun CoA kas/bank berbeda agar saldo likuiditas tidak terhitung ganda.`,
      });
      return;
    }

    const now = new Date().toISOString();
    const makeDefault = Boolean(isDefault);
    const newId = withTransaction(db, () => {
      if (makeDefault) {
        db.prepare('UPDATE cash_accounts SET is_default = 0').run();
      }
      const info = db
        .prepare(
          `INSERT INTO cash_accounts (code, name, account_type, coa_account_id, account_number, bank_name, is_default, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(cleanCode, nameCheck.value, accountType, coa.id, numCheck.value, bankCheck.value, makeDefault ? 1 : 0, now, now);
      const id = Number(info.lastInsertRowid);

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'CASH_ACCOUNT_CREATED',
        entityType: 'cash_account',
        entityId: id,
        summary: `Menambah akun kas/bank ${nameCheck.value} (${cleanCode}) → CoA ${coa.code}`,
        after: { code: cleanCode, name: nameCheck.value, accountType, coaCode: coa.code, isDefault: makeDefault },
      });
      return id;
    });

    res.status(201).json({ id: newId, message: `Akun kas/bank "${nameCheck.value}" berhasil ditambahkan.` });
  } catch (error) {
    console.error('Create cash account failed:', error);
    res.status(500).json({ error: 'Gagal menambahkan akun kas/bank.' });
  }
});

financeRouter.patch('/cash-accounts/:id', requirePermission('finance.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params['id']);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID akun kas/bank tidak valid.' });
      return;
    }

    const { name, accountNumber, bankName, isDefault, isActive } = req.body ?? {};
    const db = getDb();
    const existing = db.prepare('SELECT * FROM cash_accounts WHERE id = ?').get(id) as
      | {
          id: number;
          code: string;
          name: string;
          account_number: string;
          bank_name: string;
          is_default: number;
          is_active: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Akun kas/bank tidak ditemukan.' });
      return;
    }

    const nameCheck = validateTextMaxLength(name ?? existing.name, 'Nama akun kas/bank', 100);
    if (!nameCheck.ok || nameCheck.value.length < 3) {
      res.status(400).json({ error: 'Nama akun kas/bank minimal 3 karakter.' });
      return;
    }
    const numCheck = validateTextMaxLength(accountNumber ?? existing.account_number, 'Nomor rekening', 60);
    const bankCheck = validateTextMaxLength(bankName ?? existing.bank_name, 'Nama bank/provider', 80);
    if (!numCheck.ok || !bankCheck.ok) {
      res.status(400).json({ error: 'Nomor rekening atau nama bank melebihi batas karakter.' });
      return;
    }

    const nextActive = typeof isActive === 'boolean' ? (isActive ? 1 : 0) : existing.is_active;
    const nextDefault = typeof isDefault === 'boolean' ? (isDefault ? 1 : 0) : existing.is_default;
    if (nextDefault === 1 && nextActive === 0) {
      res.status(400).json({ error: 'Akun kas/bank default harus dalam keadaan aktif.' });
      return;
    }

    const now = new Date().toISOString();
    withTransaction(db, () => {
      if (nextDefault === 1) {
        db.prepare('UPDATE cash_accounts SET is_default = 0').run();
      }
      db.prepare(
        `UPDATE cash_accounts
         SET name = ?, account_number = ?, bank_name = ?, is_default = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nameCheck.value, numCheck.value, bankCheck.value, nextDefault, nextActive, now, id);

      recordAuditLog(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.roleCode,
        action: 'CASH_ACCOUNT_UPDATED',
        entityType: 'cash_account',
        entityId: id,
        summary: `Memperbarui akun kas/bank ${existing.code} (${nameCheck.value})`,
        before: { name: existing.name, isDefault: existing.is_default === 1, isActive: existing.is_active === 1 },
        after: { name: nameCheck.value, isDefault: nextDefault === 1, isActive: nextActive === 1 },
      });
    });

    res.json({ message: `Akun kas/bank "${nameCheck.value}" berhasil diperbarui.` });
  } catch (error) {
    console.error('Update cash account failed:', error);
    res.status(500).json({ error: 'Gagal memperbarui akun kas/bank.' });
  }
});

// --- JOURNAL ENTRIES ---
financeRouter.get(
  '/journals',
  requireAnyPermission(['finance.view', 'finance.manage', 'finance.journal_manual', 'reports.financial']),
  (req, res) => {
    try {
      const db = getDb();
      const startDate = typeof req.query['startDate'] === 'string' ? req.query['startDate'].trim() : '';
      const endDate = typeof req.query['endDate'] === 'string' ? req.query['endDate'].trim() : '';
      const sourceType = typeof req.query['sourceType'] === 'string' ? req.query['sourceType'].trim() : 'all';
      const accountId = Number(req.query['accountId'] ?? 0);
      const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
      const page = Math.max(1, Number.parseInt(String(req.query['page'] ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(String(req.query['pageSize'] ?? '20'), 10) || 20));

      const where: string[] = [];
      const params: Array<string | number> = [];

      if (isValidYmdDate(startDate)) {
        where.push('je.entry_date >= ?');
        params.push(startDate);
      }
      if (isValidYmdDate(endDate)) {
        where.push('je.entry_date <= ?');
        params.push(endDate);
      }
      if (sourceType && sourceType !== 'all') {
        where.push('je.source_type = ?');
        params.push(sourceType);
      }
      if (Number.isInteger(accountId) && accountId > 0) {
        where.push('EXISTS (SELECT 1 FROM journal_lines jl WHERE jl.journal_id = je.id AND jl.account_id = ?)');
        params.push(accountId);
      }
      if (search) {
        where.push('(LOWER(je.journal_number) LIKE ? OR LOWER(je.description) LIKE ? OR LOWER(je.source_ref) LIKE ?)');
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const totalCount = (
        db.prepare(`SELECT COUNT(*) AS cnt FROM journal_entries je ${whereSql}`).get(...params) as { cnt: number }
      ).cnt;
      const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * pageSize;

      const idRows = db
        .prepare(`SELECT je.id FROM journal_entries je ${whereSql} ORDER BY je.entry_date DESC, je.id DESC LIMIT ? OFFSET ?`)
        .all(...params, pageSize, offset) as Array<{ id: number }>;

      const journals = idRows
        .map((r) => loadJournalEntryById(db, r.id))
        .filter((j): j is JournalEntryItem => j !== null);

      res.json({ journals, totalCount, page: safePage, pageSize, totalPages });
    } catch (error) {
      console.error('List journals failed:', error);
      res.status(500).json({ error: 'Gagal memuat daftar jurnal umum.' });
    }
  },
);

financeRouter.get(
  '/journals/:id',
  requireAnyPermission(['finance.view', 'finance.manage', 'finance.journal_manual', 'reports.financial']),
  (req, res) => {
    const id = Number(req.params['id']);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID jurnal tidak valid.' });
      return;
    }
    const db = getDb();
    const journal = loadJournalEntryById(db, id);
    if (!journal) {
      res.status(404).json({ error: 'Jurnal tidak ditemukan.' });
      return;
    }
    res.json({ journal });
  },
);

financeRouter.post('/journals/manual', requirePermission('finance.journal_manual'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { entryDate, description, sourceRef, lines } = req.body ?? {};
    const descCheck = validateTextMaxLength(description ?? '', 'Deskripsi jurnal', 300);
    if (!descCheck.ok || descCheck.value.length < 3) {
      res.status(400).json({ error: 'Deskripsi jurnal manual wajib diisi minimal 3 karakter.' });
      return;
    }

    if (entryDate !== undefined && entryDate !== null && String(entryDate).trim() !== '' && !isValidYmdDate(entryDate)) {
      res.status(400).json({ error: 'Tanggal jurnal tidak valid (gunakan format YYYY-MM-DD).' });
      return;
    }

    const db = getDb();
    const journal = withTransaction(db, () =>
      postJournalEntry(db, {
        entryDate: isValidYmdDate(entryDate) ? entryDate : getJakartaDateIso(),
        description: descCheck.value,
        sourceType: 'manual',
        sourceRef: typeof sourceRef === 'string' ? sourceRef.trim().slice(0, 80) : 'MANUAL',
        lines: Array.isArray(lines) ? lines : [],
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
        requireActiveAccounts: true,
        auditAction: 'MANUAL_JOURNAL_POSTED',
      }),
    );

    res.status(201).json({ journal, message: `Jurnal manual ${journal.journalNumber} berhasil diposting.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Post manual journal failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal memposting jurnal manual.',
    });
  }
});

financeRouter.post('/journals/:id/reverse', requirePermission('finance.journal_manual'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const id = Number(req.params['id']);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'ID jurnal tidak valid.' });
      return;
    }

    const { reason, entryDate } = req.body ?? {};
    const reasonCheck = validateTextMaxLength(reason ?? '', 'Alasan pembalikan jurnal', 240);
    if (!reasonCheck.ok || reasonCheck.value.length < 3) {
      res.status(400).json({ error: 'Alasan pembalikan jurnal wajib diisi minimal 3 karakter.' });
      return;
    }

    if (entryDate !== undefined && entryDate !== null && String(entryDate).trim() !== '' && !isValidYmdDate(entryDate)) {
      res.status(400).json({ error: 'Tanggal jurnal pembalik tidak valid (gunakan format YYYY-MM-DD).' });
      return;
    }

    const db = getDb();
    const reversal = withTransaction(db, () =>
      postReversalJournal(db, {
        targetJournalId: id,
        reason: reasonCheck.value,
        entryDate: isValidYmdDate(entryDate) ? entryDate : getJakartaDateIso(),
        actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
      }),
    );

    res.status(201).json({ journal: reversal, message: `Jurnal pembalik ${reversal.journalNumber} berhasil diposting.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Reverse journal failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal membuat jurnal pembalik.',
    });
  }
});

// --- QUICK ENTRY (EXPENSE / OTHER INCOME / INTERNAL CASH TRANSFER) ---
financeRouter.post('/quick-entry', requirePermission('finance.manage'), (req: AuthRequest, res) => {
  try {
    const actor = req.authUser!;
    const { entryType, entryDate, amountIdr, cashAccountId, targetCashAccountId, coaAccountId, description, reference } =
      req.body ?? {};

    const amountCheck = validatePositiveNumber(amountIdr, 'Nominal transaksi');
    if (!amountCheck.ok || !Number.isInteger(amountCheck.value)) {
      res.status(400).json({ error: 'Nominal transaksi harus berupa bilangan bulat lebih dari Rp0.' });
      return;
    }
    const descCheck = validateTextMaxLength(description ?? '', 'Keterangan transaksi', 240);
    if (!descCheck.ok || descCheck.value.length < 3) {
      res.status(400).json({ error: 'Keterangan transaksi wajib diisi minimal 3 karakter.' });
      return;
    }
    const refCheck = validateTextMaxLength(reference ?? '', 'Referensi', 80);
    if (!refCheck.ok) {
      res.status(400).json({ error: refCheck.error });
      return;
    }

    const db = getDb();
    const journal = withTransaction(db, () => {
      const cashAcc = db
        .prepare('SELECT id, name, coa_account_id, is_active FROM cash_accounts WHERE id = ?')
        .get(Number(cashAccountId)) as
        | { id: number; name: string; coa_account_id: number; is_active: number }
        | undefined;
      if (!cashAcc || cashAcc.is_active !== 1) {
        throw Object.assign(new Error('Pilih akun kas/bank asal yang aktif.'), { statusCode: 400 });
      }

      if (entryDate !== undefined && entryDate !== null && String(entryDate).trim() !== '' && !isValidYmdDate(entryDate)) {
        throw Object.assign(new Error('Tanggal transaksi tidak valid (gunakan format YYYY-MM-DD).'), {
          statusCode: 400,
        });
      }
      const finalDate = isValidYmdDate(entryDate) ? entryDate : getJakartaDateIso();
      const amount = amountCheck.value;

      if (entryType === 'cash_transfer') {
        const targetAcc = db
          .prepare('SELECT id, name, coa_account_id, is_active FROM cash_accounts WHERE id = ?')
          .get(Number(targetCashAccountId)) as
          | { id: number; name: string; coa_account_id: number; is_active: number }
          | undefined;
        if (!targetAcc || targetAcc.is_active !== 1) {
          throw Object.assign(new Error('Pilih akun kas/bank tujuan yang aktif.'), { statusCode: 400 });
        }
        if (targetAcc.id === cashAcc.id || targetAcc.coa_account_id === cashAcc.coa_account_id) {
          throw Object.assign(new Error('Akun kas/bank asal dan tujuan harus berbeda.'), { statusCode: 400 });
        }

        return postJournalEntry(db, {
          entryDate: finalDate,
          description: `Transfer ${cashAcc.name} → ${targetAcc.name}: ${descCheck.value}`,
          sourceType: 'cash_transfer',
          sourceRef: refCheck.value || 'TRANSFER',
          lines: [
            { accountId: targetAcc.coa_account_id, debitIdr: amount, creditIdr: 0, description: `Terima transfer ke ${targetAcc.name}` },
            { accountId: cashAcc.coa_account_id, debitIdr: 0, creditIdr: amount, description: `Transfer keluar dari ${cashAcc.name}` },
          ],
          actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
          auditAction: 'CASH_TRANSFER_POSTED',
        });
      }

      const counterAcc = db
        .prepare('SELECT id, code, name, account_type, is_active FROM accounts WHERE id = ?')
        .get(Number(coaAccountId)) as
        | { id: number; code: string; name: string; account_type: AccountType; is_active: number }
        | undefined;
      if (!counterAcc || counterAcc.is_active !== 1) {
        throw Object.assign(new Error('Pilih akun lawan (beban/pendapatan/ekuitas) yang aktif.'), { statusCode: 400 });
      }

      if (entryType === 'expense') {
        if (counterAcc.account_type !== 'expense' && counterAcc.account_type !== 'cogs' && counterAcc.account_type !== 'liability') {
          throw Object.assign(new Error('Pengeluaran harus memilih akun Beban, HPP, atau Pelunasan Liabilitas.'), {
            statusCode: 400,
          });
        }
        return postJournalEntry(db, {
          entryDate: finalDate,
          description: `Beban (${counterAcc.name}): ${descCheck.value}`,
          sourceType: 'expense',
          sourceRef: refCheck.value || 'BEBAN',
          lines: [
            { accountId: counterAcc.id, debitIdr: amount, creditIdr: 0, description: descCheck.value },
            { accountId: cashAcc.coa_account_id, debitIdr: 0, creditIdr: amount, description: `Bayar dari ${cashAcc.name}` },
          ],
          actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
          auditAction: 'EXPENSE_ENTRY_POSTED',
        });
      }

      if (entryType === 'income') {
        if (counterAcc.account_type !== 'revenue' && counterAcc.account_type !== 'equity') {
          throw Object.assign(new Error('Pemasukan lain harus memilih akun Pendapatan atau Ekuitas (Modal).'), {
            statusCode: 400,
          });
        }
        return postJournalEntry(db, {
          entryDate: finalDate,
          description: `Pemasukan (${counterAcc.name}): ${descCheck.value}`,
          sourceType: 'income',
          sourceRef: refCheck.value || 'MASUK',
          lines: [
            { accountId: cashAcc.coa_account_id, debitIdr: amount, creditIdr: 0, description: `Masuk ke ${cashAcc.name}` },
            { accountId: counterAcc.id, debitIdr: 0, creditIdr: amount, description: descCheck.value },
          ],
          actor: { id: actor.id, fullName: actor.fullName, roleCode: actor.roleCode },
          auditAction: 'INCOME_ENTRY_POSTED',
        });
      }

      throw Object.assign(new Error('Jenis pencatatan cepat harus expense, income, atau cash_transfer.'), {
        statusCode: 400,
      });
    });

    res.status(201).json({ journal, message: `Transaksi keuangan ${journal.journalNumber} berhasil dicatat.` });
  } catch (error) {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode === 500) {
      console.error('Quick finance entry failed:', error);
    }
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : 'Gagal mencatat transaksi keuangan.',
    });
  }
});
