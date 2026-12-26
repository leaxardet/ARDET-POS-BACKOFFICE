import type { DatabaseSync } from 'node:sqlite';
import {
  getPaymentMethodCoaCode,
  getPreferredCashAccountType,
  isCashAccountTypeAllowedForMethod,
  isJournalReversible,
  isValidYmdDate,
  validateBalancedJournalLines,
  type JournalLineInput,
} from '../lib/accounting.ts';
import { getJakartaDateCompact, getJakartaDateIso, milliIdrToIdr } from '../lib/masterData.ts';
import type { CashAccountType, JournalEntryItem, JournalLineItem, JournalSourceType } from '../types/financial.ts';
import { recordAuditLog } from './audit.ts';

export interface JournalActor {
  id: number | null;
  fullName: string;
  roleCode: string;
}

export function generateDailyJournalNumber(db: DatabaseSync, entryDateYmd?: string): string {
  const datePart = entryDateYmd && isValidYmdDate(entryDateYmd)
    ? entryDateYmd.replace(/-/g, '')
    : getJakartaDateCompact();
  const prefix = `JRN-${datePart}-`;
  const lastRow = db
    .prepare(
      'SELECT journal_number AS code FROM journal_entries WHERE journal_number LIKE ? ORDER BY journal_number DESC LIMIT 1',
    )
    .get(`${prefix}%`) as { code: string } | undefined;

  let seq = 1;
  if (lastRow?.code) {
    const parsed = Number.parseInt(lastRow.code.slice(prefix.length), 10);
    if (Number.isFinite(parsed) && parsed >= 1) seq = parsed + 1;
  }
  return `${prefix}${String(seq).padStart(4, '0')}`;
}

export function getAccountIdByCode(db: DatabaseSync, code: string): number {
  const row = db
    .prepare('SELECT id FROM accounts WHERE code = ? LIMIT 1')
    .get(code) as { id: number } | undefined;
  if (!row) {
    throw Object.assign(new Error(`Akun Chart of Accounts sistem (${code}) tidak ditemukan.`), {
      statusCode: 500,
    });
  }
  return row.id;
}

export function loadJournalEntryById(db: DatabaseSync, journalId: number): JournalEntryItem | null {
  const row = db
    .prepare(
      `SELECT id, journal_number, entry_date, description, source_type, source_id, source_ref,
              status, reversed_by_journal_id, reverses_journal_id, total_debit_idr, total_credit_idr,
              created_by_name, created_at
       FROM journal_entries
       WHERE id = ?`,
    )
    .get(journalId) as
    | {
        id: number;
        journal_number: string;
        entry_date: string;
        description: string;
        source_type: JournalSourceType;
        source_id: string | null;
        source_ref: string;
        status: 'posted' | 'reversed';
        reversed_by_journal_id: number | null;
        reverses_journal_id: number | null;
        total_debit_idr: number;
        total_credit_idr: number;
        created_by_name: string;
        created_at: string;
      }
    | undefined;

  if (!row) return null;

  const lineRows = db
    .prepare(
      `SELECT jl.id, jl.journal_id, jl.account_id, a.code AS account_code, a.name AS account_name,
              a.account_type, jl.debit_idr, jl.credit_idr, jl.description
       FROM journal_lines jl
       INNER JOIN accounts a ON a.id = jl.account_id
       WHERE jl.journal_id = ?
       ORDER BY jl.id ASC`,
    )
    .all(journalId) as Array<{
    id: number;
    journal_id: number;
    account_id: number;
    account_code: string;
    account_name: string;
    account_type: JournalLineItem['accountType'];
    debit_idr: number;
    credit_idr: number;
    description: string;
  }>;

  return {
    id: row.id,
    journalNumber: row.journal_number,
    entryDate: row.entry_date,
    description: row.description,
    sourceType: row.source_type,
    sourceId: row.source_id,
    sourceRef: row.source_ref,
    status: row.status,
    reversedByJournalId: row.reversed_by_journal_id,
    reversesJournalId: row.reverses_journal_id,
    totalDebitIdr: row.total_debit_idr,
    totalCreditIdr: row.total_credit_idr,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
    lines: lineRows.map((l) => ({
      id: l.id,
      journalId: l.journal_id,
      accountId: l.account_id,
      accountCode: l.account_code,
      accountName: l.account_name,
      accountType: l.account_type,
      debitIdr: l.debit_idr,
      creditIdr: l.credit_idr,
      description: l.description,
    })),
  };
}

export function postJournalEntry(
  db: DatabaseSync,
  input: {
    entryDate?: string;
    description: string;
    sourceType: JournalSourceType;
    sourceId?: string | number | null;
    sourceRef?: string;
    reversesJournalId?: number | null;
    lines: JournalLineInput[];
    actor: JournalActor;
    requireActiveAccounts?: boolean;
    auditAction?: string;
    createdAt?: string;
  },
): JournalEntryItem {
  const validated = validateBalancedJournalLines(input.lines);
  if (!validated.ok) {
    throw Object.assign(new Error(validated.error), { statusCode: 400 });
  }

  const checkAccount = db.prepare('SELECT id, code, is_active FROM accounts WHERE id = ?');
  for (const line of validated.normalizedLines) {
    const acc = checkAccount.get(line.accountId) as { id: number; code: string; is_active: number } | undefined;
    if (!acc) {
      throw Object.assign(new Error(`Akun CoA ID #${line.accountId} tidak ditemukan.`), { statusCode: 400 });
    }
    if (input.requireActiveAccounts !== false && acc.is_active !== 1) {
      throw Object.assign(new Error(`Akun CoA ${acc.code} sedang nonaktif dan tidak dapat diposting.`), {
        statusCode: 400,
      });
    }
  }

  const entryDate = input.entryDate && isValidYmdDate(input.entryDate) ? input.entryDate : getJakartaDateIso();
  const journalNumber = generateDailyJournalNumber(db, entryDate);
  const now = input.createdAt ?? new Date().toISOString();
  const description = input.description.trim().slice(0, 300) || `Jurnal ${journalNumber}`;
  const sourceIdStr =
    input.sourceId !== undefined && input.sourceId !== null ? String(input.sourceId) : null;

  const info = db
    .prepare(
      `INSERT INTO journal_entries (
         journal_number, entry_date, description, source_type, source_id, source_ref,
         status, reversed_by_journal_id, reverses_journal_id,
         total_debit_idr, total_credit_idr, created_by, created_by_name, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'posted', NULL, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      journalNumber,
      entryDate,
      description,
      input.sourceType,
      sourceIdStr,
      (input.sourceRef ?? '').trim().slice(0, 80),
      input.reversesJournalId ?? null,
      validated.totalDebitIdr,
      validated.totalCreditIdr,
      input.actor.id,
      input.actor.fullName,
      now,
    );

  const journalId = Number(info.lastInsertRowid);
  const insertLine = db.prepare(
    `INSERT INTO journal_lines (journal_id, account_id, debit_idr, credit_idr, description)
     VALUES (?, ?, ?, ?, ?)`,
  );
  for (const line of validated.normalizedLines) {
    insertLine.run(journalId, line.accountId, line.debitIdr, line.creditIdr, line.description || description);
  }

  if (input.auditAction) {
    recordAuditLog(db, {
      actorId: input.actor.id,
      actorName: input.actor.fullName,
      actorRole: input.actor.roleCode,
      action: input.auditAction,
      entityType: 'journal_entry',
      entityId: journalId,
      summary: `Memposting ${journalNumber} (${input.sourceType}): ${description} · Rp${validated.totalDebitIdr.toLocaleString('id-ID')}`,
      after: {
        journalNumber,
        entryDate,
        sourceType: input.sourceType,
        sourceRef: input.sourceRef ?? '',
        totalDebitIdr: validated.totalDebitIdr,
        totalCreditIdr: validated.totalCreditIdr,
        lineCount: validated.normalizedLines.length,
      },
    });
  }

  return loadJournalEntryById(db, journalId)!;
}

export function postReversalJournal(
  db: DatabaseSync,
  input: {
    targetJournalId: number;
    reason: string;
    entryDate?: string;
    actor: JournalActor;
  },
): JournalEntryItem {
  const original = loadJournalEntryById(db, input.targetJournalId);
  if (!original) {
    throw Object.assign(new Error('Jurnal yang akan dibalik tidak ditemukan.'), { statusCode: 404 });
  }
  if (original.status === 'reversed' || original.reversedByJournalId !== null) {
    throw Object.assign(
      new Error(`Jurnal ${original.journalNumber} sudah pernah dibalik sebelumnya.`),
      { statusCode: 409 },
    );
  }
  if (original.sourceType === 'reversal') {
    throw Object.assign(new Error('Jurnal pembalik tidak dapat dibalik ulang.'), { statusCode: 409 });
  }
  if (!isJournalReversible(original.sourceType)) {
    throw Object.assign(
      new Error(
        'Jurnal otomatis dari transaksi operasional (POS, Pembelian, Penerimaan Barang, atau Stok) tidak dapat dibalik manual agar buku besar tetap sinkron dengan data operasional. Gunakan fitur Void/Refund atau penyesuaian operasional terkait.',
      ),
      { statusCode: 409 },
    );
  }

  const reversedLines: JournalLineInput[] = original.lines.map((l) => ({
    accountId: l.accountId,
    debitIdr: l.creditIdr,
    creditIdr: l.debitIdr,
    description: `Pembalik ${original.journalNumber}: ${l.description || original.description}`,
  }));

  const reversal = postJournalEntry(db, {
    entryDate: input.entryDate ?? getJakartaDateIso(),
    description: `Pembalik ${original.journalNumber} — ${input.reason}`,
    sourceType: 'reversal',
    sourceId: original.id,
    sourceRef: original.journalNumber,
    reversesJournalId: original.id,
    lines: reversedLines,
    actor: input.actor,
    requireActiveAccounts: false,
    auditAction: 'JOURNAL_REVERSED',
  });

  db.prepare(`UPDATE journal_entries SET status = 'reversed', reversed_by_journal_id = ? WHERE id = ?`).run(
    reversal.id,
    original.id,
  );

  return reversal;
}

// --- AUTOMATIC JOURNAL POSTING HOOKS FOR PHASE 3 OPERATIONS ---

export function resolveCashAccountForPos(
  db: DatabaseSync,
  method: string,
  requestedCashAccountId?: number | null,
): { cashAccountId: number | null; coaAccountId: number; cashAccountName: string } {
  if (requestedCashAccountId !== undefined && requestedCashAccountId !== null) {
    const parsedId = Number(requestedCashAccountId);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      throw Object.assign(new Error('Akun kas/bank penerimaan POS tidak valid.'), { statusCode: 400 });
    }
    const row = db
      .prepare(
        `SELECT ca.id, ca.name, ca.account_type, ca.coa_account_id, ca.is_active
         FROM cash_accounts ca
         WHERE ca.id = ?
         LIMIT 1`,
      )
      .get(parsedId) as
      | { id: number; name: string; account_type: CashAccountType; coa_account_id: number; is_active: number }
      | undefined;
    if (!row || row.is_active !== 1) {
      throw Object.assign(new Error('Akun kas/bank tujuan tidak ditemukan atau sedang nonaktif.'), {
        statusCode: 400,
      });
    }
    if (!isCashAccountTypeAllowedForMethod(method, row.account_type)) {
      throw Object.assign(
        new Error(
          method === 'cash'
            ? 'Pembayaran tunai (Cash) wajib dicatat ke akun bertipe Kas Tunai.'
            : 'Pembayaran non-tunai tidak dapat dicatat ke akun Kas Tunai fisik. Pilih akun Bank atau E-Wallet.',
        ),
        { statusCode: 400 },
      );
    }
    return { cashAccountId: row.id, coaAccountId: row.coa_account_id, cashAccountName: row.name };
  }

  const preferredType = getPreferredCashAccountType(method);
  const preferredCoaCode = getPaymentMethodCoaCode(method);
  const autoRow = db
    .prepare(
      `SELECT ca.id, ca.name, ca.coa_account_id
       FROM cash_accounts ca
       INNER JOIN accounts a ON a.id = ca.coa_account_id
       WHERE ca.is_active = 1 AND ca.account_type = ?
       ORDER BY CASE WHEN a.code = ? THEN 0 ELSE 1 END, ca.is_default DESC, ca.id ASC
       LIMIT 1`,
    )
    .get(preferredType, preferredCoaCode) as
    | { id: number; name: string; coa_account_id: number }
    | undefined;

  if (autoRow) {
    return { cashAccountId: autoRow.id, coaAccountId: autoRow.coa_account_id, cashAccountName: autoRow.name };
  }

  // Fallback for non-cash methods if preferred type has no active accounts
  if (method !== 'cash') {
    const altRow = db
      .prepare(
        `SELECT ca.id, ca.name, ca.coa_account_id
         FROM cash_accounts ca
         WHERE ca.is_active = 1 AND ca.account_type IN ('bank', 'ewallet')
         ORDER BY ca.is_default DESC, ca.id ASC
         LIMIT 1`,
      )
      .get() as { id: number; name: string; coa_account_id: number } | undefined;
    if (altRow) {
      return { cashAccountId: altRow.id, coaAccountId: altRow.coa_account_id, cashAccountName: altRow.name };
    }
  }

  return {
    cashAccountId: null,
    coaAccountId: getAccountIdByCode(db, preferredCoaCode),
    cashAccountName: method.toUpperCase(),
  };
}

export function postSaleJournal(
  db: DatabaseSync,
  input: {
    saleId: number;
    receiptNumber: string;
    paymentMethod: string;
    cashCoaAccountId?: number;
    cashAccountName?: string;
    subtotalIdr: number;
    discountIdr: number;
    taxIdr: number;
    serviceChargeIdr: number;
    totalIdr: number;
    totalHppMilliIdr: number;
    actor: JournalActor;
    createdAt?: string;
  },
): JournalEntryItem | null {
  const lines: JournalLineInput[] = [];
  const cashCoaId = input.cashCoaAccountId ?? resolveCashAccountForPos(db, input.paymentMethod).coaAccountId;
  const cashSuffix = input.cashAccountName ? ` (${input.cashAccountName})` : '';
  const salesRevId = getAccountIdByCode(db, '4101');
  const discountContraId = getAccountIdByCode(db, '4102');
  const taxPayableId = getAccountIdByCode(db, '2102');
  const servicePayableId = getAccountIdByCode(db, '2103');
  const cogsId = getAccountIdByCode(db, '5101');
  const inventoryId = getAccountIdByCode(db, '1201');

  // Ensure discount never exceeds subtotal in the journal entry
  const effectiveDiscount = Math.min(input.subtotalIdr, Math.max(0, input.discountIdr));

  if (input.totalIdr > 0) {
    lines.push({
      accountId: cashCoaId,
      debitIdr: input.totalIdr,
      creditIdr: 0,
      description: `Penerimaan ${input.paymentMethod.toUpperCase()}${cashSuffix} struk ${input.receiptNumber}`,
    });
  }
  if (effectiveDiscount > 0) {
    lines.push({
      accountId: discountContraId,
      debitIdr: effectiveDiscount,
      creditIdr: 0,
      description: `Diskon penjualan ${input.receiptNumber}`,
    });
  }
  if (input.subtotalIdr > 0) {
    lines.push({
      accountId: salesRevId,
      debitIdr: 0,
      creditIdr: input.subtotalIdr,
      description: `Penjualan F&B ${input.receiptNumber}`,
    });
  }
  if (input.taxIdr > 0) {
    lines.push({
      accountId: taxPayableId,
      debitIdr: 0,
      creditIdr: input.taxIdr,
      description: `Pajak restoran (PB1) ${input.receiptNumber}`,
    });
  }
  if (input.serviceChargeIdr > 0) {
    lines.push({
      accountId: servicePayableId,
      debitIdr: 0,
      creditIdr: input.serviceChargeIdr,
      description: `Service charge ${input.receiptNumber}`,
    });
  }

  const hppIdr = milliIdrToIdr(input.totalHppMilliIdr);
  if (hppIdr > 0) {
    lines.push({
      accountId: cogsId,
      debitIdr: hppIdr,
      creditIdr: 0,
      description: `HPP bahan baku ${input.receiptNumber}`,
    });
    lines.push({
      accountId: inventoryId,
      debitIdr: 0,
      creditIdr: hppIdr,
      description: `Pemakaian persediaan resep ${input.receiptNumber}`,
    });
  }

  if (lines.length < 2) {
    return null;
  }

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `Penjualan POS ${input.receiptNumber} (${input.paymentMethod.toUpperCase()})`,
    sourceType: 'pos_sale',
    sourceId: input.saleId,
    sourceRef: input.receiptNumber,
    lines,
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}

export function postRefundOrVoidJournal(
  db: DatabaseSync,
  input: {
    saleId: number;
    receiptNumber: string;
    refundType: 'void' | 'refund';
    refundMethod: string;
    cashCoaAccountId?: number;
    cashAccountName?: string;
    subtotalIdr: number;
    discountIdr: number;
    taxIdr: number;
    serviceChargeIdr: number;
    totalIdr: number;
    restoredHppMilliIdr: number;
    reason: string;
    actor: JournalActor;
    createdAt?: string;
  },
): JournalEntryItem | null {
  const lines: JournalLineInput[] = [];
  const cashCoaId = input.cashCoaAccountId ?? resolveCashAccountForPos(db, input.refundMethod).coaAccountId;
  const cashSuffix = input.cashAccountName ? ` · ${input.cashAccountName}` : '';
  const returnContraId = getAccountIdByCode(db, '4103');
  const taxPayableId = getAccountIdByCode(db, '2102');
  const servicePayableId = getAccountIdByCode(db, '2103');
  const cogsId = getAccountIdByCode(db, '5101');
  const inventoryId = getAccountIdByCode(db, '1201');

  const netSalesReturned = Math.max(0, input.subtotalIdr - Math.min(input.subtotalIdr, Math.max(0, input.discountIdr)));

  if (netSalesReturned > 0) {
    lines.push({
      accountId: returnContraId,
      debitIdr: netSalesReturned,
      creditIdr: 0,
      description: `${input.refundType === 'void' ? 'Void' : 'Refund'} penjualan ${input.receiptNumber}`,
    });
  }
  if (input.taxIdr > 0) {
    lines.push({
      accountId: taxPayableId,
      debitIdr: input.taxIdr,
      creditIdr: 0,
      description: `Pembalikan PB1 ${input.receiptNumber}`,
    });
  }
  if (input.serviceChargeIdr > 0) {
    lines.push({
      accountId: servicePayableId,
      debitIdr: input.serviceChargeIdr,
      creditIdr: 0,
      description: `Pembalikan service charge ${input.receiptNumber}`,
    });
  }
  if (input.totalIdr > 0) {
    lines.push({
      accountId: cashCoaId,
      debitIdr: 0,
      creditIdr: input.totalIdr,
      description: `Pengembalian dana (${input.refundMethod.toUpperCase()}${cashSuffix}) ${input.receiptNumber}`,
    });
  }

  const restoredHppIdr = milliIdrToIdr(input.restoredHppMilliIdr);
  if (restoredHppIdr > 0) {
    lines.push({
      accountId: inventoryId,
      debitIdr: restoredHppIdr,
      creditIdr: 0,
      description: `Pengembalian persediaan ${input.receiptNumber}`,
    });
    lines.push({
      accountId: cogsId,
      debitIdr: 0,
      creditIdr: restoredHppIdr,
      description: `Pembalikan HPP ${input.receiptNumber}`,
    });
  }

  if (lines.length < 2) {
    return null;
  }

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `${input.refundType === 'void' ? 'Void' : 'Refund'} POS ${input.receiptNumber}: ${input.reason}`,
    sourceType: input.refundType === 'void' ? 'pos_void' : 'pos_refund',
    sourceId: input.saleId,
    sourceRef: input.receiptNumber,
    lines,
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}

export function postGoodsReceiptJournal(
  db: DatabaseSync,
  input: {
    receiptId: number;
    receiptNumber: string;
    poNumber: string;
    supplierName: string;
    totalReceivedIdr: number;
    advanceAppliedIdr?: number;
    actor: JournalActor;
    createdAt?: string;
  },
): JournalEntryItem | null {
  const amount = Math.round(input.totalReceivedIdr);
  if (amount <= 0) return null;

  const advanceApplied = Math.max(0, Math.min(amount, Math.round(input.advanceAppliedIdr ?? 0)));
  const payableRemainder = amount - advanceApplied;

  const inventoryId = getAccountIdByCode(db, '1201');
  const lines: JournalLineInput[] = [
    { accountId: inventoryId, debitIdr: amount, creditIdr: 0, description: `Persediaan masuk ${input.receiptNumber}` },
  ];

  if (advanceApplied > 0) {
    const advanceId = getAccountIdByCode(db, '1202');
    lines.push({
      accountId: advanceId,
      debitIdr: 0,
      creditIdr: advanceApplied,
      description: `Reklasifikasi uang muka PO ${input.poNumber}`,
    });
  }
  if (payableRemainder > 0) {
    const apId = getAccountIdByCode(db, '2101');
    lines.push({
      accountId: apId,
      debitIdr: 0,
      creditIdr: payableRemainder,
      description: `Hutang usaha ${input.supplierName} (${input.poNumber})`,
    });
  }

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `Penerimaan barang ${input.receiptNumber} (${input.poNumber} · ${input.supplierName})`,
    sourceType: 'purchase_receipt',
    sourceId: input.receiptId,
    sourceRef: input.receiptNumber,
    lines,
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}

export function postPurchasePaymentJournal(
  db: DatabaseSync,
  input: {
    purchaseId: number;
    poNumber: string;
    supplierName: string;
    paymentAmountIdr: number;
    advanceAmountIdr?: number;
    cashAccountId?: number | null;
    actor: JournalActor;
    createdAt?: string;
    note?: string;
  },
): JournalEntryItem | null {
  const amount = Math.round(input.paymentAmountIdr);
  if (amount <= 0) return null;

  const advanceAmount = Math.max(0, Math.min(amount, Math.round(input.advanceAmountIdr ?? 0)));
  const apSettlementAmount = amount - advanceAmount;

  let creditCoaId: number;
  let cashLabel = 'Kas/Bank';

  if (input.cashAccountId && Number.isInteger(input.cashAccountId) && input.cashAccountId > 0) {
    const ca = db
      .prepare('SELECT coa_account_id, name, is_active FROM cash_accounts WHERE id = ?')
      .get(input.cashAccountId) as { coa_account_id: number; name: string; is_active: number } | undefined;
    if (!ca || ca.is_active !== 1) {
      throw Object.assign(new Error('Akun kas/bank pembayaran PO tidak ditemukan atau nonaktif.'), {
        statusCode: 400,
      });
    }
    creditCoaId = ca.coa_account_id;
    cashLabel = ca.name;
  } else {
    const def = db
      .prepare('SELECT coa_account_id, name FROM cash_accounts WHERE is_default = 1 AND is_active = 1 LIMIT 1')
      .get() as { coa_account_id: number; name: string } | undefined;
    if (def) {
      creditCoaId = def.coa_account_id;
      cashLabel = def.name;
    } else {
      creditCoaId = getAccountIdByCode(db, '1101');
    }
  }

  const lines: JournalLineInput[] = [];
  if (apSettlementAmount > 0) {
    const apId = getAccountIdByCode(db, '2101');
    lines.push({
      accountId: apId,
      debitIdr: apSettlementAmount,
      creditIdr: 0,
      description: `Pelunasan hutang ${input.poNumber}`,
    });
  }
  if (advanceAmount > 0) {
    const advanceId = getAccountIdByCode(db, '1202');
    lines.push({
      accountId: advanceId,
      debitIdr: advanceAmount,
      creditIdr: 0,
      description: `Uang muka / DP pembelian ${input.poNumber}`,
    });
  }
  lines.push({
    accountId: creditCoaId,
    debitIdr: 0,
    creditIdr: amount,
    description: `Pembayaran via ${cashLabel}`,
  });

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `${input.note ?? 'Pembayaran PO'} ${input.poNumber} (${input.supplierName}) via ${cashLabel}`,
    sourceType: 'purchase_payment',
    sourceId: input.purchaseId,
    sourceRef: input.poNumber,
    lines,
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}

export function postInventoryMovementJournal(
  db: DatabaseSync,
  input: {
    movementId: number;
    movementType: 'initial' | 'usage' | 'adjustment_in' | 'adjustment_out';
    ingredientName: string;
    totalCostMilliIdr: number;
    notes: string;
    actor: JournalActor;
    createdAt?: string;
  },
): JournalEntryItem | null {
  const amount = milliIdrToIdr(input.totalCostMilliIdr);
  if (amount <= 0) return null;

  const inventoryId = getAccountIdByCode(db, '1201');
  if (input.movementType === 'initial') {
    const equityId = getAccountIdByCode(db, '3101');
    return postJournalEntry(db, {
      entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
      description: `Modal stok awal "${input.ingredientName}": ${input.notes}`,
      sourceType: 'inventory_initial',
      sourceId: input.movementId,
      sourceRef: 'STOK-AWAL',
      lines: [
        { accountId: inventoryId, debitIdr: amount, creditIdr: 0, description: `Stok awal ${input.ingredientName}` },
        { accountId: equityId, debitIdr: 0, creditIdr: amount, description: `Modal awal persediaan` },
      ],
      actor: input.actor,
      requireActiveAccounts: false,
      createdAt: input.createdAt,
    });
  }

  const varianceId = getAccountIdByCode(db, '5201');
  if (input.movementType === 'adjustment_in') {
    return postJournalEntry(db, {
      entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
      description: `Penyesuaian tambah stok "${input.ingredientName}": ${input.notes}`,
      sourceType: 'inventory_adjustment',
      sourceId: input.movementId,
      sourceRef: 'ADJ-IN',
      lines: [
        { accountId: inventoryId, debitIdr: amount, creditIdr: 0, description: `Penambahan stok ${input.ingredientName}` },
        { accountId: varianceId, debitIdr: 0, creditIdr: amount, description: `Pemulihan selisih stok` },
      ],
      actor: input.actor,
      requireActiveAccounts: false,
      createdAt: input.createdAt,
    });
  }

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `${input.movementType === 'usage' ? 'Pemakaian non-resep' : 'Pengurangan stok'} "${input.ingredientName}": ${input.notes}`,
    sourceType: 'inventory_adjustment',
    sourceId: input.movementId,
    sourceRef: input.movementType === 'usage' ? 'USAGE' : 'ADJ-OUT',
    lines: [
      { accountId: varianceId, debitIdr: amount, creditIdr: 0, description: `Beban pemakaian/selisih ${input.ingredientName}` },
      { accountId: inventoryId, debitIdr: 0, creditIdr: amount, description: `Pengurangan persediaan ${input.ingredientName}` },
    ],
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}

export function postStockOpnameJournal(
  db: DatabaseSync,
  input: {
    opnameId: number;
    opnameNumber: string;
    totalLossIdr: number;
    totalGainIdr: number;
    actor: JournalActor;
    createdAt?: string;
  },
): JournalEntryItem | null {
  const loss = Math.round(input.totalLossIdr);
  const gain = Math.round(input.totalGainIdr);
  if (loss <= 0 && gain <= 0) return null;

  const inventoryId = getAccountIdByCode(db, '1201');
  const varianceId = getAccountIdByCode(db, '5201');
  const lines: JournalLineInput[] = [];

  // Post gross loss and gain separately so equal offsetting shrinkage and surplus remain auditable on 5201
  if (loss > 0) {
    lines.push({
      accountId: varianceId,
      debitIdr: loss,
      creditIdr: 0,
      description: `Beban selisih kurang ${input.opnameNumber}`,
    });
    lines.push({
      accountId: inventoryId,
      debitIdr: 0,
      creditIdr: loss,
      description: `Penyesuaian stok kurang ${input.opnameNumber}`,
    });
  }
  if (gain > 0) {
    lines.push({
      accountId: inventoryId,
      debitIdr: gain,
      creditIdr: 0,
      description: `Surplus stock opname ${input.opnameNumber}`,
    });
    lines.push({
      accountId: varianceId,
      debitIdr: 0,
      creditIdr: gain,
      description: `Koreksi selisih lebih ${input.opnameNumber}`,
    });
  }

  return postJournalEntry(db, {
    entryDate: getJakartaDateIso(input.createdAt ? new Date(input.createdAt) : new Date()),
    description: `Penyesuaian Stock Opname ${input.opnameNumber}`,
    sourceType: 'inventory_opname',
    sourceId: input.opnameId,
    sourceRef: input.opnameNumber,
    lines,
    actor: input.actor,
    requireActiveAccounts: false,
    createdAt: input.createdAt,
  });
}
