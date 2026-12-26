import { isValidYmdDate } from './accounting.ts';
import { getJakartaDateIso } from './masterData.ts';
import type { AnalyticsPeriod, AnalyticsPreset } from '../types/analytics.ts';

const MAX_CUSTOM_DAYS = 366;

export const VALID_ANALYTICS_PRESETS: readonly AnalyticsPreset[] = [
  'today',
  '7d',
  '30d',
  'this_month',
  'last_month',
  'custom',
];

export function isValidAnalyticsPreset(value: unknown): value is AnalyticsPreset {
  return typeof value === 'string' && (VALID_ANALYTICS_PRESETS as readonly string[]).includes(value);
}

function parseYmdUtc(ymd: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}

function formatYmdUtc(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysYmd(ymd: string, deltaDays: number): string {
  const dt = parseYmdUtc(ymd);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return formatYmdUtc(dt);
}

export function diffDaysInclusive(startDate: string, endDate: string): number {
  const start = parseYmdUtc(startDate).getTime();
  const end = parseYmdUtc(endDate).getTime();
  return Math.floor((end - start) / 86_400_000) + 1;
}

export function getMonthStartYmd(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

export function getLastDayOfMonthYmd(year: number, month1To12: number): string {
  // Day 0 of next month gives last day of target month (handles leap years accurately)
  const dt = new Date(Date.UTC(year, month1To12, 0));
  return formatYmdUtc(dt);
}

/**
 * Resolves an analytics period preset (or custom WIB range) along with its
 * immediately preceding comparison period of identical day length.
 */
export function resolveAnalyticsPeriod(
  params: {
    preset?: unknown;
    startDate?: unknown;
    endDate?: unknown;
  },
  todayYmd: string = getJakartaDateIso(),
): { ok: true; period: AnalyticsPeriod } | { ok: false; error: string } {
  const rawPreset = params.preset;
  const preset: AnalyticsPreset = isValidAnalyticsPreset(rawPreset)
    ? rawPreset
    : isValidYmdDate(params.startDate) || isValidYmdDate(params.endDate)
      ? 'custom'
      : '30d';

  let startDate: string;
  let endDate: string;

  if (preset === 'today') {
    startDate = todayYmd;
    endDate = todayYmd;
  } else if (preset === '7d') {
    endDate = todayYmd;
    startDate = addDaysYmd(todayYmd, -6);
  } else if (preset === '30d') {
    endDate = todayYmd;
    startDate = addDaysYmd(todayYmd, -29);
  } else if (preset === 'this_month') {
    startDate = getMonthStartYmd(todayYmd);
    endDate = todayYmd;
  } else if (preset === 'last_month') {
    const [yStr, mStr] = todayYmd.split('-');
    let year = Number(yStr);
    let month = Number(mStr) - 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
    startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    endDate = getLastDayOfMonthYmd(year, month);
  } else {
    if (!isValidYmdDate(params.startDate) || !isValidYmdDate(params.endDate)) {
      return {
        ok: false,
        error: 'Tanggal kustom harus berformat YYYY-MM-DD yang valid.',
      };
    }
    startDate = params.startDate;
    endDate = params.endDate;
    if (startDate > endDate) {
      const tmp = startDate;
      startDate = endDate;
      endDate = tmp;
    }
  }

  const dayCount = diffDaysInclusive(startDate, endDate);
  if (dayCount <= 0 || dayCount > MAX_CUSTOM_DAYS) {
    return {
      ok: false,
      error: `Rentang periode maksimal ${MAX_CUSTOM_DAYS} hari agar analitik tetap akurat dan cepat.`,
    };
  }

  let previousStartDate: string;
  let previousEndDate: string;

  if (preset === 'last_month') {
    const [yStr, mStr] = startDate.split('-');
    let prevYear = Number(yStr);
    let prevMonth = Number(mStr) - 1;
    if (prevMonth === 0) {
      prevMonth = 12;
      prevYear -= 1;
    }
    previousStartDate = `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`;
    previousEndDate = getLastDayOfMonthYmd(prevYear, prevMonth);
  } else {
    previousEndDate = addDaysYmd(startDate, -1);
    previousStartDate = addDaysYmd(previousEndDate, -(dayCount - 1));
  }

  return {
    ok: true,
    period: {
      preset,
      startDate,
      endDate,
      previousStartDate,
      previousEndDate,
      dayCount,
    },
  };
}

/**
 * Generates every WIB calendar day between startDate and endDate inclusive.
 */
export function buildDateAxis(startDate: string, endDate: string): string[] {
  if (!isValidYmdDate(startDate) || !isValidYmdDate(endDate) || startDate > endDate) {
    return [];
  }
  const count = diffDaysInclusive(startDate, endDate);
  const dates: string[] = [];
  for (let i = 0; i < count; i++) {
    dates.push(addDaysYmd(startDate, i));
  }
  return dates;
}

export function fillDailySeries<T extends { dateYmd: string }>(
  startDate: string,
  endDate: string,
  rows: readonly T[],
  createEmpty: (dateYmd: string) => T,
): T[] {
  const byDate = new Map<string, T>();
  for (const row of rows) {
    byDate.set(row.dateYmd, row);
  }
  return buildDateAxis(startDate, endDate).map((ymd) => byDate.get(ymd) ?? createEmpty(ymd));
}

export function buildHourlyAxis<T extends { hour: number }>(
  rows: readonly T[],
  createEmpty: (hour: number, label: string) => T,
): T[] {
  const byHour = new Map<number, T>();
  for (const row of rows) {
    if (Number.isInteger(row.hour) && row.hour >= 0 && row.hour <= 23) {
      byHour.set(row.hour, row);
    }
  }
  const result: T[] = [];
  for (let h = 0; h < 24; h++) {
    const label = `${String(h).padStart(2, '0')}:00`;
    result.push(byHour.get(h) ?? createEmpty(h, label));
  }
  return result;
}

/**
 * Returns percentage change vs previous period, rounded to 1 decimal place.
 * Returns null when previous is 0 to avoid misleading Infinity/NaN deltas.
 */
export function computePeriodDeltaPercent(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) {
    return null;
  }
  const delta = ((current - previous) / Math.abs(previous)) * 100;
  const rounded = Math.round(delta * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

export function computeAverageOrderValue(netSalesIdr: number, completedCount: number): number {
  if (!Number.isFinite(netSalesIdr) || !Number.isFinite(completedCount) || completedCount <= 0) {
    return 0;
  }
  const avg = Math.round(netSalesIdr / completedCount);
  return avg === 0 ? 0 : avg;
}

export function computeSharePercent(part: number, total: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(total) || total <= 0 || part <= 0) {
    return 0;
  }
  return Math.round((part / total) * 1000) / 10;
}

export function computeMarginPercent(profit: number, revenue: number): number | null {
  if (!Number.isFinite(profit) || !Number.isFinite(revenue) || revenue <= 0) {
    return null;
  }
  const pct = Math.round((profit / revenue) * 1000) / 10;
  return pct === 0 ? 0 : pct;
}

/**
 * Compact Indonesian Rupiah formatter for chart Y-axes and tight spaces.
 * E.g. 1500000 -> "Rp 1,5 jt", -50000 -> "-Rp 50 rb", 0 -> "Rp 0".
 */
export function formatCompactIdr(value: number): string {
  if (!Number.isFinite(value) || value === 0) return 'Rp 0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);

  const fmt = (n: number): string => {
    const rounded = Math.round(n * 10) / 10;
    return Number.isInteger(rounded)
      ? rounded.toLocaleString('id-ID')
      : rounded.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  };

  if (abs >= 1_000_000_000) {
    return `${sign}Rp ${fmt(abs / 1_000_000_000)} M`;
  }
  if (abs >= 1_000_000) {
    return `${sign}Rp ${fmt(abs / 1_000_000)} jt`;
  }
  if (abs >= 1_000) {
    return `${sign}Rp ${fmt(abs / 1_000)} rb`;
  }
  return `${sign}Rp ${Math.round(abs).toLocaleString('id-ID')}`;
}

export function formatShortDateId(ymd: string): string {
  if (!isValidYmdDate(ymd)) return ymd;
  const [, m, d] = ymd.split('-').map(Number);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${d} ${months[(m ?? 1) - 1] ?? ''}`;
}

export function formatFullDateId(ymd: string): string {
  if (!isValidYmdDate(ymd)) return ymd;
  const [y, m, d] = ymd.split('-').map(Number);
  const months = [
    'Januari',
    'Februari',
    'Maret',
    'April',
    'Mei',
    'Juni',
    'Juli',
    'Agustus',
    'September',
    'Oktober',
    'November',
    'Desember',
  ];
  return `${d} ${months[(m ?? 1) - 1] ?? ''} ${y}`;
}

export function formatSignedIdr(value: number): string {
  if (!Number.isFinite(value) || value === 0) return 'Rp 0';
  const sign = value < 0 ? '-' : '';
  return `${sign}Rp ${Math.abs(Math.round(value)).toLocaleString('id-ID')}`;
}

export function formatPaymentMethodLabel(method: string): string {
  switch (method) {
    case 'cash':
      return 'Tunai';
    case 'qris':
      return 'QRIS';
    case 'transfer':
      return 'Transfer Bank';
    case 'ewallet':
      return 'E-Wallet';
    case 'card':
      return 'Kartu Debit/Kredit';
    default:
      return method;
  }
}

export function formatMovementTypeLabel(movementType: string): string {
  switch (movementType) {
    case 'initial':
      return 'Stok Awal';
    case 'purchase_in':
      return 'Penerimaan PO';
    case 'sale_deduction':
      return 'Pemakaian POS';
    case 'sale_reversal':
      return 'Retur / Void POS';
    case 'usage':
      return 'Pemakaian Lain';
    case 'adjustment_in':
      return 'Penyesuaian Masuk';
    case 'adjustment_out':
      return 'Penyesuaian Keluar';
    case 'opname_adjustment':
      return 'Selisih Opname';
    default:
      return movementType;
  }
}
