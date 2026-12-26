import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateSaleIngredientNeeds,
  allocateGoodsReceiptCostsMilliIdr,
  calculatePosTotals,
  computeOpnameDiscrepancy,
  computePurchaseOrderTotals,
  computeShiftCashSummary,
  computeStockHealth,
  computeWeightedAverageCostMilliIdr,
  derivePaymentStatus,
  validateStockAvailability,
} from './coreOps.ts';

describe('Phase 3 Core Operations Pure Logic', () => {
  it('computes stock health accurately', () => {
    assert.equal(computeStockHealth(0, 100), 'out');
    assert.equal(computeStockHealth(-5, 100), 'out');
    assert.equal(computeStockHealth(100, 100), 'low');
    assert.equal(computeStockHealth(50, 100), 'low');
    assert.equal(computeStockHealth(101, 100), 'ok');
    assert.equal(computeStockHealth(10, 0), 'ok');
  });

  it('computes Weighted Average Cost in milli-IDR accurately across receipts', () => {
    // 0 stock -> add 1,000 ml at Rp 25,000 (25,000,000 milli-IDR) -> 25,000 milli-IDR/ml (Rp 25/ml)
    const firstAvg = computeWeightedAverageCostMilliIdr({
      currentStockBase: 0,
      currentAvgCostMilliIdr: 0,
      addedQtyBase: 1000,
      addedTotalCostMilliIdr: 25_000_000,
    });
    assert.equal(firstAvg, 25_000);

    // Existing 1,000 ml @ 25,000 milli + add 1,000 ml @ 35,000,000 milli -> avg 30,000 milli/ml (Rp 30/ml)
    const secondAvg = computeWeightedAverageCostMilliIdr({
      currentStockBase: 1000,
      currentAvgCostMilliIdr: firstAvg,
      addedQtyBase: 1000,
      addedTotalCostMilliIdr: 35_000_000,
    });
    assert.equal(secondAvg, 30_000);

    // Zero added quantity keeps existing avg cost
    assert.equal(
      computeWeightedAverageCostMilliIdr({
        currentStockBase: 500,
        currentAvgCostMilliIdr: 18_500,
        addedQtyBase: 0,
        addedTotalCostMilliIdr: 0,
      }),
      18_500,
    );
  });

  it('calculates POS totals, discounts, service charge, tax, and cash change', () => {
    const res = calculatePosTotals({
      items: [
        { unitPriceIdr: 22000, modifierTotalIdr: 3000, quantity: 2 }, // 50,000
        { unitPriceIdr: 15000, modifierTotalIdr: 0, quantity: 1 }, // 15,000 -> subtotal 65,000
      ],
      discountIdr: 5000, // after discount: 60,000
      serviceChargeEnabled: true,
      serviceChargePercent: 5, // 3,000 -> taxable base 63,000
      taxEnabled: true,
      taxRatePercent: 10, // 6,300 -> total 69,300
      cashReceivedIdr: 100000,
    });

    assert.equal(res.subtotalIdr, 65000);
    assert.equal(res.discountIdr, 5000);
    assert.equal(res.serviceChargeIdr, 3000);
    assert.equal(res.taxableBaseIdr, 63000);
    assert.equal(res.taxIdr, 6300);
    assert.equal(res.totalIdr, 69300);
    assert.equal(res.changeIdr, 30700);

    // Discount clamped to subtotal
    const clamped = calculatePosTotals({
      items: [{ unitPriceIdr: 10000, modifierTotalIdr: 0, quantity: 1 }],
      discountIdr: 50000,
      serviceChargeEnabled: false,
      serviceChargePercent: 5,
      taxEnabled: false,
      taxRatePercent: 10,
    });
    assert.equal(clamped.discountIdr, 10000);
    assert.equal(clamped.totalIdr, 0);
  });

  it('aggregates ingredient needs and enforces stock availability policy (PRD 6.3)', () => {
    // PRD 6.3: 5 drinks x 100 ml susu = 500 ml needed
    const needs = aggregateSaleIngredientNeeds([
      {
        quantity: 5,
        recipeItems: [
          { ingredientId: 1, ingredientName: 'Susu Segar', baseUnitCode: 'ml', quantityInBaseUnit: 100 },
          { ingredientId: 2, ingredientName: 'Espresso', baseUnitCode: 'ml', quantityInBaseUnit: 30 },
        ],
      },
      {
        quantity: 2,
        recipeItems: [
          { ingredientId: 1, ingredientName: 'Susu Segar', baseUnitCode: 'ml', quantityInBaseUnit: 150 },
        ],
      },
    ]);

    const milk = needs.find((n) => n.ingredientId === 1)!;
    const esp = needs.find((n) => n.ingredientId === 2)!;
    assert.equal(milk.requiredBaseQty, 800);
    assert.equal(esp.requiredBaseQty, 150);

    const stockMap = new Map<number, number>([
      [1, 500],
      [2, 300],
    ]);

    const blocked = validateStockAvailability(needs, stockMap, false);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.shortages.length, 1);
      assert.equal(blocked.shortages[0].ingredientId, 1);
      assert.equal(blocked.shortages[0].shortfallQty, 300);
    }

    const allowed = validateStockAvailability(needs, stockMap, true);
    assert.equal(allowed.ok, true);
  });

  it('computes cashier shift expected cash, discrepancy, and opname variance', () => {
    const shift = computeShiftCashSummary({
      openingCashIdr: 300000,
      cashSalesIdr: 450000,
      cashRefundsIdr: 50000,
      actualCashIdr: 695000,
    });
    assert.equal(shift.expectedCashIdr, 700000);
    assert.equal(shift.discrepancyIdr, -5000);

    assert.equal(computeOpnameDiscrepancy(1000, 950), -50);
    assert.equal(computeOpnameDiscrepancy(1000, 1025), 25);
  });

  it('computes purchase totals, payment status, and proportional receipt cost allocation', () => {
    const totals = computePurchaseOrderTotals({
      items: [
        { quantityOrdered: 2, unitPriceIdr: 100000 },
        { quantityOrdered: 1, unitPriceIdr: 50000 },
      ],
      discountIdr: 10000,
      extraCostIdr: 15000,
    });
    assert.equal(totals.subtotalIdr, 250000);
    assert.equal(totals.totalIdr, 255000);

    assert.equal(derivePaymentStatus(255000, 0), 'unpaid');
    assert.equal(derivePaymentStatus(255000, 100000), 'partial');
    assert.equal(derivePaymentStatus(255000, 255000), 'paid');

    const alloc = allocateGoodsReceiptCostsMilliIdr({
      lines: [
        { grossLineIdr: 200000, quantityInBaseUnit: 2000 },
        { grossLineIdr: 50000, quantityInBaseUnit: 500 },
      ],
      discountIdr: 0,
      extraCostIdr: 25000,
    });
    assert.equal(alloc[0].netLineCostMilliIdr, 220_000_000);
    assert.equal(alloc[0].unitCostPerBaseMilliIdr, 110_000);
    assert.equal(alloc[1].netLineCostMilliIdr, 55_000_000);
    assert.equal(alloc[1].unitCostPerBaseMilliIdr, 110_000);
  });
});
