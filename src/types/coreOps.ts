import type { ReceiptTemplateConfig } from '../lib/receipt.ts';

export type PaymentMethod = 'cash' | 'qris' | 'transfer' | 'card' | 'other';

export interface PosCatalogModifier {
  id: number;
  name: string;
  groupName: string;
  priceDeltaIdr: number;
}

export interface PosCatalogVariant {
  id: number;
  productId: number;
  sku: string;
  name: string;
  priceIdr: number;
}

export interface PosCatalogProduct {
  id: number;
  categoryId: number;
  categoryName: string;
  sku: string;
  name: string;
  description: string;
  sellingPriceIdr: number;
  hasVariants: boolean;
  variants: PosCatalogVariant[];
  modifiers: PosCatalogModifier[];
  hasActiveRecipe: boolean;
}

export interface PosCatalogCategory {
  id: number;
  name: string;
  sortOrder: number;
}

export interface PosSettingsConfig {
  outletName: string;
  allowNegativeStock: boolean;
  taxEnabled: boolean;
  taxRatePercent: number;
  serviceChargeEnabled: boolean;
  serviceChargePercent: number;
  receiptTemplate?: ReceiptTemplateConfig;
}

export interface PosCashAccountOption {
  id: number;
  code: string;
  name: string;
  accountType: 'cash' | 'bank' | 'ewallet';
  coaCode: string;
  isDefault: boolean;
}

export interface CashSessionSummary {
  totalTransactions: number;
  voidedTransactions: number;
  refundedTransactions: number;
  grossSalesIdr: number;
  cashSalesIdr: number;
  cashRefundsIdr: number;
  qrisSalesIdr: number;
  transferSalesIdr: number;
  cardSalesIdr: number;
  otherSalesIdr: number;
  expectedCashIdr: number;
}

export interface CashSessionItem {
  id: number;
  sessionCode: string;
  userId: number;
  userName: string;
  status: 'open' | 'closed';
  openingCashIdr: number;
  expectedCashIdr: number | null;
  actualCashIdr: number | null;
  discrepancyIdr: number | null;
  discrepancyReason: string;
  notes: string;
  openedAt: string;
  closedByName: string | null;
  closedAt: string | null;
  summary: CashSessionSummary;
}

export interface SaleModifierSnapshot {
  id: number;
  name: string;
  groupName: string;
  priceDeltaIdr: number;
}

export interface SaleLineItem {
  id: number;
  saleId: number;
  productId: number;
  productName: string;
  productSku: string;
  variantId: number | null;
  variantName: string | null;
  quantity: number;
  unitPriceIdr: number;
  modifierTotalIdr: number;
  lineTotalIdr: number;
  recipeVersionId: number | null;
  modifiers: SaleModifierSnapshot[];
  notes: string;
}

export interface SalePaymentItem {
  id: number;
  saleId: number;
  method: PaymentMethod;
  cashAccountId?: number | null;
  cashAccountCode?: string | null;
  cashAccountName?: string | null;
  amountIdr: number;
  cashReceivedIdr: number | null;
  changeIdr: number;
  referenceCode: string;
  paidAt: string;
}

export interface SaleRefundItem {
  id: number;
  saleId: number;
  refundCashSessionId?: number | null;
  refundType: 'void' | 'refund';
  amountIdr: number;
  method: PaymentMethod;
  cashAccountId?: number | null;
  cashAccountCode?: string | null;
  cashAccountName?: string | null;
  reason: string;
  authorizedByName: string;
  createdAt: string;
}

export interface SaleTransactionItem {
  id: number;
  receiptNumber: string;
  cashSessionId: number;
  sessionCode: string;
  sessionStatus?: 'open' | 'closed';
  cashierId: number;
  cashierName: string;
  customerName?: string;
  status: 'completed' | 'voided' | 'refunded';
  subtotalIdr: number;
  discountIdr: number;
  taxEnabled: boolean;
  taxRatePercent: number;
  taxIdr: number;
  serviceChargeEnabled: boolean;
  serviceChargeRatePercent: number;
  serviceChargeIdr: number;
  totalIdr: number;
  notes: string;
  createdAt: string;
  updatedAt: string;
  items: SaleLineItem[];
  payments: SalePaymentItem[];
  refunds: SaleRefundItem[];
}

export type StockMovementType =
  | 'initial'
  | 'purchase_receipt'
  | 'sale_deduction'
  | 'sale_reversal'
  | 'usage'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'opname_adjustment';

export interface StockMovementItem {
  id: number;
  ingredientId: number;
  ingredientSku: string;
  ingredientName: string;
  baseUnitCode: string;
  movementType: StockMovementType;
  quantityDeltaBase: number;
  stockBefore: number;
  stockAfter: number;
  unitCostMilliIdr: number | null;
  totalCostMilliIdr: number | null;
  referenceType: string;
  referenceId: string | null;
  referenceCode: string;
  notes: string;
  actorName: string;
  createdAt: string;
}

export interface StockOpnameLineItem {
  id: number;
  opnameId: number;
  ingredientId: number;
  ingredientSku: string;
  ingredientName: string;
  baseUnitCode: string;
  systemStock: number;
  physicalStock: number;
  discrepancy: number;
  reason: string;
  costMilliIdr: number | null;
}

export interface StockOpnameItem {
  id: number;
  opnameNumber: string;
  status: 'completed';
  notes: string;
  itemCount: number;
  totalVarianceItems: number;
  actorName: string;
  createdAt: string;
  items?: StockOpnameLineItem[];
}

export type PurchaseOrderStatus = 'draft' | 'ordered' | 'partial_received' | 'received' | 'cancelled';
export type PurchasePaymentStatus = 'unpaid' | 'partial' | 'paid';

export interface PurchaseOrderLineItem {
  id: number;
  purchaseId: number;
  ingredientId: number;
  ingredientSku: string;
  ingredientName: string;
  baseUnitCode: string;
  quantityOrdered: number;
  quantityReceived: number;
  unitId: number;
  unitCode: string;
  quantityInBaseOrdered: number;
  unitPriceIdr: number;
  lineTotalIdr: number;
  notes: string;
}

export interface PurchaseOrderItem {
  id: number;
  poNumber: string;
  supplierId: number;
  supplierCode: string;
  supplierName: string;
  status: PurchaseOrderStatus;
  subtotalIdr: number;
  discountIdr: number;
  extraCostIdr: number;
  totalIdr: number;
  paidAmountIdr: number;
  paymentStatus: PurchasePaymentStatus;
  expectedDate: string;
  notes: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  items: PurchaseOrderLineItem[];
}

export interface GoodsReceiptLineItem {
  id: number;
  receiptId: number;
  purchaseItemId: number;
  ingredientId: number;
  ingredientName: string;
  baseUnitCode: string;
  quantityReceived: number;
  unitId: number;
  unitCode: string;
  quantityInBaseUnit: number;
  unitPriceIdr: number;
  effectiveCostPerBaseMilliIdr: number;
}

export interface GoodsReceiptItem {
  id: number;
  receiptNumber: string;
  purchaseId: number;
  poNumber: string;
  supplierId: number;
  supplierName: string;
  discountIdr: number;
  extraCostIdr: number;
  totalReceivedIdr: number;
  notes: string;
  receivedByName: string;
  createdAt: string;
  items: GoodsReceiptLineItem[];
}

export interface CostHistoryItem {
  id: number;
  ingredientId: number;
  ingredientSku: string;
  ingredientName: string;
  baseUnitCode: string;
  sourceType: 'purchase_receipt' | 'manual_reference';
  sourceId: string | null;
  sourceRef: string;
  prevAvgCostMilliIdr: number;
  newAvgCostMilliIdr: number;
  purchaseUnitCostMilliIdr: number;
  quantityBaseAdded: number;
  notes: string;
  createdByName: string;
  createdAt: string;
}
