import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canViewIngredientCost,
  computeGrossMargin,
  computeLineCostMilliIdr,
  convertUnitQuantity,
  determineRecipeVersionStatus,
  getJakartaDateCompact,
  getJakartaDateIso,
  getJakartaDayUtcBounds,
  idrToMilliIdr,
  isUnitCategoryConversionAllowed,
  milliIdrToIdr,
  normalizeSku,
  slugifyText,
  toLocalDateTimeInputValue,
  validateConversionPrecision,
  validatePhoneNumber,
  validateTextMaxLength,
} from './masterData.ts';

test('normalizeSku and slugifyText sanitize master data identifiers cleanly', () => {
  assert.equal(normalizeSku('  es kopi susu #1 '), 'ES-KOPI-SUSU-1');
  assert.equal(slugifyText('  Kopi & Susu Signature! '), 'kopi-susu-signature');
});

test('convertUnitQuantity handles identity, direct, inverse, and multi-hop conversions', () => {
  const conversions = [
    { fromUnitId: 2, toUnitId: 1, multiplier: 1000, isActive: true }, // 1 kg = 1000 g
    { fromUnitId: 1, toUnitId: 3, multiplier: 1000, isActive: true }, // 1 g = 1000 mg
    { fromUnitId: 5, toUnitId: 4, multiplier: 1000, isActive: true }, // 1 L = 1000 ml
  ];

  // Identity
  const same = convertUnitQuantity(150, 1, 1, conversions);
  assert.equal(same.ok, true);
  if (same.ok) assert.equal(same.quantity, 150);

  // Direct kg -> g
  const direct = convertUnitQuantity(0.5, 2, 1, conversions);
  assert.equal(direct.ok, true);
  if (direct.ok) assert.equal(direct.quantity, 500);

  // Inverse ml -> L
  const inverse = convertUnitQuantity(250, 4, 5, conversions);
  assert.equal(inverse.ok, true);
  if (inverse.ok) assert.equal(inverse.quantity, 0.25);

  // Multi-hop kg -> mg (1 kg = 1,000,000 mg)
  const hop = convertUnitQuantity(0.01, 2, 3, conversions);
  assert.equal(hop.ok, true);
  if (hop.ok) assert.equal(hop.quantity, 10000);

  // Incompatible weight vs volume rejects cleanly
  const incompatible = convertUnitQuantity(100, 1, 4, conversions);
  assert.equal(incompatible.ok, false);
});

test('validateConversionPrecision rejects underflow conversions that round to zero', () => {
  const conversions = [
    { fromUnitId: 3, toUnitId: 2, multiplier: 0.000001, isActive: true }, // 1 mg -> 0.000001 kg
  ];
  // 0.1 mg in kg = 0.0000001 -> rounds to 0 at 6 decimals
  const underflow = validateConversionPrecision(0.1, 3, 2, conversions);
  assert.equal(underflow.ok, false);

  const valid = validateConversionPrecision(10, 3, 2, conversions);
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(valid.quantity, 0.00001);
});

test('isUnitCategoryConversionAllowed blocks weight <-> volume while permitting count/pack mappings', () => {
  assert.equal(isUnitCategoryConversionAllowed('weight', 'weight'), true);
  assert.equal(isUnitCategoryConversionAllowed('volume', 'volume'), true);
  assert.equal(isUnitCategoryConversionAllowed('count', 'count'), true);
  assert.equal(isUnitCategoryConversionAllowed('count', 'weight'), true);
  assert.equal(isUnitCategoryConversionAllowed('volume', 'count'), true);
  assert.equal(isUnitCategoryConversionAllowed('weight', 'volume'), false);
  assert.equal(isUnitCategoryConversionAllowed('volume', 'weight'), false);
});

test('validatePhoneNumber accepts Indonesian and international formats and rejects letters/invalid lengths', () => {
  assert.deepEqual(validatePhoneNumber(''), { ok: true, value: '' });
  assert.deepEqual(validatePhoneNumber('  +62 812-3456-7890 '), { ok: true, value: '+62 812-3456-7890' });
  assert.deepEqual(validatePhoneNumber('(021) 555-0199'), { ok: true, value: '(021) 555-0199' });

  assert.equal(validatePhoneNumber('abc-phone').ok, false);
  assert.equal(validatePhoneNumber('12345').ok, false);
  assert.equal(validatePhoneNumber('12345678901234567').ok, false);
});

test('validateTextMaxLength enforces trimmed bounds', () => {
  assert.deepEqual(validateTextMaxLength('  Catatan singkat  ', 'Catatan', 20), {
    ok: true,
    value: 'Catatan singkat',
  });
  assert.equal(validateTextMaxLength('a'.repeat(21), 'Catatan', 20).ok, false);
});

test('canViewIngredientCost hides cost from basic Kasir permissions and reveals to Inventory/Purchasing/HPP roles', () => {
  assert.equal(canViewIngredientCost(['dashboard.view', 'pos.access', 'products.view', 'inventory.view']), false);
  assert.equal(canViewIngredientCost(['inventory.view', 'inventory.opname']), false);
  assert.equal(canViewIngredientCost(['inventory.view', 'inventory.manage']), true);
  assert.equal(canViewIngredientCost(['purchasing.view']), true);
  assert.equal(canViewIngredientCost(['hpp.view']), true);
});

test('toLocalDateTimeInputValue formats local date and time without UTC shift', () => {
  const sample = new Date(2026, 11, 14, 9, 5); // Dec 14, 2026 09:05 local time
  assert.equal(toLocalDateTimeInputValue(sample), '2026-12-14T09:05');
});

test('milli-IDR precision math avoids floating-point drift in recipe HPP estimation', () => {
  // Milk: Rp 22.500 per 1000 ml = Rp 22,5 per ml = 22.500 milli-IDR per ml
  const costPerMlMilli = 22500;
  // 150 ml used -> 3.375.000 milli-IDR = Rp 3.375
  const milkCostMilli = computeLineCostMilliIdr(150, costPerMlMilli);
  assert.equal(milkCostMilli, 3375000);
  assert.equal(milliIdrToIdr(milkCostMilli), 3375);

  // Sugar syrup: Rp 18 per ml -> 20 ml = Rp 360
  const syrupCostMilli = computeLineCostMilliIdr(20, idrToMilliIdr(18));
  const totalHppIdr = milliIdrToIdr(milkCostMilli + syrupCostMilli);
  assert.equal(totalHppIdr, 3735);

  const margin = computeGrossMargin(18000, totalHppIdr);
  assert.equal(margin.grossProfitIdr, 14265);
  assert.equal(margin.marginPercent, 79.25);
});

test('determineRecipeVersionStatus schedules future dates and activates current/past dates', () => {
  const ref = '2026-12-14T10:00:00.000Z';
  assert.equal(determineRecipeVersionStatus({ effectiveFrom: '2026-12-14T09:00:00.000Z', referenceTime: ref }), 'active');
  assert.equal(determineRecipeVersionStatus({ effectiveFrom: '2026-12-15T00:00:00.000Z', referenceTime: ref }), 'scheduled');
});

test('Asia/Jakarta date helpers handle UTC midnight rollover accurately in WIB (UTC+7)', () => {
  // 2026-12-17T18:30:00.000Z == 2026-12-18 01:30 WIB
  const wibEarlyMorning = new Date('2026-12-17T18:30:00.000Z');
  assert.equal(getJakartaDateIso(wibEarlyMorning), '2026-12-18');
  assert.equal(getJakartaDateCompact(wibEarlyMorning), '20261218');

  const bounds = getJakartaDayUtcBounds(wibEarlyMorning);
  assert.equal(bounds.dateYmd, '2026-12-18');
  assert.equal(bounds.startUtcIso, '2026-12-17T17:00:00.000Z');
  assert.equal(bounds.endUtcIso, '2026-12-18T17:00:00.000Z');
});


