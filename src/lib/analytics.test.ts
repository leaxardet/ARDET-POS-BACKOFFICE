import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDateAxis,
  buildHourlyAxis,
  computeAverageOrderValue,
  computeMarginPercent,
  computePeriodDeltaPercent,
  computeSharePercent,
  fillDailySeries,
  formatCompactIdr,
  formatShortDateId,
  resolveAnalyticsPeriod,
} from './analytics.ts';

test('resolveAnalyticsPeriod handles today, 7d, 30d, this_month, and last_month presets in WIB', () => {
  const today = resolveAnalyticsPeriod({ preset: 'today' }, '2026-03-15');
  assert.equal(today.ok, true);
  if (today.ok) {
    assert.equal(today.period.startDate, '2026-03-15');
    assert.equal(today.period.endDate, '2026-03-15');
    assert.equal(today.period.previousStartDate, '2026-03-14');
    assert.equal(today.period.previousEndDate, '2026-03-14');
    assert.equal(today.period.dayCount, 1);
  }

  const week = resolveAnalyticsPeriod({ preset: '7d' }, '2026-03-15');
  assert.equal(week.ok, true);
  if (week.ok) {
    assert.equal(week.period.startDate, '2026-03-09');
    assert.equal(week.period.endDate, '2026-03-15');
    assert.equal(week.period.previousStartDate, '2026-03-02');
    assert.equal(week.period.previousEndDate, '2026-03-08');
    assert.equal(week.period.dayCount, 7);
  }

  const thirty = resolveAnalyticsPeriod({ preset: '30d' }, '2026-03-15');
  assert.equal(thirty.ok, true);
  if (thirty.ok) {
    assert.equal(thirty.period.dayCount, 30);
    assert.equal(thirty.period.startDate, '2026-02-14');
    assert.equal(thirty.period.endDate, '2026-03-15');
  }

  // Leap year Feb 2024 check for last_month
  const lastMonthLeap = resolveAnalyticsPeriod({ preset: 'last_month' }, '2024-03-10');
  assert.equal(lastMonthLeap.ok, true);
  if (lastMonthLeap.ok) {
    assert.equal(lastMonthLeap.period.startDate, '2024-02-01');
    assert.equal(lastMonthLeap.period.endDate, '2024-02-29');
    assert.equal(lastMonthLeap.period.previousStartDate, '2024-01-01');
    assert.equal(lastMonthLeap.period.previousEndDate, '2024-01-31');
    assert.equal(lastMonthLeap.period.dayCount, 29);
  }

  // Year rollover for last_month in January
  const lastMonthJan = resolveAnalyticsPeriod({ preset: 'last_month' }, '2026-01-05');
  assert.equal(lastMonthJan.ok, true);
  if (lastMonthJan.ok) {
    assert.equal(lastMonthJan.period.startDate, '2025-12-01');
    assert.equal(lastMonthJan.period.endDate, '2025-12-31');
    assert.equal(lastMonthJan.period.previousStartDate, '2025-11-01');
    assert.equal(lastMonthJan.period.previousEndDate, '2025-11-30');
  }
});

test('resolveAnalyticsPeriod swaps reversed custom dates and rejects invalid or oversized ranges', () => {
  const swapped = resolveAnalyticsPeriod({
    preset: 'custom',
    startDate: '2026-05-10',
    endDate: '2026-05-01',
  });
  assert.equal(swapped.ok, true);
  if (swapped.ok) {
    assert.equal(swapped.period.startDate, '2026-05-01');
    assert.equal(swapped.period.endDate, '2026-05-10');
    assert.equal(swapped.period.dayCount, 10);
  }

  const invalid = resolveAnalyticsPeriod({
    preset: 'custom',
    startDate: '2026-02-30',
    endDate: '2026-03-01',
  });
  assert.equal(invalid.ok, false);

  const tooLong = resolveAnalyticsPeriod({
    preset: 'custom',
    startDate: '2024-01-01',
    endDate: '2026-01-01',
  });
  assert.equal(tooLong.ok, false);
});

test('fillDailySeries and buildDateAxis produce continuous zero-filled daily points', () => {
  const axis = buildDateAxis('2026-04-29', '2026-05-02');
  assert.deepEqual(axis, ['2026-04-29', '2026-04-30', '2026-05-01', '2026-05-02']);

  const filled = fillDailySeries(
    '2026-04-29',
    '2026-05-02',
    [{ dateYmd: '2026-04-30', value: 120_000 }],
    (dateYmd) => ({ dateYmd, value: 0 }),
  );
  assert.deepEqual(filled, [
    { dateYmd: '2026-04-29', value: 0 },
    { dateYmd: '2026-04-30', value: 120_000 },
    { dateYmd: '2026-05-01', value: 0 },
    { dateYmd: '2026-05-02', value: 0 },
  ]);
});

test('buildHourlyAxis returns 24 ordered WIB buckets', () => {
  const hours = buildHourlyAxis(
    [
      { hour: 9, label: '09:00', txCount: 4 },
      { hour: 17, label: '17:00', txCount: 7 },
    ],
    (hour, label) => ({ hour, label, txCount: 0 }),
  );
  assert.equal(hours.length, 24);
  assert.equal(hours[0]?.label, '00:00');
  assert.equal(hours[9]?.txCount, 4);
  assert.equal(hours[17]?.txCount, 7);
  assert.equal(hours[23]?.label, '23:00');
  assert.equal(hours[23]?.txCount, 0);
});

test('delta, AOV, share, margin, and compact IDR formatting handle edge cases', () => {
  assert.equal(computePeriodDeltaPercent(120, 100), 20);
  assert.equal(computePeriodDeltaPercent(80, 100), -20);
  assert.equal(computePeriodDeltaPercent(100, 0), null);
  assert.equal(computePeriodDeltaPercent(100, -100), 200);
  assert.equal(computePeriodDeltaPercent(50, 50), 0);

  assert.equal(computeAverageOrderValue(150_000, 3), 50_000);
  assert.equal(computeAverageOrderValue(100_000, 0), 0);

  assert.equal(computeSharePercent(25, 100), 25);
  assert.equal(computeSharePercent(0, 100), 0);
  assert.equal(computeSharePercent(10, 0), 0);

  assert.equal(computeMarginPercent(64_000, 90_000), 71.1);
  assert.equal(computeMarginPercent(10_000, 0), null);

  assert.equal(formatCompactIdr(0), 'Rp 0');
  assert.equal(formatCompactIdr(750), 'Rp 750');
  assert.equal(formatCompactIdr(50_000), 'Rp 50 rb');
  assert.equal(formatCompactIdr(1_500_000), 'Rp 1,5 jt');
  assert.equal(formatCompactIdr(-125_000), '-Rp 125 rb');
  assert.equal(formatCompactIdr(2_000_000_000), 'Rp 2 M');
  assert.equal(formatShortDateId('2026-08-05'), '5 Agu');
});
