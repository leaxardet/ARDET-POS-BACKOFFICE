import { computeGrossMargin, computeLineCostMilliIdr, milliIdrToIdr } from './masterData.ts';
import type {
  AccountType,
  BalanceSheetReport,
  CashAccountType,
  FinancialLineSummary,
  HppIngredientBreakdown,
  JournalSourceType,
  NormalBalance,
  ProfitLossReport,
  TrialBalanceReport,
  TrialBalanceRow,
} from '../types/financial.ts';

export interface JournalLineInput {
  accountId: number;
  debitIdr: number;
  creditIdr: number;
  description?: string;
}

export interface AccountBalanceAggregate {
  accountId: number;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  totalDebitIdr: number;
  totalCreditIdr: number;
}

export function getNormalBalanceForAccountType(type: AccountType): NormalBalance {
  if (type === 'asset' || type === 'cogs' || type === 'expense') {
    return 'debit';
  }
  return 'credit';
}

export function isValidYmdDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const REVERSIBLE_MANUAL_SOURCES = new Set<JournalSourceType>([
  'manual',
  'expense',
  'income',
  'cash_transfer',
]);

export function isJournalReversible(sourceType: JournalSourceType): boolean {
  return REVERSIBLE_MANUAL_SOURCES.has(sourceType);
}

/**
 * Computes signed balance according to account normal balance.
 * Debit-normal accounts: debit - credit.
 * Credit-normal accounts: credit - debit.
 */
export function computeSignedBalance(
  normalBalance: NormalBalance,
  debitIdr: number,
  creditIdr: number,
): number {
  return normalBalance === 'debit' ? Math.round(debitIdr - creditIdr) : Math.round(creditIdr - debitIdr);
}

export function validateBalancedJournalLines(
  lines: readonly JournalLineInput[],
):
  | {
      ok: true;
      totalDebitIdr: number;
      totalCreditIdr: number;
      normalizedLines: Array<{
        accountId: number;
        debitIdr: number;
        creditIdr: number;
        description: string;
      }>;
    }
  | { ok: false; error: string } {
  if (!Array.isArray(lines) || lines.length < 2) {
    return { ok: false, error: 'Jurnal double-entry wajib memiliki minimal 2 baris akun (debit & kredit).' };
  }

  let totalDebitIdr = 0;
  let totalCreditIdr = 0;
  const normalizedLines: Array<{
    accountId: number;
    debitIdr: number;
    creditIdr: number;
    description: string;
  }> = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const accountId = Number(raw?.accountId);
    const debitIdr = Number(raw?.debitIdr ?? 0);
    const creditIdr = Number(raw?.creditIdr ?? 0);
    const description = typeof raw?.description === 'string' ? raw.description.trim().slice(0, 240) : '';

    if (!Number.isInteger(accountId) || accountId <= 0) {
      return { ok: false, error: `Baris #${i + 1}: Pilih akun Chart of Accounts yang valid.` };
    }
    if (!Number.isInteger(debitIdr) || debitIdr < 0 || !Number.isInteger(creditIdr) || creditIdr < 0) {
      return { ok: false, error: `Baris #${i + 1}: Nominal debit dan kredit harus bilangan bulat non-negatif.` };
    }
    if ((debitIdr > 0 && creditIdr > 0) || (debitIdr === 0 && creditIdr === 0)) {
      return {
        ok: false,
        error: `Baris #${i + 1}: Isi tepat salah satu kolom (debit ATAU kredit > 0).`,
      };
    }

    totalDebitIdr += debitIdr;
    totalCreditIdr += creditIdr;
    normalizedLines.push({ accountId, debitIdr, creditIdr, description });
  }

  if (totalDebitIdr <= 0 || totalCreditIdr <= 0) {
    return { ok: false, error: 'Total nominal jurnal harus lebih dari Rp0.' };
  }

  if (totalDebitIdr !== totalCreditIdr) {
    const diff = Math.abs(totalDebitIdr - totalCreditIdr);
    return {
      ok: false,
      error: `Jurnal tidak seimbang: Total Debit Rp${totalDebitIdr.toLocaleString('id-ID')} ≠ Total Kredit Rp${totalCreditIdr.toLocaleString('id-ID')} (selisih Rp${diff.toLocaleString('id-ID')}).`,
    };
  }

  return {
    ok: true,
    totalDebitIdr,
    totalCreditIdr,
    normalizedLines,
  };
}

export function buildTrialBalance(
  startDate: string,
  endDate: string,
  aggregates: readonly AccountBalanceAggregate[],
): TrialBalanceReport {
  let totalDebitIdr = 0;
  let totalCreditIdr = 0;
  let totalEndingDebitIdr = 0;
  let totalEndingCreditIdr = 0;

  const rows: TrialBalanceRow[] = aggregates.map((acc) => {
    const d = Math.round(acc.totalDebitIdr);
    const c = Math.round(acc.totalCreditIdr);
    const netDebit = d - c;
    const endingDebitIdr = netDebit > 0 ? netDebit : 0;
    const endingCreditIdr = netDebit < 0 ? Math.abs(netDebit) : 0;

    totalDebitIdr += d;
    totalCreditIdr += c;
    totalEndingDebitIdr += endingDebitIdr;
    totalEndingCreditIdr += endingCreditIdr;

    return {
      accountId: acc.accountId,
      code: acc.code,
      name: acc.name,
      accountType: acc.accountType,
      normalBalance: acc.normalBalance,
      totalDebitIdr: d,
      totalCreditIdr: c,
      endingDebitIdr,
      endingCreditIdr,
    };
  });

  return {
    startDate,
    endDate,
    rows,
    totalDebitIdr,
    totalCreditIdr,
    totalEndingDebitIdr,
    totalEndingCreditIdr,
    isBalanced: totalDebitIdr === totalCreditIdr && totalEndingDebitIdr === totalEndingCreditIdr,
  };
}

export function buildProfitAndLoss(
  startDate: string,
  endDate: string,
  aggregates: readonly AccountBalanceAggregate[],
): ProfitLossReport {
  const revenueLines: FinancialLineSummary[] = [];
  const contraRevenueLines: FinancialLineSummary[] = [];
  const cogsLines: FinancialLineSummary[] = [];
  const expenseLines: FinancialLineSummary[] = [];

  for (const acc of aggregates) {
    if (acc.accountType === 'revenue') {
      if (acc.normalBalance === 'credit') {
        const amountIdr = computeSignedBalance('credit', acc.totalDebitIdr, acc.totalCreditIdr);
        revenueLines.push({
          accountId: acc.accountId,
          code: acc.code,
          name: acc.name,
          accountType: acc.accountType,
          normalBalance: acc.normalBalance,
          amountIdr,
        });
      } else {
        const amountIdr = computeSignedBalance('debit', acc.totalDebitIdr, acc.totalCreditIdr);
        contraRevenueLines.push({
          accountId: acc.accountId,
          code: acc.code,
          name: acc.name,
          accountType: acc.accountType,
          normalBalance: acc.normalBalance,
          amountIdr,
        });
      }
    } else if (acc.accountType === 'cogs') {
      cogsLines.push({
        accountId: acc.accountId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        amountIdr: computeSignedBalance('debit', acc.totalDebitIdr, acc.totalCreditIdr),
      });
    } else if (acc.accountType === 'expense') {
      expenseLines.push({
        accountId: acc.accountId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        amountIdr: computeSignedBalance('debit', acc.totalDebitIdr, acc.totalCreditIdr),
      });
    }
  }

  const grossRevenueIdr = revenueLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const contraRevenueIdr = contraRevenueLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const netRevenueIdr = grossRevenueIdr - contraRevenueIdr;
  const totalCogsIdr = cogsLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const grossProfitIdr = netRevenueIdr - totalCogsIdr;
  const totalExpensesIdr = expenseLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const netProfitIdr = grossProfitIdr - totalExpensesIdr;

  const grossMarginPercent =
    netRevenueIdr > 0 ? Math.round((grossProfitIdr / netRevenueIdr) * 10000) / 100 : 0;
  const netMarginPercent =
    netRevenueIdr > 0 ? Math.round((netProfitIdr / netRevenueIdr) * 10000) / 100 : 0;

  return {
    startDate,
    endDate,
    revenueLines,
    contraRevenueLines,
    cogsLines,
    expenseLines,
    grossRevenueIdr,
    contraRevenueIdr,
    netRevenueIdr,
    totalCogsIdr,
    grossProfitIdr,
    grossMarginPercent,
    totalExpensesIdr,
    netProfitIdr,
    netMarginPercent,
  };
}

export function buildBalanceSheet(
  asOfDate: string,
  aggregates: readonly AccountBalanceAggregate[],
): BalanceSheetReport {
  const assetLines: FinancialLineSummary[] = [];
  const liabilityLines: FinancialLineSummary[] = [];
  const equityLines: FinancialLineSummary[] = [];

  for (const acc of aggregates) {
    if (acc.accountType === 'asset') {
      assetLines.push({
        accountId: acc.accountId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        amountIdr: computeSignedBalance(acc.normalBalance, acc.totalDebitIdr, acc.totalCreditIdr),
      });
    } else if (acc.accountType === 'liability') {
      liabilityLines.push({
        accountId: acc.accountId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        amountIdr: computeSignedBalance(acc.normalBalance, acc.totalDebitIdr, acc.totalCreditIdr),
      });
    } else if (acc.accountType === 'equity') {
      equityLines.push({
        accountId: acc.accountId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        amountIdr: computeSignedBalance(acc.normalBalance, acc.totalDebitIdr, acc.totalCreditIdr),
      });
    }
  }

  const pnl = buildProfitAndLoss('1970-01-01', asOfDate, aggregates);
  const currentEarningsIdr = pnl.netProfitIdr;

  const totalAssetsIdr = assetLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const totalLiabilitiesIdr = liabilityLines.reduce((sum, r) => sum + r.amountIdr, 0);
  const totalEquityIdr = equityLines.reduce((sum, r) => sum + r.amountIdr, 0) + currentEarningsIdr;
  const totalLiabilitiesAndEquityIdr = totalLiabilitiesIdr + totalEquityIdr;

  return {
    asOfDate,
    assetLines,
    liabilityLines,
    equityLines,
    currentEarningsIdr,
    totalAssetsIdr,
    totalLiabilitiesIdr,
    totalEquityIdr,
    totalLiabilitiesAndEquityIdr,
    isBalanced: totalAssetsIdr === totalLiabilitiesAndEquityIdr,
  };
}

export function buildProductHppBreakdown(input: {
  sellingPriceIdr: number;
  items: Array<{
    ingredientId: number;
    ingredientSku: string;
    ingredientName: string;
    baseUnitCode: string;
    quantityInBaseUnit: number;
    avgCostMilliIdr: number;
  }>;
}): {
  hppMilliIdr: number;
  hppIdr: number;
  grossProfitIdr: number;
  marginPercent: number;
  hasZeroCostIngredient: boolean;
  ingredients: HppIngredientBreakdown[];
} {
  let hppMilliIdr = 0;
  let hasZeroCostIngredient = false;

  const ingredients: HppIngredientBreakdown[] = input.items.map((it) => {
    const lineCostMilliIdr = computeLineCostMilliIdr(it.quantityInBaseUnit, it.avgCostMilliIdr);
    if (it.avgCostMilliIdr <= 0) {
      hasZeroCostIngredient = true;
    }
    hppMilliIdr += lineCostMilliIdr;
    return {
      ingredientId: it.ingredientId,
      ingredientSku: it.ingredientSku,
      ingredientName: it.ingredientName,
      baseUnitCode: it.baseUnitCode,
      quantityInBaseUnit: it.quantityInBaseUnit,
      avgCostMilliIdr: it.avgCostMilliIdr,
      lineCostMilliIdr,
      lineCostIdr: milliIdrToIdr(lineCostMilliIdr),
    };
  });

  const hppIdr = milliIdrToIdr(hppMilliIdr);
  const { grossProfitIdr, marginPercent } = computeGrossMargin(input.sellingPriceIdr, hppIdr);

  return {
    hppMilliIdr,
    hppIdr,
    grossProfitIdr,
    marginPercent,
    hasZeroCostIngredient,
    ingredients,
  };
}

export function getJakartaDateRangeUtcBounds(
  startDateYmd: string,
  endDateYmd: string,
): { startUtcIso: string; endUtcIso: string } {
  const startMs = Date.parse(`${startDateYmd}T00:00:00+07:00`);
  const endMs = Date.parse(`${endDateYmd}T00:00:00+07:00`) + 24 * 60 * 60 * 1000;
  return {
    startUtcIso: new Date(startMs).toISOString(),
    endUtcIso: new Date(endMs).toISOString(),
  };
}

export function getPaymentMethodCoaCode(method: string): string {
  if (method === 'cash') return '1101';
  if (method === 'transfer' || method === 'card') return '1102';
  return '1103'; // qris, other -> e-wallet settlement
}

export function getPreferredCashAccountType(method: string): CashAccountType {
  if (method === 'cash') return 'cash';
  if (method === 'transfer' || method === 'card') return 'bank';
  return 'ewallet';
}

export function isCashAccountTypeAllowedForMethod(method: string, accountType: CashAccountType): boolean {
  if (method === 'cash') {
    return accountType === 'cash';
  }
  return accountType === 'bank' || accountType === 'ewallet';
}

export const JOURNAL_SOURCE_LABELS: Record<string, string> = {
  manual: 'Jurnal Manual',
  reversal: 'Jurnal Pembalik',
  pos_sale: 'Penjualan POS',
  pos_refund: 'Refund POS',
  pos_void: 'Void POS',
  purchase_receipt: 'Penerimaan PO',
  purchase_payment: 'Pembayaran PO',
  inventory_initial: 'Stok Awal Bahan',
  inventory_adjustment: 'Penyesuaian Stok',
  inventory_opname: 'Stock Opname',
  cash_transfer: 'Transfer Kas/Bank',
  expense: 'Beban Operasional',
  income: 'Pendapatan Lain',
};

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: 'Aset',
  liability: 'Liabilitas',
  equity: 'Ekuitas',
  revenue: 'Pendapatan',
  cogs: 'HPP',
  expense: 'Beban',
};

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
