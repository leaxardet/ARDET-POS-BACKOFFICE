import { roundQuantity } from './masterData.ts';

export type StockHealth = 'out' | 'low' | 'ok';

export function computeStockHealth(currentStock: number, minimumStock: number): StockHealth {
  if (currentStock <= 0) return 'out';
  if (minimumStock > 0 && currentStock <= minimumStock) return 'low';
  return 'ok';
}

export interface WeightedAverageInput {
  currentStockBase: number;
  currentAvgCostMilliIdr: number;
  addedQtyBase: number;
  addedTotalCostMilliIdr: number;
}

/**
 * Computes updated Weighted Average Cost in milli-IDR (1 IDR = 1000 milli-IDR).
 * Avoids floating-point currency drift and cleanly handles zero or negative starting balances.
 */
export function computeWeightedAverageCostMilliIdr(input: WeightedAverageInput): number {
  const { currentStockBase, currentAvgCostMilliIdr, addedQtyBase, addedTotalCostMilliIdr } = input;
  if (!Number.isFinite(addedQtyBase) || addedQtyBase <= 0) {
    return Math.max(0, Math.round(currentAvgCostMilliIdr));
  }

  const safeAddedCost = Math.max(0, Math.round(addedTotalCostMilliIdr));
  if (!Number.isFinite(currentStockBase) || currentStockBase <= 0) {
    return Math.max(0, Math.round(safeAddedCost / addedQtyBase));
  }

  const safeCurrentCost = Math.max(0, Math.round(currentAvgCostMilliIdr));
  const existingValueMilli = Math.round(currentStockBase * safeCurrentCost);
  const totalQty = currentStockBase + addedQtyBase;
  if (totalQty <= 0) return 0;

  return Math.max(0, Math.round((existingValueMilli + safeAddedCost) / totalQty));
}

export interface PosCalculationItem {
  unitPriceIdr: number;
  modifierTotalIdr: number;
  quantity: number;
}

export interface PosTotalsInput {
  items: readonly PosCalculationItem[];
  discountIdr: number;
  taxEnabled: boolean;
  taxRatePercent: number;
  serviceChargeEnabled: boolean;
  serviceChargePercent: number;
  cashReceivedIdr?: number;
}

export interface PosTotalsResult {
  subtotalIdr: number;
  discountIdr: number;
  taxableBaseIdr: number;
  serviceChargeIdr: number;
  taxIdr: number;
  totalIdr: number;
  changeIdr: number;
}

export function calculatePosTotals(input: PosTotalsInput): PosTotalsResult {
  let subtotalIdr = 0;
  for (const item of input.items) {
    const qty = Math.max(0, Math.round(item.quantity));
    const unitEffective = Math.max(0, Math.round(item.unitPriceIdr) + Math.round(item.modifierTotalIdr));
    subtotalIdr += unitEffective * qty;
  }

  const rawDiscount = Number.isFinite(input.discountIdr) ? Math.max(0, Math.round(input.discountIdr)) : 0;
  const discountIdr = Math.min(subtotalIdr, rawDiscount);
  const afterDiscount = subtotalIdr - discountIdr;

  const serviceRate =
    input.serviceChargeEnabled && Number.isFinite(input.serviceChargePercent)
      ? Math.max(0, Math.min(100, input.serviceChargePercent))
      : 0;
  const serviceChargeIdr = serviceRate > 0 ? Math.round((afterDiscount * serviceRate) / 100) : 0;

  const taxableBaseIdr = afterDiscount + serviceChargeIdr;
  const taxRate =
    input.taxEnabled && Number.isFinite(input.taxRatePercent)
      ? Math.max(0, Math.min(100, input.taxRatePercent))
      : 0;
  const taxIdr = taxRate > 0 ? Math.round((taxableBaseIdr * taxRate) / 100) : 0;

  const totalIdr = taxableBaseIdr + taxIdr;
  const cashReceived =
    typeof input.cashReceivedIdr === 'number' && Number.isFinite(input.cashReceivedIdr)
      ? Math.max(0, Math.round(input.cashReceivedIdr))
      : totalIdr;
  const changeIdr = Math.max(0, cashReceived - totalIdr);

  return {
    subtotalIdr,
    discountIdr,
    taxableBaseIdr,
    serviceChargeIdr,
    taxIdr,
    totalIdr,
    changeIdr,
  };
}

export interface RecipeNeedInputLine {
  quantity: number;
  recipeItems: ReadonlyArray<{
    ingredientId: number;
    ingredientName: string;
    baseUnitCode: string;
    quantityInBaseUnit: number;
  }>;
}

export interface AggregatedIngredientNeed {
  ingredientId: number;
  ingredientName: string;
  baseUnitCode: string;
  requiredBaseQty: number;
}

export function aggregateSaleIngredientNeeds(
  lines: readonly RecipeNeedInputLine[],
): AggregatedIngredientNeed[] {
  const byIngredient = new Map<number, AggregatedIngredientNeed>();

  for (const line of lines) {
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) continue;
    for (const ri of line.recipeItems) {
      const needed = roundQuantity(ri.quantityInBaseUnit * line.quantity);
      if (needed <= 0) continue;
      const existing = byIngredient.get(ri.ingredientId);
      if (existing) {
        existing.requiredBaseQty = roundQuantity(existing.requiredBaseQty + needed);
      } else {
        byIngredient.set(ri.ingredientId, {
          ingredientId: ri.ingredientId,
          ingredientName: ri.ingredientName,
          baseUnitCode: ri.baseUnitCode,
          requiredBaseQty: needed,
        });
      }
    }
  }

  return Array.from(byIngredient.values()).sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
}

export interface StockShortage {
  ingredientId: number;
  ingredientName: string;
  baseUnitCode: string;
  requiredQty: number;
  availableQty: number;
  shortfallQty: number;
}

export function validateStockAvailability(
  needs: readonly AggregatedIngredientNeed[],
  stockByIngredientId: ReadonlyMap<number, number>,
  allowNegativeStock: boolean,
): { ok: true } | { ok: false; shortages: StockShortage[] } {
  if (allowNegativeStock) {
    return { ok: true };
  }

  const shortages: StockShortage[] = [];
  for (const need of needs) {
    const availableQty = roundQuantity(stockByIngredientId.get(need.ingredientId) ?? 0);
    if (availableQty + 1e-9 < need.requiredBaseQty) {
      shortages.push({
        ingredientId: need.ingredientId,
        ingredientName: need.ingredientName,
        baseUnitCode: need.baseUnitCode,
        requiredQty: need.requiredBaseQty,
        availableQty,
        shortfallQty: roundQuantity(need.requiredBaseQty - availableQty),
      });
    }
  }

  if (shortages.length > 0) {
    return { ok: false, shortages };
  }
  return { ok: true };
}

export function computeShiftCashSummary(input: {
  openingCashIdr: number;
  cashSalesIdr: number;
  cashRefundsIdr: number;
  actualCashIdr?: number | null;
}): { expectedCashIdr: number; discrepancyIdr: number | null } {
  const expectedCashIdr = Math.round(
    (input.openingCashIdr || 0) + (input.cashSalesIdr || 0) - (input.cashRefundsIdr || 0),
  );
  if (typeof input.actualCashIdr === 'number' && Number.isFinite(input.actualCashIdr)) {
    return {
      expectedCashIdr,
      discrepancyIdr: Math.round(input.actualCashIdr) - expectedCashIdr,
    };
  }
  return { expectedCashIdr, discrepancyIdr: null };
}

export function computeOpnameDiscrepancy(systemStock: number, physicalStock: number): number {
  return roundQuantity(physicalStock - systemStock);
}

export function computePurchaseOrderTotals(input: {
  items: ReadonlyArray<{ quantityOrdered: number; unitPriceIdr: number }>;
  discountIdr: number;
  extraCostIdr: number;
}): { subtotalIdr: number; discountIdr: number; extraCostIdr: number; totalIdr: number } {
  let subtotalIdr = 0;
  for (const item of input.items) {
    const lineTotal = Math.max(0, Math.round(item.quantityOrdered * item.unitPriceIdr));
    subtotalIdr += lineTotal;
  }
  const discountIdr = Math.min(subtotalIdr, Math.max(0, Math.round(input.discountIdr || 0)));
  const extraCostIdr = Math.max(0, Math.round(input.extraCostIdr || 0));
  const totalIdr = Math.max(0, subtotalIdr - discountIdr + extraCostIdr);
  return { subtotalIdr, discountIdr, extraCostIdr, totalIdr };
}

export function derivePaymentStatus(totalIdr: number, paidAmountIdr: number): 'unpaid' | 'partial' | 'paid' {
  const total = Math.max(0, Math.round(totalIdr));
  const paid = Math.max(0, Math.round(paidAmountIdr));
  if (total === 0 || paid >= total) return 'paid';
  if (paid > 0) return 'partial';
  return 'unpaid';
}

/**
 * Allocates receipt-level extra costs and discounts across received lines proportionally to gross line value
 * so inventory valuation remains exact without losing cent/IDR remainder.
 */
export function allocateGoodsReceiptCostsMilliIdr(input: {
  lines: ReadonlyArray<{ grossLineIdr: number; quantityInBaseUnit: number }>;
  discountIdr: number;
  extraCostIdr: number;
}): Array<{ netLineCostMilliIdr: number; unitCostPerBaseMilliIdr: number }> {
  const totalGrossIdr = input.lines.reduce((acc, l) => acc + Math.max(0, Math.round(l.grossLineIdr)), 0);
  const netAdjustmentIdr = Math.round(input.extraCostIdr || 0) - Math.round(input.discountIdr || 0);

  if (input.lines.length === 0) return [];
  if (totalGrossIdr <= 0) {
    return input.lines.map((l) => {
      const qty = l.quantityInBaseUnit > 0 ? l.quantityInBaseUnit : 1;
      const lineMilli = Math.max(0, Math.round((netAdjustmentIdr * 1000) / input.lines.length));
      return {
        netLineCostMilliIdr: lineMilli,
        unitCostPerBaseMilliIdr: Math.max(0, Math.round(lineMilli / qty)),
      };
    });
  }

  let remainingAdjIdr = netAdjustmentIdr;
  return input.lines.map((l, idx) => {
    const gross = Math.max(0, Math.round(l.grossLineIdr));
    const isLast = idx === input.lines.length - 1;
    const adjShareIdr = isLast
      ? remainingAdjIdr
      : Math.round((netAdjustmentIdr * gross) / totalGrossIdr);
    remainingAdjIdr -= adjShareIdr;

    const netIdr = Math.max(0, gross + adjShareIdr);
    const netMilli = netIdr * 1000;
    const unitCostPerBaseMilliIdr =
      l.quantityInBaseUnit > 0 ? Math.max(0, Math.round(netMilli / l.quantityInBaseUnit)) : 0;

    return {
      netLineCostMilliIdr: netMilli,
      unitCostPerBaseMilliIdr,
    };
  });
}
