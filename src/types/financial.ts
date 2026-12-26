export type AccountType = 'asset' | 'liability' | 'equity' | 'revenue' | 'cogs' | 'expense';
export type NormalBalance = 'debit' | 'credit';
export type CashAccountType = 'cash' | 'bank' | 'ewallet';

export type JournalSourceType =
  | 'manual'
  | 'reversal'
  | 'pos_sale'
  | 'pos_refund'
  | 'pos_void'
  | 'purchase_receipt'
  | 'purchase_payment'
  | 'inventory_initial'
  | 'inventory_adjustment'
  | 'inventory_opname'
  | 'cash_transfer'
  | 'expense'
  | 'income';

export type JournalStatus = 'posted' | 'reversed';

export interface AccountItem {
  id: number;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  parentId: number | null;
  isSystem: boolean;
  isActive: boolean;
  description: string;
  balanceIdr: number;
  debitTotalIdr: number;
  creditTotalIdr: number;
  createdAt: string;
  updatedAt: string;
}

export interface CashAccountItem {
  id: number;
  code: string;
  name: string;
  accountType: CashAccountType;
  coaAccountId: number;
  coaCode: string;
  coaName: string;
  accountNumber: string;
  bankName: string;
  isDefault: boolean;
  isActive: boolean;
  balanceIdr: number;
  createdAt: string;
  updatedAt: string;
}

export interface JournalLineItem {
  id: number;
  journalId: number;
  accountId: number;
  accountCode: string;
  accountName: string;
  accountType: AccountType;
  debitIdr: number;
  creditIdr: number;
  description: string;
}

export interface JournalEntryItem {
  id: number;
  journalNumber: string;
  entryDate: string;
  description: string;
  sourceType: JournalSourceType;
  sourceId: string | null;
  sourceRef: string;
  status: JournalStatus;
  reversedByJournalId: number | null;
  reversesJournalId: number | null;
  totalDebitIdr: number;
  totalCreditIdr: number;
  createdByName: string;
  createdAt: string;
  lines: JournalLineItem[];
}

export interface HppIngredientBreakdown {
  ingredientId: number;
  ingredientSku: string;
  ingredientName: string;
  baseUnitCode: string;
  quantityInBaseUnit: number;
  avgCostMilliIdr: number;
  lineCostMilliIdr: number;
  lineCostIdr: number;
}

export interface HppProductOverviewItem {
  key: string;
  productId: number;
  productSku: string;
  productName: string;
  categoryName: string;
  variantId: number | null;
  variantName: string | null;
  effectiveSku: string;
  sellingPriceIdr: number;
  recipeId: number | null;
  recipeVersionId: number | null;
  recipeVersionNumber: number | null;
  hasActiveRecipe: boolean;
  hasZeroCostIngredient: boolean;
  hppMilliIdr: number;
  hppIdr: number;
  grossProfitIdr: number;
  marginPercent: number;
  ingredients: HppIngredientBreakdown[];
  lastSnapshotAt: string | null;
  lastSnapshotHppIdr: number | null;
}

export interface HppSnapshotItem {
  id: number;
  snapshotCode: string;
  productId: number;
  variantId: number | null;
  productName: string;
  variantName: string | null;
  recipeVersionId: number | null;
  recipeVersionNumber: number | null;
  sellingPriceIdr: number;
  hppMilliIdr: number;
  hppIdr: number;
  grossProfitIdr: number;
  marginPercent: number;
  items: HppIngredientBreakdown[];
  notes: string;
  createdByName: string;
  createdAt: string;
}

export interface GeneralLedgerEntry {
  journalId: number;
  journalNumber: string;
  entryDate: string;
  sourceType: JournalSourceType;
  sourceRef: string;
  description: string;
  debitIdr: number;
  creditIdr: number;
  runningBalanceIdr: number;
  createdAt: string;
}

export interface GeneralLedgerReport {
  startDate: string;
  endDate: string;
  account: {
    id: number;
    code: string;
    name: string;
    accountType: AccountType;
    normalBalance: NormalBalance;
  };
  openingBalanceIdr: number;
  totalDebitIdr: number;
  totalCreditIdr: number;
  closingBalanceIdr: number;
  entries: GeneralLedgerEntry[];
}

export interface TrialBalanceRow {
  accountId: number;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  totalDebitIdr: number;
  totalCreditIdr: number;
  endingDebitIdr: number;
  endingCreditIdr: number;
}

export interface TrialBalanceReport {
  startDate: string;
  endDate: string;
  rows: TrialBalanceRow[];
  totalDebitIdr: number;
  totalCreditIdr: number;
  totalEndingDebitIdr: number;
  totalEndingCreditIdr: number;
  isBalanced: boolean;
}

export interface FinancialLineSummary {
  accountId: number;
  code: string;
  name: string;
  accountType: AccountType;
  normalBalance: NormalBalance;
  amountIdr: number;
}

export interface ProfitLossReport {
  startDate: string;
  endDate: string;
  revenueLines: FinancialLineSummary[];
  contraRevenueLines: FinancialLineSummary[];
  cogsLines: FinancialLineSummary[];
  expenseLines: FinancialLineSummary[];
  grossRevenueIdr: number;
  contraRevenueIdr: number;
  netRevenueIdr: number;
  totalCogsIdr: number;
  grossProfitIdr: number;
  grossMarginPercent: number;
  totalExpensesIdr: number;
  netProfitIdr: number;
  netMarginPercent: number;
}

export interface BalanceSheetReport {
  asOfDate: string;
  assetLines: FinancialLineSummary[];
  liabilityLines: FinancialLineSummary[];
  equityLines: FinancialLineSummary[];
  currentEarningsIdr: number;
  totalAssetsIdr: number;
  totalLiabilitiesIdr: number;
  totalEquityIdr: number;
  totalLiabilitiesAndEquityIdr: number;
  isBalanced: boolean;
}

export interface CashFlowReport {
  startDate: string;
  endDate: string;
  accounts: Array<{
    cashAccountId: number;
    code: string;
    name: string;
    accountType: CashAccountType;
    coaCode: string;
    openingBalanceIdr: number;
    inflowIdr: number;
    outflowIdr: number;
    netChangeIdr: number;
    closingBalanceIdr: number;
  }>;
  totalOpeningIdr: number;
  totalInflowIdr: number;
  totalOutflowIdr: number;
  totalNetChangeIdr: number;
  totalClosingIdr: number;
}

export interface SalesSummaryReport {
  startDate: string;
  endDate: string;
  isPersonalScope: boolean;
  totals: {
    completedCount: number;
    voidedCount: number;
    refundedCount: number;
    grossSubtotalIdr: number;
    discountIdr: number;
    taxIdr: number;
    serviceChargeIdr: number;
    returnsIdr: number;
    netSalesIdr: number;
    grossReceiptsIdr: number;
    totalHppIdr: number | null;
    grossProfitIdr: number | null;
  };
  byPaymentMethod: Array<{ method: string; txCount: number; totalIdr: number }>;
  topProducts: Array<{
    productId: number;
    productName: string;
    variantName: string | null;
    qtySold: number;
    revenueIdr: number;
  }>;
  dailyTrend: Array<{
    dateYmd: string;
    txCount: number;
    revenueIdr: number;
  }>;
  shifts: Array<{
    id: number;
    sessionCode: string;
    userName: string;
    status: string;
    openingCashIdr: number;
    expectedCashIdr: number | null;
    actualCashIdr: number | null;
    discrepancyIdr: number | null;
    openedAt: string;
    closedAt: string | null;
  }>;
}

export interface InventorySummaryReport {
  startDate: string;
  endDate: string;
  canViewCost: boolean;
  totals: {
    activeIngredients: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalValuationIdr: number | null;
    movementCountInRange: number;
  };
  items: Array<{
    id: number;
    sku: string;
    name: string;
    category: string;
    baseUnitCode: string;
    currentStock: number;
    minimumStock: number;
    isLowStock: boolean;
    avgCostMilliIdr: number | null;
    stockValueIdr: number | null;
  }>;
  movementsByType: Array<{
    movementType: string;
    count: number;
    totalInBase: number;
    totalOutBase: number;
    totalCostIdr: number | null;
  }>;
}

export interface PurchasingSummaryReport {
  startDate: string;
  endDate: string;
  totals: {
    poCount: number;
    totalPoValueIdr: number;
    totalPaidIdr: number;
    totalOutstandingPayableIdr: number;
    totalAdvancePaidIdr: number;
    totalCommittedUnreceivedIdr: number;
    receiptCount: number;
    totalReceivedValueIdr: number;
  };
  bySupplier: Array<{
    supplierId: number;
    supplierCode: string;
    supplierName: string;
    poCount: number;
    totalOrderedIdr: number;
    totalPaidIdr: number;
    outstandingIdr: number;
  }>;
  openPayables: Array<{
    id: number;
    poNumber: string;
    supplierName: string;
    status: string;
    paymentStatus: string;
    totalIdr: number;
    receivedTotalIdr: number;
    paidAmountIdr: number;
    outstandingIdr: number;
    createdAt: string;
  }>;
}
