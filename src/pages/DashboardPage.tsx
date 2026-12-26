import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Clock,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api/client.ts';
import {
  CompositionBar,
  RankedBarList,
  StackedMovementChart,
  TrendAreaChart,
} from '../components/analytics/AnalyticsCharts.tsx';
import { VerticalBarChart } from '../components/analytics/AnalyticsCharts.tsx';
import { ErrorBanner, GlassPanel, SkeletonRows } from '../components/LiquidGlass.tsx';
import {
  formatFullDateId,
  formatMovementTypeLabel,
  formatPaymentMethodLabel,
  formatShortDateId,
  formatSignedIdr,
} from '../lib/analytics.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AnalyticsPreset, AnalyticsResponse } from '../types/analytics.ts';
import type { ActiveRoute, AuthUser, FoundationSummary } from '../types/foundation.ts';

const PRESET_OPTIONS: Array<{ value: AnalyticsPreset; label: string }> = [
  { value: 'today', label: 'Hari Ini' },
  { value: '7d', label: '7 Hari' },
  { value: '30d', label: '30 Hari' },
  { value: 'this_month', label: 'Bulan Ini' },
  { value: 'last_month', label: 'Bulan Lalu' },
  { value: 'custom', label: 'Kustom' },
];

const ROADMAP_PHASES = [
  {
    phase: 'Fase 1 · Foundation',
    status: 'Selesai',
    done: true,
    detail: 'Database relasional, autentikasi scrypt, permission granular, karyawan & akses, audit log, dan backup.',
  },
  {
    phase: 'Fase 2 · Master Data',
    status: 'Selesai',
    done: true,
    detail: 'Kategori, produk, varian/modifier, histori harga, bahan baku, satuan & konversi, supplier, dan resep berversi.',
  },
  {
    phase: 'Fase 3 · Core Operations',
    status: 'Selesai',
    done: true,
    detail: 'Terminal POS, shift kasir, mutasi stok otomatis, purchasing & penerimaan, serta stock opname.',
  },
  {
    phase: 'Fase 4 · Financial System',
    status: 'Selesai',
    done: true,
    detail: 'HPP Weighted Average, Chart of Accounts, jurnal otomatis & manual, buku besar, neraca saldo, laporan.',
  },
  {
    phase: 'Fase 5 · Analytics',
    status: 'Selesai',
    done: true,
    detail: 'Dashboard per role dan grafik bisnis aktual (penjualan, stok, keuangan) dengan filter periode.',
  },
  {
    phase: 'Fase 6 · Quality Assurance',
    status: 'Aktif & Siap UAT',
    done: true,
    detail: 'Pengujian black-box, uji akurasi HPP/stok/jurnal, UAT bersama pengguna Gavii, dan dokumentasi.',
  },
];

function DeltaBadge({ deltaPct }: { deltaPct: number | null }) {
  if (deltaPct === null) {
    return <span className="text-[11px] text-slate-400">Belum ada pembanding</span>;
  }
  const isUp = deltaPct > 0;
  const isDown = deltaPct < 0;
  const Icon = isUp ? ArrowUpRight : isDown ? ArrowDownRight : null;
  const colorClass = isUp
    ? 'text-emerald-700'
    : isDown
      ? 'text-rose-700'
      : 'text-slate-500';
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-medium tabular-nums ${colorClass}`}>
      {Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />}
      <span>
        {isUp ? '+' : ''}
        {deltaPct.toFixed(1)}% vs periode lalu
      </span>
    </span>
  );
}

function KpiCard({
  label,
  value,
  subtext,
  deltaPct,
  tone = 'default',
  onClick,
}: {
  label: string;
  value: string;
  subtext?: string;
  deltaPct?: number | null;
  tone?: 'default' | 'positive' | 'warning' | 'danger';
  onClick?: () => void;
}) {
  const valueTone =
    tone === 'positive'
      ? 'text-emerald-800'
      : tone === 'warning'
        ? 'text-amber-700'
        : tone === 'danger'
          ? 'text-rose-700'
          : 'text-slate-900';

  const inner = (
    <>
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-1.5 font-mono text-2xl font-semibold tracking-tight tabular-nums ${valueTone}`}>
        {value}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
        {subtext ? <span className="truncate">{subtext}</span> : <span />}
        {deltaPct !== undefined && <DeltaBadge deltaPct={deltaPct} />}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="glass-tile w-full rounded-[18px] p-4 text-left"
      >
        {inner}
      </button>
    );
  }

  return (
    <div className="glass-tile rounded-[18px] p-4">{inner}</div>
  );
}

function formatWibDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

export function DashboardPage({
  user,
  onNavigate,
}: {
  user: AuthUser;
  onNavigate: (route: ActiveRoute) => void;
}) {
  const [preset, setPreset] = useState<AnalyticsPreset>('30d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [appliedCustom, setAppliedCustom] = useState<{ startDate: string; endDate: string } | null>(null);

  const [analytics, setAnalytics] = useState<AnalyticsResponse | null>(null);
  const [summary, setSummary] = useState<FoundationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);

  const loadAnalytics = useCallback(
    async (
      targetPreset: AnalyticsPreset,
      customRange: { startDate: string; endDate: string } | null,
      isInitial = false,
    ) => {
      if (isInitial) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      setFilterError(null);
      try {
        const data = await api.getDashboardAnalytics(
          targetPreset === 'custom' && customRange
            ? { preset: 'custom', startDate: customRange.startDate, endDate: customRange.endDate }
            : { preset: targetPreset },
        );
        setAnalytics(data);
        setError(null);
        if (targetPreset !== 'custom') {
          setCustomStart(data.period.startDate);
          setCustomEnd(data.period.endDate);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Gagal memuat analitik dashboard.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [],
  );

  const loadFoundationSummary = useCallback(async () => {
    try {
      const data = await api.getFoundationSummary();
      setSummary(data);
    } catch {
      // Non-critical secondary context (recent logs & business rules)
    }
  }, []);

  useEffect(() => {
    void loadFoundationSummary();
  }, [loadFoundationSummary]);

  useEffect(() => {
    if (preset === 'custom') {
      if (!appliedCustom) return;
      void loadAnalytics('custom', appliedCustom, !analytics);
      return;
    }
    void loadAnalytics(preset, null, !analytics);
  }, [preset, appliedCustom, loadAnalytics]);

  const handleSelectPreset = (next: AnalyticsPreset) => {
    setFilterError(null);
    if (next === 'custom') {
      const start = customStart || analytics?.period.startDate || '';
      const end = customEnd || analytics?.period.endDate || '';
      setCustomStart(start);
      setCustomEnd(end);
      setPreset('custom');
      return;
    }
    setAppliedCustom(null);
    setPreset(next);
  };

  const handleApplyCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customStart || !customEnd) {
      setFilterError('Pilih tanggal mulai dan tanggal akhir terlebih dahulu.');
      return;
    }
    setFilterError(null);
    setAppliedCustom({ startDate: customStart, endDate: customEnd });
  };

  const handleManualRefresh = () => {
    void loadFoundationSummary();
    if (preset === 'custom' && appliedCustom) {
      void loadAnalytics('custom', appliedCustom, false);
    } else if (preset !== 'custom') {
      void loadAnalytics(preset, null, false);
    }
  };

  if (loading && !analytics) {
    return (
      <div className="space-y-6">
        <GlassPanel className="p-6">
          <SkeletonRows rows={4} />
        </GlassPanel>
        <div className="grid gap-6 lg:grid-cols-2">
          <GlassPanel className="p-6">
            <SkeletonRows rows={5} />
          </GlassPanel>
          <GlassPanel className="p-6">
            <SkeletonRows rows={5} />
          </GlassPanel>
        </div>
      </div>
    );
  }

  if (error && !analytics) {
    return (
      <div className="space-y-4">
        <ErrorBanner message={error} />
        <button
          type="button"
          onClick={handleManualRefresh}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          <span>Coba Muat Ulang</span>
        </button>
      </div>
    );
  }

  const scope = analytics?.scope;
  const period = analytics?.period;
  const sales = analytics?.sales ?? null;
  const inventory = analytics?.inventory ?? null;
  const purchasing = analytics?.purchasing ?? null;
  const financial = analytics?.financial ?? null;
  const settings = summary?.settings ?? {};

  const periodRangeLabel = period
    ? period.startDate === period.endDate
      ? formatFullDateId(period.startDate)
      : `${formatShortDateId(period.startDate)} – ${formatFullDateId(period.endDate)} (${period.dayCount} hari)`
    : '';

  const peakHour = sales
    ? sales.hourlySeries.reduce(
        (best, cur) => (cur.txCount > best.txCount ? cur : best),
        sales.hourlySeries[0]!,
      )
    : null;

  return (
    <div className="space-y-6">
      {/* Header & Period Filter Toolbar */}
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <p className="text-xs font-medium text-teal-800">
              {analytics?.outletName || settings['outlet_name'] || 'Gavii'} · Analitik {scope?.roleLabel ?? user.roleName}
            </p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">
              Selamat datang, {user.fullName}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {scope?.isPersonalSalesScope
                ? 'Menampilkan ringkasan dan grafik transaksi pribadi atas nama akun Anda.'
                : scope?.canViewFinancial
                  ? 'Ringkasan performa bisnis, laba rugi, saldo kas, penjualan, stok, dan pembelian aktual.'
                  : scope?.canViewSales
                    ? 'Ringkasan operasional outlet: tren penjualan, jam sibuk, produk terlaris, dan status stok.'
                    : 'Ringkasan persediaan bahan baku, mutasi stok, stok menipis, dan pembelian supplier.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {hasPermission(user.permissions, 'pos.access') && (
              <button
                type="button"
                onClick={() => onNavigate('pos')}
                className="glass-btn-primary inline-flex min-h-[38px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0"
              >
                <span>Buka POS</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            {hasPermission(user.permissions, 'inventory.manage') && !hasPermission(user.permissions, 'pos.access') && (
              <button
                type="button"
                onClick={() => onNavigate('inventory')}
                className="glass-btn-primary inline-flex min-h-[38px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0"
              >
                <span>Kelola Stok</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            {(hasPermission(user.permissions, 'finance.view') ||
              hasPermission(user.permissions, 'finance.manage')) && (
              <button
                type="button"
                onClick={() => onNavigate('finance')}
                className="glass-btn-secondary inline-flex min-h-[38px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-medium whitespace-nowrap shrink-0"
              >
                <span>Jurnal &amp; Kas</span>
              </button>
            )}
            {(hasPermission(user.permissions, 'reports.financial') ||
              hasPermission(user.permissions, 'reports.view')) && (
              <button
                type="button"
                onClick={() => onNavigate('reports')}
                className="glass-btn-secondary inline-flex min-h-[38px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-medium whitespace-nowrap shrink-0"
              >
                <span>Laporan</span>
              </button>
            )}
          </div>
        </div>

        {/* Filter Bar */}
        <div className="mt-5 flex flex-col gap-3 border-t border-slate-900/[0.06] pt-4 xl:flex-row xl:items-center xl:justify-between">
          <div className="glass-segmented inline-flex flex-wrap items-center gap-0.5 w-fit" role="group" aria-label="Filter periode analitik">
            {PRESET_OPTIONS.map((opt) => {
              const active = preset === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  data-active={active ? 'true' : 'false'}
                  onClick={() => handleSelectPreset(opt.value)}
                  className="glass-segmented-item min-h-[32px] px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
            <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">{periodRangeLabel} · WIB</span>
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              title="Muat ulang data analitik"
              className="glass-btn-secondary inline-flex min-h-[32px] items-center gap-1.5 rounded-xl px-3 py-1 text-xs font-medium disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Muat Ulang</span>
            </button>
          </div>
        </div>

        {preset === 'custom' && (
          <form
            onSubmit={handleApplyCustom}
            className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-slate-900/[0.06] bg-white/60 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]"
          >
            <div>
              <label htmlFor="analytics-start-date" className="block text-[11px] font-medium text-slate-600">
                Dari Tanggal (WIB)
              </label>
              <input
                id="analytics-start-date"
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="mt-1 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="analytics-end-date" className="block text-[11px] font-medium text-slate-600">
                Sampai Tanggal (WIB)
              </label>
              <input
                id="analytics-end-date"
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="mt-1 min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900"
              />
            </div>
            <button
              type="submit"
              className="min-h-[36px] rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              Terapkan Rentang
            </button>
            {filterError && <p className="text-xs font-medium text-rose-700">{filterError}</p>}
          </form>
        )}

        {error && analytics && (
          <div className="mt-4">
            <ErrorBanner message={error} />
          </div>
        )}
      </GlassPanel>

      {/* Main Content (subtle opacity shift while refreshing) */}
      <div className={`space-y-6 transition-opacity ${refreshing ? 'opacity-70' : 'opacity-100'}`}>
        {/* 1. Primary Role-Scoped KPI Strip */}
        {financial && sales && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                label="Pendapatan Bersih (GL)"
                value={formatSignedIdr(financial.totals.netRevenueIdr)}
                subtext={`POS bersih ${formatSignedIdr(sales.totals.netSalesIdr)}`}
                deltaPct={financial.totals.revenueDeltaPct}
                onClick={() => onNavigate('reports')}
              />
              <KpiCard
                label="Laba Kotor"
                value={formatSignedIdr(financial.totals.grossProfitIdr)}
                subtext={
                  financial.totals.grossMarginPct !== null
                    ? `Margin kotor ${financial.totals.grossMarginPct.toFixed(1)}% · HPP ${formatSignedIdr(financial.totals.totalCogsIdr)}`
                    : `HPP ${formatSignedIdr(financial.totals.totalCogsIdr)}`
                }
                tone={financial.totals.grossProfitIdr < 0 ? 'danger' : 'default'}
                onClick={() => onNavigate('hpp')}
              />
              <KpiCard
                label="Laba Bersih (GL)"
                value={formatSignedIdr(financial.totals.netProfitIdr)}
                subtext={
                  financial.totals.netMarginPct !== null
                    ? `Margin bersih ${financial.totals.netMarginPct.toFixed(1)}% · Beban ${formatSignedIdr(financial.totals.totalExpensesIdr)}`
                    : `Beban ${formatSignedIdr(financial.totals.totalExpensesIdr)}`
                }
                deltaPct={financial.totals.netProfitDeltaPct}
                tone={
                  financial.totals.netProfitIdr > 0
                    ? 'positive'
                    : financial.totals.netProfitIdr < 0
                      ? 'danger'
                      : 'default'
                }
                onClick={() => onNavigate('reports')}
              />
              <KpiCard
                label="Total Saldo Kas & Bank"
                value={formatSignedIdr(financial.totals.totalCashBalanceIdr)}
                subtext={`Arus bersih ${formatSignedIdr(financial.totals.totalInflowIdr - financial.totals.totalOutflowIdr)}`}
                onClick={() => onNavigate('finance')}
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <KpiCard
                label="Transaksi POS Selesai"
                value={sales.totals.completedCount.toLocaleString('id-ID')}
                subtext={`Rata-rata ${formatSignedIdr(sales.totals.avgOrderValueIdr)}`}
                deltaPct={sales.totals.completedDeltaPct}
              />
              <KpiCard
                label="Void & Refund"
                value={(sales.totals.voidedCount + sales.totals.refundedCount).toLocaleString('id-ID')}
                subtext={`Retur ${formatSignedIdr(sales.totals.returnsIdr)}`}
                tone={sales.totals.voidedCount + sales.totals.refundedCount > 0 ? 'warning' : 'default'}
              />
              {inventory && (
                <KpiCard
                  label="Stok Menipis / Habis"
                  value={inventory.totals.lowStockCount.toLocaleString('id-ID')}
                  subtext={`${inventory.totals.outOfStockCount} habis · dari ${inventory.totals.activeIngredients} bahan`}
                  tone={
                    inventory.totals.outOfStockCount > 0
                      ? 'danger'
                      : inventory.totals.lowStockCount > 0
                        ? 'warning'
                        : 'default'
                  }
                  onClick={() => onNavigate('inventory')}
                />
              )}
              {purchasing && (
                <KpiCard
                  label="Hutang PO Diterima"
                  value={formatSignedIdr(purchasing.totals.totalOutstandingPayableIdr)}
                  subtext={`${purchasing.totals.pendingPoCount} PO aktif belum selesai`}
                  tone={purchasing.totals.totalOutstandingPayableIdr > 0 ? 'warning' : 'default'}
                  onClick={() => onNavigate('purchasing')}
                />
              )}
            </div>
          </div>
        )}

        {/* Manager KPI Strip (outlet sales + gross profit, no GL net profit/cash) */}
        {!financial && sales && !scope?.isPersonalSalesScope && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Penjualan Bersih"
              value={formatSignedIdr(sales.totals.netSalesIdr)}
              subtext={`Penerimaan bruto ${formatSignedIdr(sales.totals.grossReceiptsIdr)}`}
              deltaPct={sales.totals.netSalesDeltaPct}
            />
            {sales.totals.grossProfitIdr !== null ? (
              <KpiCard
                label="Laba Kotor"
                value={formatSignedIdr(sales.totals.grossProfitIdr)}
                subtext={
                  sales.totals.grossMarginPct !== null
                    ? `Margin ${sales.totals.grossMarginPct.toFixed(1)}% · HPP ${formatSignedIdr(sales.totals.totalHppIdr ?? 0)}`
                    : `HPP ${formatSignedIdr(sales.totals.totalHppIdr ?? 0)}`
                }
                deltaPct={sales.totals.grossProfitDeltaPct}
              />
            ) : (
              <KpiCard
                label="Rata-rata Transaksi"
                value={formatSignedIdr(sales.totals.avgOrderValueIdr)}
                subtext={`Diskon ${formatSignedIdr(sales.totals.discountIdr)}`}
              />
            )}
            <KpiCard
              label="Transaksi Selesai"
              value={sales.totals.completedCount.toLocaleString('id-ID')}
              subtext={`AOV ${formatSignedIdr(sales.totals.avgOrderValueIdr)} · ${sales.totals.voidedCount + sales.totals.refundedCount} retur/void`}
              deltaPct={sales.totals.completedDeltaPct}
            />
            {inventory && (
              <KpiCard
                label="Stok Menipis / Habis"
                value={inventory.totals.lowStockCount.toLocaleString('id-ID')}
                subtext={
                  inventory.totals.totalValuationIdr !== null
                    ? `Valuasi ${formatSignedIdr(inventory.totals.totalValuationIdr)}`
                    : `dari ${inventory.totals.activeIngredients} bahan`
                }
                tone={
                  inventory.totals.outOfStockCount > 0
                    ? 'danger'
                    : inventory.totals.lowStockCount > 0
                      ? 'warning'
                      : 'default'
                }
                onClick={() => onNavigate('inventory')}
              />
            )}
          </div>
        )}

        {/* Kasir Personal KPI Strip */}
        {!financial && sales && scope?.isPersonalSalesScope && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Penjualan Pribadi Saya"
              value={formatSignedIdr(sales.totals.netSalesIdr)}
              subtext={`Di luar pajak ${formatSignedIdr(sales.totals.taxIdr)}`}
              deltaPct={sales.totals.netSalesDeltaPct}
            />
            <KpiCard
              label="Transaksi Saya"
              value={sales.totals.completedCount.toLocaleString('id-ID')}
              subtext={`${sales.totals.voidedCount + sales.totals.refundedCount} void/refund`}
              deltaPct={sales.totals.completedDeltaPct}
            />
            <KpiCard
              label="Rata-rata Transaksi (AOV)"
              value={formatSignedIdr(sales.totals.avgOrderValueIdr)}
              subtext={`Diskon ${formatSignedIdr(sales.totals.discountIdr)}`}
            />
            <KpiCard
              label="Shift Kasir Saya"
              value={sales.shiftSummary.openCount > 0 ? 'Shift Terbuka' : 'Belum Dibuka'}
              subtext={
                sales.shiftSummary.latestShiftCode
                  ? `${sales.shiftSummary.latestShiftCode} · ${formatWibDateTime(sales.shiftSummary.latestOpenedAt)}`
                  : 'Buka shift di Terminal POS'
              }
              tone={sales.shiftSummary.openCount > 0 ? 'positive' : 'default'}
              onClick={() => onNavigate('pos')}
            />
          </div>
        )}

        {/* Inventory Staff KPI Strip (zero sales/profit/financial leakage) */}
        {!sales && inventory && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <KpiCard
              label="Nilai Persediaan"
              value={
                inventory.totals.totalValuationIdr !== null
                  ? formatSignedIdr(inventory.totals.totalValuationIdr)
                  : '-'
              }
              subtext={`${inventory.totals.activeIngredients} bahan baku aktif`}
              onClick={() => onNavigate('inventory')}
            />
            <KpiCard
              label="Stok Menipis / Habis"
              value={inventory.totals.lowStockCount.toLocaleString('id-ID')}
              subtext={`${inventory.totals.outOfStockCount} habis total`}
              tone={
                inventory.totals.outOfStockCount > 0
                  ? 'danger'
                  : inventory.totals.lowStockCount > 0
                    ? 'warning'
                    : 'default'
              }
              onClick={() => onNavigate('inventory')}
            />
            <KpiCard
              label="Mutasi Stok Periode Ini"
              value={inventory.totals.movementCountInRange.toLocaleString('id-ID')}
              subtext={`${inventory.totals.opnameCountInRange} sesi stock opname`}
              onClick={() => onNavigate('inventory')}
            />
            {purchasing && (
              <KpiCard
                label="PO Menunggu Penerimaan"
                value={purchasing.totals.pendingPoCount.toLocaleString('id-ID')}
                subtext={`Nilai PO periode ${formatSignedIdr(purchasing.totals.totalPoValueIdr)}`}
                tone={purchasing.totals.pendingPoCount > 0 ? 'warning' : 'default'}
                onClick={() => onNavigate('purchasing')}
              />
            )}
          </div>
        )}

        {/* 2. Primary Charts Row: Financial P&L Trend OR Sales Trend */}
        {financial && (
          <div className="grid gap-6 lg:grid-cols-12">
            <GlassPanel className="p-6 lg:col-span-8">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Tren Pendapatan, HPP, Beban &amp; Laba Bersih
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Bersumber langsung dari jurnal akuntansi double-entry (General Ledger).
                  </p>
                </div>
              </div>
              <TrendAreaChart
                ariaLabel="Grafik tren pendapatan bersih, HPP, beban, dan laba bersih harian"
                labels={financial.dailySeries.map((d) => formatShortDateId(d.dateYmd))}
                tooltipTitles={financial.dailySeries.map((d) => formatFullDateId(d.dateYmd))}
                series={[
                  {
                    key: 'revenue',
                    label: 'Pendapatan',
                    color: '#0f766e',
                    fillColor: '#0f766e',
                    values: financial.dailySeries.map((d) => d.revenueIdr),
                  },
                  {
                    key: 'netProfit',
                    label: 'Laba Bersih',
                    color: '#0284c7',
                    values: financial.dailySeries.map((d) => d.netProfitIdr),
                  },
                  {
                    key: 'cogs',
                    label: 'HPP',
                    color: '#d97706',
                    dashed: true,
                    values: financial.dailySeries.map((d) => d.cogsIdr),
                  },
                  {
                    key: 'expense',
                    label: 'Beban',
                    color: '#e11d48',
                    dashed: true,
                    values: financial.dailySeries.map((d) => d.expenseIdr),
                  },
                ]}
              />
            </GlassPanel>

            <GlassPanel className="p-6 lg:col-span-4">
              <div className="mb-3">
                <h2 className="text-base font-semibold text-slate-900">Komposisi Saldo Kas &amp; Bank</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Posisi saldo akhir per {formatFullDateId(period!.endDate)}.
                </p>
              </div>
              <CompositionBar
                items={financial.cashBalances.map((c) => ({
                  key: `${c.cashAccountId}`,
                  label: c.name,
                  meta: c.coaCode,
                  valueText: formatSignedIdr(c.balanceIdr),
                  sharePct: c.sharePct,
                  amount: c.balanceIdr,
                }))}
                emptyTitle="Belum ada saldo kas/bank"
                emptyDescription="Saldo akan muncul setelah transaksi atau jurnal kas tercatat."
              />
            </GlassPanel>
          </div>
        )}

        {!financial && sales && (
          <div className="grid gap-6 lg:grid-cols-12">
            <GlassPanel className="p-6 lg:col-span-8">
              <div className="mb-3">
                <h2 className="text-base font-semibold text-slate-900">
                  {scope?.isPersonalSalesScope
                    ? 'Tren Penjualan Pribadi'
                    : sales.totals.grossProfitIdr !== null
                      ? 'Tren Penjualan Bersih & Laba Kotor'
                      : 'Tren Penjualan Bersih'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Rekonsiliasi sesuai tanggal kejadian transaksi &amp; retur (WIB).
                </p>
              </div>
              <TrendAreaChart
                ariaLabel="Grafik tren penjualan harian"
                labels={sales.dailySeries.map((d) => formatShortDateId(d.dateYmd))}
                tooltipTitles={sales.dailySeries.map((d) => formatFullDateId(d.dateYmd))}
                series={[
                  {
                    key: 'netSales',
                    label: 'Penjualan Bersih',
                    color: '#0f766e',
                    fillColor: '#0f766e',
                    values: sales.dailySeries.map((d) => d.netSalesIdr),
                  },
                  ...(sales.totals.grossProfitIdr !== null
                    ? [
                        {
                          key: 'grossProfit',
                          label: 'Laba Kotor',
                          color: '#0284c7',
                          values: sales.dailySeries.map((d) => d.grossProfitIdr ?? 0),
                        },
                      ]
                    : []),
                ]}
              />
            </GlassPanel>

            <GlassPanel className="p-6 lg:col-span-4">
              <div className="mb-3">
                <h2 className="text-base font-semibold text-slate-900">Metode Pembayaran</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Bersih setelah dikurangi void/refund periode ini.
                </p>
              </div>
              <CompositionBar
                items={sales.byPaymentMethod.map((m) => ({
                  key: m.method,
                  label: formatPaymentMethodLabel(m.method),
                  meta: `${m.txCount} tx`,
                  valueText: formatSignedIdr(m.totalIdr),
                  sharePct: m.sharePct,
                  amount: m.totalIdr,
                }))}
                emptyTitle="Belum ada pembayaran"
                emptyDescription="Selesaikan transaksi di Terminal POS untuk melihat distribusi pembayaran."
              />
            </GlassPanel>
          </div>
        )}

        {/* 3. Sales Detail Charts Row */}
        {sales && (
          <div className="grid gap-6 lg:grid-cols-12">
            <GlassPanel className="p-6 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Jam Sibuk Transaksi (WIB)</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Jumlah transaksi selesai per jam (00:00 – 23:00 WIB).
                  </p>
                </div>
                {peakHour && peakHour.txCount > 0 && (
                  <p className="text-xs font-medium text-teal-800 tabular-nums">
                    Puncak: {peakHour.label} WIB ({peakHour.txCount} tx)
                  </p>
                )}
              </div>
              <VerticalBarChart
                ariaLabel="Grafik jam sibuk transaksi per jam WIB"
                items={sales.hourlySeries.map((h) => ({
                  label: h.label,
                  value: h.txCount,
                  secondary: h.netSalesIdr,
                }))}
                valueLabel="transaksi"
                secondaryFormatter={(v) => `Omzet ${formatSignedIdr(v)}`}
              />
            </GlassPanel>

            <GlassPanel className="p-6 lg:col-span-5">
              <div className="mb-3">
                <h2 className="text-base font-semibold text-slate-900">
                  {financial ? 'Metode Pembayaran POS' : 'Penjualan per Kategori'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {financial
                    ? 'Bersih setelah dikurangi void/refund periode ini.'
                    : 'Kontribusi pendapatan berdasarkan kategori produk.'}
                </p>
              </div>
              {financial ? (
                <CompositionBar
                  items={sales.byPaymentMethod.map((m) => ({
                    key: m.method,
                    label: formatPaymentMethodLabel(m.method),
                    meta: `${m.txCount} tx`,
                    valueText: formatSignedIdr(m.totalIdr),
                    sharePct: m.sharePct,
                    amount: m.totalIdr,
                  }))}
                  emptyTitle="Belum ada pembayaran POS"
                  emptyDescription="Selesaikan transaksi di Terminal POS untuk melihat distribusi metode pembayaran."
                />
              ) : (
                <RankedBarList
                  items={sales.byCategory.map((c) => ({
                    key: c.categoryName,
                    label: c.categoryName,
                    subtitle: `${c.qtySold} item`,
                    valueText: formatSignedIdr(c.revenueIdr),
                    sharePct: c.sharePct,
                    value: c.revenueIdr,
                  }))}
                  emptyTitle="Belum ada kategori terjual"
                  emptyDescription="Data kategori akan muncul otomatis setelah transaksi selesai."
                />
              )}
            </GlassPanel>
          </div>
        )}

        {/* 4. Top Products & Expenses / Categories */}
        {(sales || financial) && (
          <div className="grid gap-6 lg:grid-cols-12">
            {sales && (
              <GlassPanel className={`p-6 ${financial ? 'lg:col-span-6' : 'lg:col-span-12'}`}>
                <div className="mb-3">
                  <h2 className="text-base font-semibold text-slate-900">
                    {scope?.isPersonalSalesScope ? 'Produk Terlaris yang Anda Layani' : 'Produk Terlaris'}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Top 8 produk &amp; varian berdasarkan nilai penjualan periode ini.
                  </p>
                </div>
                <RankedBarList
                  items={sales.topProducts.map((p, idx) => ({
                    key: `${p.productId}-${p.variantName ?? 'base'}-${idx}`,
                    label: p.variantName ? `${p.productName} (${p.variantName})` : p.productName,
                    subtitle: `${p.qtySold} pcs`,
                    valueText: formatSignedIdr(p.revenueIdr),
                    sharePct: p.sharePct,
                    value: p.revenueIdr,
                  }))}
                  emptyTitle="Belum ada produk terjual"
                  emptyDescription="Transaksi selesai akan ditampilkan sebagai peringkat produk terlaris."
                />
              </GlassPanel>
            )}

            {financial && (
              <GlassPanel className="p-6 lg:col-span-6">
                <div className="mb-3">
                  <h2 className="text-base font-semibold text-slate-900">Rincian Beban Operasional</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Akun beban (6xxx) periode ini · Total {formatSignedIdr(financial.totals.totalExpensesIdr)}.
                  </p>
                </div>
                <RankedBarList
                  barColorClass="bg-rose-600"
                  items={financial.expensesByAccount.map((e) => ({
                    key: e.accountId,
                    label: e.name,
                    subtitle: e.code,
                    valueText: formatSignedIdr(e.amountIdr),
                    sharePct: e.sharePct,
                    value: e.amountIdr,
                  }))}
                  emptyTitle="Belum ada beban operasional"
                  emptyDescription="Catat beban di menu Keuangan untuk memantau distribusi biaya operasional."
                />
              </GlassPanel>
            )}
          </div>
        )}

        {/* 5. Inventory & Purchasing Analytics Row */}
        {inventory && (
          <div className="grid gap-6 lg:grid-cols-12">
            <GlassPanel className="p-6 lg:col-span-7">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Pergerakan Stok Harian</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Frekuensi catatan mutasi stok ({inventory.totals.movementCountInRange} catatan pada periode ini).
                  </p>
                </div>
                {inventory.totals.totalValuationIdr !== null && (
                  <p className="text-xs font-medium text-slate-700 tabular-nums">
                    Valuasi stok: {formatSignedIdr(inventory.totals.totalValuationIdr)}
                  </p>
                )}
              </div>
              <StackedMovementChart
                ariaLabel="Grafik pergerakan stok harian masuk, pemakaian POS, dan keluar"
                labels={inventory.dailyMovementSeries.map((d) => formatShortDateId(d.dateYmd))}
                tooltipTitles={inventory.dailyMovementSeries.map((d) => formatFullDateId(d.dateYmd))}
                inCounts={inventory.dailyMovementSeries.map((d) => d.inCount)}
                saleCounts={inventory.dailyMovementSeries.map((d) => d.saleDeductionCount)}
                outCounts={inventory.dailyMovementSeries.map((d) => d.outCount)}
              />
            </GlassPanel>

            <GlassPanel className="p-6 lg:col-span-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">Bahan Paling Banyak Dipakai</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Dari pengurangan resep otomatis POS.
                  </p>
                </div>
              </div>
              <RankedBarList
                barColorClass="bg-amber-600"
                items={inventory.topConsumedIngredients.map((c) => ({
                  key: c.ingredientId,
                  label: c.name,
                  subtitle: `${c.consumedQtyBase.toLocaleString('id-ID')} ${c.baseUnitCode}`,
                  valueText:
                    c.totalCostIdr !== null
                      ? formatSignedIdr(c.totalCostIdr)
                      : `${c.usageCount}x pakai`,
                  sharePct: 0,
                  value: c.totalCostIdr !== null ? c.totalCostIdr : c.usageCount,
                }))}
                emptyTitle="Belum ada pemakaian bahan POS"
                emptyDescription="Pemakaian otomatis bahan akan dirangkum saat pesanan beresep selesai."
              />
            </GlassPanel>
          </div>
        )}

        {(inventory || purchasing) && (
          <div className="grid gap-6 lg:grid-cols-12">
            {inventory && (
              <GlassPanel className={`p-6 ${purchasing ? 'lg:col-span-6' : 'lg:col-span-12'}`}>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Peringatan Stok Menipis / Habis</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {inventory.totals.lowStockCount} bahan perlu perhatian segera.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('inventory')}
                    className="text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap shrink-0"
                  >
                    Kelola stok
                  </button>
                </div>

                {inventory.lowStockItems.length === 0 ? (
                  <div className="flex min-h-[150px] flex-col items-center justify-center rounded-xl border border-dashed border-emerald-200 bg-emerald-50/40 px-4 py-6 text-center">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden="true" />
                    <p className="mt-2 text-sm font-medium text-emerald-900">Semua stok berada di atas batas minimum</p>
                    <p className="mt-0.5 text-xs text-emerald-700">Tidak ada bahan baku yang perlu dipesan ulang saat ini.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200/80 text-slate-500">
                        <tr>
                          <th className="py-2 pr-3 font-medium">Bahan</th>
                          <th className="py-2 px-2 text-right font-medium">Sisa</th>
                          <th className="py-2 px-2 text-right font-medium">Min</th>
                          <th className="py-2 pl-2 text-right font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200/60">
                        {inventory.lowStockItems.map((item) => (
                          <tr key={item.id}>
                            <td className="py-2 pr-3">
                              <p className="font-medium text-slate-900">{item.name}</p>
                              <p className="text-[11px] text-slate-500">{item.sku}</p>
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-900">
                              {item.currentStock.toLocaleString('id-ID')} {item.baseUnitCode}
                            </td>
                            <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-500">
                              {item.minimumStock.toLocaleString('id-ID')}
                            </td>
                            <td className="py-2 pl-2 text-right whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1 font-medium ${
                                  item.isOutOfStock ? 'text-rose-700' : 'text-amber-700'
                                }`}
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
                                {item.isOutOfStock ? 'Habis' : 'Menipis'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {inventory.movementsByType.length > 0 && (
                  <div className="mt-4 border-t border-slate-200/70 pt-3">
                    <p className="mb-2 text-[11px] font-medium text-slate-500">Ringkasan Jenis Mutasi</p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 tabular-nums">
                      {inventory.movementsByType.map((m) => (
                        <span key={m.movementType}>
                          <span className="font-medium text-slate-800">{formatMovementTypeLabel(m.movementType)}</span>:{' '}
                          {m.count}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </GlassPanel>
            )}

            {purchasing && (
              <GlassPanel className={`p-6 ${inventory ? 'lg:col-span-6' : 'lg:col-span-12'}`}>
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">Pembelian &amp; Supplier Utama</h2>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {purchasing.totals.poCount} PO dibuat pada periode ini · {purchasing.totals.pendingPoCount} PO aktif.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('purchasing')}
                    className="text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap shrink-0"
                  >
                    Buka PO
                  </button>
                </div>

                <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <div className="rounded-lg border border-slate-200/70 bg-slate-50/70 p-2.5">
                    <p className="text-[11px] text-slate-500">Nilai PO</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {formatSignedIdr(purchasing.totals.totalPoValueIdr)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200/70 bg-slate-50/70 p-2.5">
                    <p className="text-[11px] text-slate-500">Barang Diterima</p>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                      {formatSignedIdr(purchasing.totals.totalReceivedValueIdr)}
                    </p>
                  </div>
                  <div className="col-span-2 rounded-lg border border-slate-200/70 bg-slate-50/70 p-2.5 sm:col-span-1">
                    <p className="text-[11px] text-slate-500">Hutang Belum Lunas</p>
                    <p
                      className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${
                        purchasing.totals.totalOutstandingPayableIdr > 0 ? 'text-amber-700' : 'text-slate-900'
                      }`}
                    >
                      {formatSignedIdr(purchasing.totals.totalOutstandingPayableIdr)}
                    </p>
                  </div>
                </div>

                <RankedBarList
                  barColorClass="bg-sky-600"
                  items={purchasing.bySupplier.map((s) => ({
                    key: s.supplierId,
                    label: s.supplierName,
                    subtitle: `${s.poCount} PO`,
                    valueText: formatSignedIdr(s.totalOrderedIdr),
                    sharePct: s.sharePct,
                    value: s.totalOrderedIdr,
                  }))}
                  emptyTitle="Belum ada pesanan supplier"
                  emptyDescription="Buat Purchase Order untuk memantau komposisi belanja per supplier."
                />
              </GlassPanel>
            )}
          </div>
        )}
      </div>

      {/* Footer Context: Roadmap & Recent Activity */}
      <div className="grid gap-6 lg:grid-cols-12">
        <GlassPanel className="p-6 lg:col-span-7">
          <h2 className="text-base font-semibold text-slate-900">Peta Jalan Pengembangan (PRD Bab 12)</h2>
          <p className="mt-1 text-xs text-slate-500">
            Implementasi dilakukan bertahap dan teruji sebelum berlanjut ke fase berikutnya.
          </p>

          <div className="mt-4 divide-y divide-slate-200/70">
            {ROADMAP_PHASES.map((item) => (
              <div key={item.phase} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="flex items-start gap-3">
                  {item.done ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  ) : (
                    <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                  )}
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{item.phase}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{item.detail}</p>
                  </div>
                </div>
                <span
                  className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                    item.done ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  {item.status}
                </span>
              </div>
            ))}
          </div>
        </GlassPanel>

        <GlassPanel className="p-6 lg:col-span-5">
          <h2 className="text-base font-semibold text-slate-900">Aturan Bisnis &amp; Aktivitas Terbaru</h2>
          <div className="mt-3 space-y-2 border-b border-slate-200/80 pb-4 text-xs text-slate-600">
            <div className="flex items-center justify-between">
              <span>Metode Penilaian Stok &amp; HPP</span>
              <span className="font-semibold text-slate-900">Weighted Average</span>
            </div>
            <div className="flex items-center justify-between">
              <span>Kebijakan Stok Negatif POS</span>
              <span className="font-semibold text-slate-900">
                {settings['allow_negative_stock'] === 'true' ? 'Izinkan (Peringatan)' : 'Tolak Transaksi'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Pajak Restoran / PB1</span>
              <span className="font-semibold text-slate-900 tabular-nums">
                {settings['tax_enabled'] === 'true'
                  ? `Aktif (${settings['tax_rate_percent'] ?? '0'}%)`
                  : 'Nonaktif (0%)'}
              </span>
            </div>
          </div>

          <div className="mt-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-500">Aktivitas Terakhir</p>
              {hasPermission(user.permissions, 'audit.view') && (
                <button
                  type="button"
                  onClick={() => onNavigate('audit')}
                  className="text-xs font-medium text-teal-700 hover:text-teal-900"
                >
                  Lihat semua
                </button>
              )}
            </div>

            {summary && summary.recentLogs.length > 0 ? (
              <div className="mt-3 space-y-2.5">
                {summary.recentLogs.map((log) => (
                  <div key={log.id} className="rounded-xl border border-slate-200/70 bg-white/75 p-3">
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-medium text-slate-800">{log.actor_name}</span>
                      <span className="font-mono tabular-nums">
                        {new Date(log.created_at).toLocaleTimeString('id-ID', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{log.summary}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="mt-3 text-xs text-slate-500">Belum ada catatan aktivitas.</p>
            )}
          </div>
        </GlassPanel>
      </div>
    </div>
  );
}
