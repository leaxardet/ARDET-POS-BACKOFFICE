export type AnalyticsPreset = 'today' | '7d' | '30d' | 'this_month' | 'last_month' | 'custom';

export interface AnalyticsPeriod {
  preset: AnalyticsPreset;
  startDate: string;
  endDate: string;
  previousStartDate: string;
  previousEndDate: string;
  dayCount: number;
}

export interface AnalyticsScope {
  roleLabel: string;
  isPersonalSalesScope: boolean;
  canViewSales: boolean;
  canViewOutletSales: boolean;
  canViewProfit: boolean;
  canViewFinancial: boolean;
  canViewInventory: boolean;
  canViewCost: boolean;
  canViewPurchasing: boolean;
}

export interface SalesDailyPoint {
  dateYmd: string;
  netSalesIdr: number;
  grossReceiptsIdr: number;
  txCount: number;
  returnsIdr: number;
  hppIdr: number | null;
  grossProfitIdr: number | null;
}

export interface SalesHourlyPoint {
  hour: number;
  label: string;
  txCount: number;
  netSalesIdr: number;
}

export interface PaymentMethodShare {
  method: string;
  txCount: number;
  totalIdr: number;
  sharePct: number;
}

export interface CategorySalesRow {
  categoryName: string;
  qtySold: number;
  revenueIdr: number;
  sharePct: number;
}

export interface TopProductRow {
  productId: number;
  productName: string;
  variantName: string | null;
  qtySold: number;
  revenueIdr: number;
  sharePct: number;
}

export interface ActiveShiftSummary {
  openCount: number;
  latestShiftCode: string | null;
  latestShiftUser: string | null;
  latestShiftStatus: string | null;
  latestOpenedAt: string | null;
  latestOpeningCashIdr: number | null;
  latestExpectedCashIdr: number | null;
  latestDiscrepancyIdr: number | null;
}

export interface SalesAnalyticsSection {
  totals: {
    netSalesIdr: number;
    prevNetSalesIdr: number;
    netSalesDeltaPct: number | null;
    grossReceiptsIdr: number;
    returnsIdr: number;
    discountIdr: number;
    taxIdr: number;
    serviceChargeIdr: number;
    completedCount: number;
    prevCompletedCount: number;
    completedDeltaPct: number | null;
    voidedCount: number;
    refundedCount: number;
    avgOrderValueIdr: number;
    totalHppIdr: number | null;
    grossProfitIdr: number | null;
    prevGrossProfitIdr: number | null;
    grossProfitDeltaPct: number | null;
    grossMarginPct: number | null;
  };
  dailySeries: SalesDailyPoint[];
  hourlySeries: SalesHourlyPoint[];
  byPaymentMethod: PaymentMethodShare[];
  byCategory: CategorySalesRow[];
  topProducts: TopProductRow[];
  shiftSummary: ActiveShiftSummary;
}

export interface LowStockItemRow {
  id: number;
  sku: string;
  name: string;
  category: string;
  baseUnitCode: string;
  currentStock: number;
  minimumStock: number;
  isOutOfStock: boolean;
  shortageQty: number;
}

export interface InventoryDailyMovementPoint {
  dateYmd: string;
  inCount: number;
  outCount: number;
  saleDeductionCount: number;
}

export interface MovementTypeRow {
  movementType: string;
  count: number;
  totalInBase: number;
  totalOutBase: number;
  totalCostIdr: number | null;
}

export interface TopConsumedIngredientRow {
  ingredientId: number;
  sku: string;
  name: string;
  baseUnitCode: string;
  consumedQtyBase: number;
  totalCostIdr: number | null;
  usageCount: number;
}

export interface InventoryAnalyticsSection {
  totals: {
    activeIngredients: number;
    lowStockCount: number;
    outOfStockCount: number;
    totalValuationIdr: number | null;
    movementCountInRange: number;
    opnameCountInRange: number;
  };
  lowStockItems: LowStockItemRow[];
  dailyMovementSeries: InventoryDailyMovementPoint[];
  movementsByType: MovementTypeRow[];
  topConsumedIngredients: TopConsumedIngredientRow[];
}

export interface SupplierSpendRow {
  supplierId: number;
  supplierCode: string;
  supplierName: string;
  poCount: number;
  totalOrderedIdr: number;
  totalPaidIdr: number;
  sharePct: number;
}

export interface PurchasingAnalyticsSection {
  totals: {
    poCount: number;
    totalPoValueIdr: number;
    totalReceivedValueIdr: number;
    totalPaidIdr: number;
    totalOutstandingPayableIdr: number;
    totalAdvancePaidIdr: number;
    pendingPoCount: number;
  };
  bySupplier: SupplierSpendRow[];
}

export interface FinancialDailyPoint {
  dateYmd: string;
  revenueIdr: number;
  cogsIdr: number;
  expenseIdr: number;
  netProfitIdr: number;
}

export interface ExpenseAccountRow {
  accountId: number;
  code: string;
  name: string;
  amountIdr: number;
  sharePct: number;
}

export interface CashBalanceRow {
  cashAccountId: number;
  code: string;
  name: string;
  accountType: string;
  coaCode: string;
  balanceIdr: number;
  sharePct: number;
}

export interface FinancialAnalyticsSection {
  totals: {
    netRevenueIdr: number;
    prevNetRevenueIdr: number;
    revenueDeltaPct: number | null;
    totalCogsIdr: number;
    grossProfitIdr: number;
    grossMarginPct: number | null;
    totalExpensesIdr: number;
    netProfitIdr: number;
    prevNetProfitIdr: number;
    netProfitDeltaPct: number | null;
    netMarginPct: number | null;
    totalCashBalanceIdr: number;
    totalInflowIdr: number;
    totalOutflowIdr: number;
  };
  dailySeries: FinancialDailyPoint[];
  expensesByAccount: ExpenseAccountRow[];
  cashBalances: CashBalanceRow[];
}

export interface AnalyticsResponse {
  outletName: string;
  period: AnalyticsPeriod;
  scope: AnalyticsScope;
  sales: SalesAnalyticsSection | null;
  inventory: InventoryAnalyticsSection | null;
  purchasing: PurchasingAnalyticsSection | null;
  financial: FinancialAnalyticsSection | null;
}
