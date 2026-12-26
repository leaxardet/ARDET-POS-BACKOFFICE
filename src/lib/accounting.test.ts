import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBalanceSheet,
  buildProductHppBreakdown,
  buildProfitAndLoss,
  buildTrialBalance,
  computeSignedBalance,
  escapeCsvCell,
  getJakartaDateRangeUtcBounds,
  getNormalBalanceForAccountType,
  getPaymentMethodCoaCode,
  getPreferredCashAccountType,
  isCashAccountTypeAllowedForMethod,
  isJournalReversible,
  isValidYmdDate,
  validateBalancedJournalLines,
} from './accounting';

test('validateBalancedJournalLines enforces balanced double-entry integer lines', () => {
  assert.equal(validateBalancedJournalLines([]).ok, false);
  assert.equal(validateBalancedJournalLines([{ accountId: 1, debitIdr: 1000, creditIdr: 0 }]).ok, false);
  assert.equal(
    validateBalancedJournalLines([
      { accountId: 1, debitIdr: 5000, creditIdr: 5000 },
      { accountId: 2, debitIdr: 0, creditIdr: 5000 },
    ]).ok,
    false,
  );
  assert.equal(
    validateBalancedJournalLines([
      { accountId: 1, debitIdr: 10000, creditIdr: 0 },
      { accountId: 2, debitIdr: 0, creditIdr: 9500 },
    ]).ok,
    false,
  );
  assert.equal(
    validateBalancedJournalLines([
      { accountId: 1, debitIdr: 1000.5, creditIdr: 0 },
      { accountId: 2, debitIdr: 0, creditIdr: 1000.5 },
    ]).ok,
    false,
  );

  const ok = validateBalancedJournalLines([
    { accountId: 1, debitIdr: 22000, creditIdr: 0, description: 'Kas' },
    { accountId: 2, debitIdr: 0, creditIdr: 20000, description: 'Penjualan' },
    { accountId: 3, debitIdr: 0, creditIdr: 2000, description: 'PB1' },
  ]);
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.totalDebitIdr, 22000);
    assert.equal(ok.totalCreditIdr, 22000);
    assert.equal(ok.normalizedLines.length, 3);
  }
});

test('Trial balance, P&L, and Balance Sheet remain mathematically balanced with contra-revenue', () => {
  const aggregates = [
    { accountId: 1, code: '1101', name: 'Kas Tunai', accountType: 'asset' as const, normalBalance: 'debit' as const, totalDebitIdr: 150000, totalCreditIdr: 25000 },
    { accountId: 2, code: '1201', name: 'Persediaan', accountType: 'asset' as const, normalBalance: 'debit' as const, totalDebitIdr: 100000, totalCreditIdr: 40000 },
    { accountId: 3, code: '2101', name: 'Hutang Usaha', accountType: 'liability' as const, normalBalance: 'credit' as const, totalDebitIdr: 10000, totalCreditIdr: 100000 },
    { accountId: 4, code: '3101', name: 'Modal Pemilik', accountType: 'equity' as const, normalBalance: 'credit' as const, totalDebitIdr: 0, totalCreditIdr: 50000 },
    { accountId: 5, code: '4101', name: 'Penjualan', accountType: 'revenue' as const, normalBalance: 'credit' as const, totalDebitIdr: 0, totalCreditIdr: 120000 },
    { accountId: 6, code: '4102', name: 'Diskon Penjualan', accountType: 'revenue' as const, normalBalance: 'debit' as const, totalDebitIdr: 10000, totalCreditIdr: 0 },
    { accountId: 7, code: '4103', name: 'Retur & Void', accountType: 'revenue' as const, normalBalance: 'debit' as const, totalDebitIdr: 10000, totalCreditIdr: 0 },
    { accountId: 8, code: '5101', name: 'HPP Bahan Baku', accountType: 'cogs' as const, normalBalance: 'debit' as const, totalDebitIdr: 40000, totalCreditIdr: 0 },
    { accountId: 9, code: '6101', name: 'Beban Operasional', accountType: 'expense' as const, normalBalance: 'debit' as const, totalDebitIdr: 15000, totalCreditIdr: 0 },
  ];

  const tb = buildTrialBalance('2026-12-01', '2026-12-31', aggregates);
  assert.equal(tb.isBalanced, true);
  assert.equal(tb.totalDebitIdr, tb.totalCreditIdr);
  assert.equal(tb.totalEndingDebitIdr, tb.totalEndingCreditIdr);

  const pnl = buildProfitAndLoss('2026-12-01', '2026-12-31', aggregates);
  assert.equal(pnl.grossRevenueIdr, 120000);
  assert.equal(pnl.contraRevenueIdr, 20000);
  assert.equal(pnl.netRevenueIdr, 100000);
  assert.equal(pnl.totalCogsIdr, 40000);
  assert.equal(pnl.grossProfitIdr, 60000);
  assert.equal(pnl.grossMarginPercent, 60);
  assert.equal(pnl.totalExpensesIdr, 15000);
  assert.equal(pnl.netProfitIdr, 45000);
  assert.equal(pnl.netMarginPercent, 45);

  const bs = buildBalanceSheet('2026-12-31', aggregates);
  assert.equal(bs.totalAssetsIdr, 125000 + 60000); // 185000
  assert.equal(bs.totalLiabilitiesIdr, 90000);
  assert.equal(bs.currentEarningsIdr, 45000);
  assert.equal(bs.totalEquityIdr, 95000); // 50000 modal + 45000 earnings
  assert.equal(bs.isBalanced, true);
  assert.equal(bs.totalAssetsIdr, bs.totalLiabilitiesAndEquityIdr);
});

test('buildProductHppBreakdown computes milli-IDR precision and detects zero-cost ingredients', () => {
  const result = buildProductHppBreakdown({
    sellingPriceIdr: 25000,
    items: [
      {
        ingredientId: 1,
        ingredientSku: 'BHN-KOPI',
        ingredientName: 'Biji Kopi',
        baseUnitCode: 'g',
        quantityInBaseUnit: 18,
        avgCostMilliIdr: 250000, // Rp250/g
      },
      {
        ingredientId: 2,
        ingredientSku: 'BHN-SUSU',
        ingredientName: 'Susu Segar',
        baseUnitCode: 'ml',
        quantityInBaseUnit: 150,
        avgCostMilliIdr: 25000, // Rp25/ml
      },
    ],
  });

  assert.equal(result.hppIdr, 8250);
  assert.equal(result.grossProfitIdr, 16750);
  assert.equal(result.marginPercent, 67);
  assert.equal(result.hasZeroCostIngredient, false);

  const zeroRes = buildProductHppBreakdown({
    sellingPriceIdr: 15000,
    items: [
      {
        ingredientId: 3,
        ingredientSku: 'BHN-AIR',
        ingredientName: 'Air Mineral',
        baseUnitCode: 'ml',
        quantityInBaseUnit: 100,
        avgCostMilliIdr: 0,
      },
    ],
  });
  assert.equal(zeroRes.hasZeroCostIngredient, true);
});

test('Helper utilities handle dates, payment COA mapping, normal balances, and CSV escaping', () => {
  assert.equal(getNormalBalanceForAccountType('asset'), 'debit');
  assert.equal(getNormalBalanceForAccountType('cogs'), 'debit');
  assert.equal(getNormalBalanceForAccountType('liability'), 'credit');
  assert.equal(computeSignedBalance('debit', 500, 200), 300);
  assert.equal(computeSignedBalance('credit', 200, 500), 300);
  assert.equal(getPaymentMethodCoaCode('cash'), '1101');
  assert.equal(getPaymentMethodCoaCode('transfer'), '1102');
  assert.equal(getPaymentMethodCoaCode('qris'), '1103');
  assert.equal(getPreferredCashAccountType('cash'), 'cash');
  assert.equal(getPreferredCashAccountType('transfer'), 'bank');
  assert.equal(getPreferredCashAccountType('card'), 'bank');
  assert.equal(getPreferredCashAccountType('qris'), 'ewallet');
  assert.equal(getPreferredCashAccountType('other'), 'ewallet');
  assert.equal(isCashAccountTypeAllowedForMethod('cash', 'cash'), true);
  assert.equal(isCashAccountTypeAllowedForMethod('cash', 'bank'), false);
  assert.equal(isCashAccountTypeAllowedForMethod('cash', 'ewallet'), false);
  assert.equal(isCashAccountTypeAllowedForMethod('transfer', 'bank'), true);
  assert.equal(isCashAccountTypeAllowedForMethod('transfer', 'ewallet'), true);
  assert.equal(isCashAccountTypeAllowedForMethod('transfer', 'cash'), false);
  assert.equal(isCashAccountTypeAllowedForMethod('qris', 'ewallet'), true);
  assert.equal(isCashAccountTypeAllowedForMethod('qris', 'bank'), true);
  assert.equal(isCashAccountTypeAllowedForMethod('qris', 'cash'), false);
  assert.equal(isValidYmdDate('2026-12-18'), true);
  assert.equal(isValidYmdDate('2026-02-31'), false);
  assert.equal(isValidYmdDate('2026-04-31'), false);
  assert.equal(isValidYmdDate('2024-02-29'), true);
  assert.equal(isValidYmdDate('2026-02-29'), false);
  assert.equal(isValidYmdDate('18-12-2026'), false);
  assert.equal(isJournalReversible('manual'), true);
  assert.equal(isJournalReversible('expense'), true);
  assert.equal(isJournalReversible('income'), true);
  assert.equal(isJournalReversible('cash_transfer'), true);
  assert.equal(isJournalReversible('pos_sale'), false);
  assert.equal(isJournalReversible('pos_refund'), false);
  assert.equal(isJournalReversible('purchase_receipt'), false);
  assert.equal(isJournalReversible('purchase_payment'), false);
  assert.equal(isJournalReversible('inventory_opname'), false);
  assert.equal(isJournalReversible('reversal'), false);
  const bounds = getJakartaDateRangeUtcBounds('2026-12-18', '2026-12-18');
  assert.equal(bounds.startUtcIso, '2026-12-17T17:00:00.000Z');
  assert.equal(bounds.endUtcIso, '2026-12-18T17:00:00.000Z');
  assert.equal(escapeCsvCell('Kopi, "Susu"'), '"Kopi, ""Susu"""');
});
