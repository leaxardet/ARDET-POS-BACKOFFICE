import { useCallback, useEffect, useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { api } from '../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../components/LiquidGlass.tsx';
import { ACCOUNT_TYPE_LABELS, escapeCsvCell, JOURNAL_SOURCE_LABELS } from '../lib/accounting.ts';
import { formatIdr, getJakartaDateIso } from '../lib/masterData.ts';
import { hasAnyPermission, hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type {
  AccountItem,
  BalanceSheetReport,
  CashFlowReport,
  GeneralLedgerReport,
  InventorySummaryReport,
  ProfitLossReport,
  PurchasingSummaryReport,
  SalesSummaryReport,
  TrialBalanceReport,
} from '../types/financial.ts';

type ReportTab =
  | 'sales'
  | 'inventory'
  | 'purchasing'
  | 'ledger'
  | 'trial_balance'
  | 'profit_loss'
  | 'balance_sheet'
  | 'cash_flow';

function downloadCsv(filename: string, headers: string[], rows: Array<Array<unknown>>) {
  const csv = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ReportsPage({ currentUser }: { currentUser: AuthUser }) {
  const canFinancial = hasPermission(currentUser.permissions, 'reports.financial');
  const canPurchasing = hasAnyPermission(currentUser.permissions, [
    'purchasing.view',
    'purchasing.manage',
    'reports.financial',
  ]);
  const canInventory = hasAnyPermission(currentUser.permissions, [
    'reports.view',
    'inventory.view',
    'inventory.manage',
  ]);

  const today = getJakartaDateIso();
  const [startDate, setStartDate] = useState(`${today.slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(today);
  const [tab, setTab] = useState<ReportTab>(canFinancial ? 'profit_loss' : 'sales');

  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [ledgerAccountId, setLedgerAccountId] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [salesReport, setSalesReport] = useState<SalesSummaryReport | null>(null);
  const [inventoryReport, setInventoryReport] = useState<InventorySummaryReport | null>(null);
  const [purchasingReport, setPurchasingReport] = useState<PurchasingSummaryReport | null>(null);
  const [ledgerReport, setLedgerReport] = useState<GeneralLedgerReport | null>(null);
  const [trialBalance, setTrialBalance] = useState<TrialBalanceReport | null>(null);
  const [profitLoss, setProfitLoss] = useState<ProfitLossReport | null>(null);
  const [balanceSheet, setBalanceSheet] = useState<BalanceSheetReport | null>(null);
  const [cashFlow, setCashFlow] = useState<CashFlowReport | null>(null);

  useEffect(() => {
    if (!canFinancial) return;
    api
      .getAccounts()
      .then((res) => {
        setAccounts(res.accounts);
        setLedgerAccountId((prev) => prev || (res.accounts[0] ? String(res.accounts[0].id) : ''));
      })
      .catch(() => {
        // Non-blocking fallback
      });
  }, [canFinancial]);

  const loadActiveReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'sales') {
        setSalesReport(await api.getSalesSummaryReport({ startDate, endDate }));
      } else if (tab === 'inventory') {
        setInventoryReport(await api.getInventorySummaryReport({ startDate, endDate }));
      } else if (tab === 'purchasing') {
        setPurchasingReport(await api.getPurchasingSummaryReport({ startDate, endDate }));
      } else if (tab === 'ledger') {
        setLedgerReport(
          await api.getGeneralLedgerReport({
            startDate,
            endDate,
            accountId: ledgerAccountId ? Number(ledgerAccountId) : undefined,
          }),
        );
      } else if (tab === 'trial_balance') {
        setTrialBalance(await api.getTrialBalanceReport({ startDate, endDate }));
      } else if (tab === 'profit_loss') {
        setProfitLoss(await api.getProfitLossReport({ startDate, endDate }));
      } else if (tab === 'balance_sheet') {
        setBalanceSheet(await api.getBalanceSheetReport({ endDate }));
      } else if (tab === 'cash_flow') {
        setCashFlow(await api.getCashFlowReport({ startDate, endDate }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat laporan.');
    } finally {
      setLoading(false);
    }
  }, [tab, startDate, endDate, ledgerAccountId]);

  useEffect(() => {
    void loadActiveReport();
  }, [loadActiveReport]);

  function handleExportCsv() {
    if (tab === 'sales' && salesReport) {
      downloadCsv(
        `gavii-penjualan-${startDate}-${endDate}.csv`,
        ['Produk', 'Varian', 'Qty Terjual', 'Pendapatan (Rp)'],
        salesReport.topProducts.map((p) => [p.productName, p.variantName ?? '', p.qtySold, p.revenueIdr]),
      );
    } else if (tab === 'inventory' && inventoryReport) {
      downloadCsv(
        `gavii-stok-${endDate}.csv`,
        ['SKU', 'Bahan', 'Kategori', 'Satuan', 'Stok', 'Minimum', 'Valuasi (Rp)'],
        inventoryReport.items.map((i) => [
          i.sku,
          i.name,
          i.category,
          i.baseUnitCode,
          i.currentStock,
          i.minimumStock,
          i.stockValueIdr ?? '',
        ]),
      );
    } else if (tab === 'purchasing' && purchasingReport) {
      downloadCsv(
        `gavii-purchasing-${startDate}-${endDate}.csv`,
        ['Supplier', 'Jumlah PO', 'Total Pesanan (Rp)', 'Sudah Dibayar (Rp)', 'Sisa Hutang (Rp)'],
        purchasingReport.bySupplier.map((s) => [
          s.supplierName,
          s.poCount,
          s.totalOrderedIdr,
          s.totalPaidIdr,
          s.outstandingIdr,
        ]),
      );
    } else if (tab === 'ledger' && ledgerReport) {
      downloadCsv(
        `gavii-buku-besar-${ledgerReport.account.code}-${startDate}-${endDate}.csv`,
        ['Tanggal', 'No Jurnal', 'Sumber', 'Keterangan', 'Debit (Rp)', 'Kredit (Rp)', 'Saldo (Rp)'],
        ledgerReport.entries.map((e) => [
          e.entryDate,
          e.journalNumber,
          e.sourceType,
          e.description,
          e.debitIdr,
          e.creditIdr,
          e.runningBalanceIdr,
        ]),
      );
    } else if (tab === 'trial_balance' && trialBalance) {
      downloadCsv(
        `gavii-neraca-saldo-${startDate}-${endDate}.csv`,
        ['Kode', 'Nama Akun', 'Tipe', 'Mutasi Debit', 'Mutasi Kredit', 'Saldo Debit', 'Saldo Kredit'],
        trialBalance.rows.map((r) => [
          r.code,
          r.name,
          r.accountType,
          r.totalDebitIdr,
          r.totalCreditIdr,
          r.endingDebitIdr,
          r.endingCreditIdr,
        ]),
      );
    } else if (tab === 'profit_loss' && profitLoss) {
      downloadCsv(
        `gavii-laba-rugi-${startDate}-${endDate}.csv`,
        ['Kelompok', 'Kode', 'Akun', 'Jumlah (Rp)'],
        [
          ...profitLoss.revenueLines.map((l) => ['Pendapatan', l.code, l.name, l.amountIdr]),
          ...profitLoss.contraRevenueLines.map((l) => ['Kontra-Pendapatan', l.code, l.name, -l.amountIdr]),
          ...profitLoss.cogsLines.map((l) => ['HPP', l.code, l.name, -l.amountIdr]),
          ...profitLoss.expenseLines.map((l) => ['Beban', l.code, l.name, -l.amountIdr]),
          ['Ringkasan', '', 'Laba Bersih', profitLoss.netProfitIdr],
        ],
      );
    } else if (tab === 'balance_sheet' && balanceSheet) {
      downloadCsv(
        `gavii-neraca-${balanceSheet.asOfDate}.csv`,
        ['Kelompok', 'Kode', 'Akun', 'Saldo (Rp)'],
        [
          ...balanceSheet.assetLines.map((l) => ['Aset', l.code, l.name, l.amountIdr]),
          ...balanceSheet.liabilityLines.map((l) => ['Liabilitas', l.code, l.name, l.amountIdr]),
          ...balanceSheet.equityLines.map((l) => ['Ekuitas', l.code, l.name, l.amountIdr]),
          ['Ekuitas', '', 'Laba Tahun Berjalan', balanceSheet.currentEarningsIdr],
        ],
      );
    } else if (tab === 'cash_flow' && cashFlow) {
      downloadCsv(
        `gavii-arus-kas-${startDate}-${endDate}.csv`,
        ['Akun Kas/Bank', 'CoA', 'Saldo Awal', 'Kas Masuk', 'Kas Keluar', 'Arus Bersih', 'Saldo Akhir'],
        cashFlow.accounts.map((a) => [
          a.name,
          a.coaCode,
          a.openingBalanceIdr,
          a.inflowIdr,
          a.outflowIdr,
          a.netChangeIdr,
          a.closingBalanceIdr,
        ]),
      );
    }
  }

  const tabs: Array<{ id: ReportTab; label: string; group: 'Keuangan' | 'Operasional' }> = [
    ...(canFinancial
      ? [
          { id: 'profit_loss' as const, label: 'Laba Rugi', group: 'Keuangan' as const },
          { id: 'balance_sheet' as const, label: 'Neraca', group: 'Keuangan' as const },
          { id: 'cash_flow' as const, label: 'Arus Kas', group: 'Keuangan' as const },
          { id: 'trial_balance' as const, label: 'Neraca Saldo', group: 'Keuangan' as const },
          { id: 'ledger' as const, label: 'Buku Besar', group: 'Keuangan' as const },
        ]
      : []),
    { id: 'sales', label: 'Penjualan & Shift', group: 'Operasional' },
    ...(canInventory ? [{ id: 'inventory' as const, label: 'Persediaan', group: 'Operasional' as const }] : []),
    ...(canPurchasing ? [{ id: 'purchasing' as const, label: 'Purchasing & Hutang', group: 'Operasional' as const }] : []),
  ];

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6 print:hidden">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Laporan Operasional &amp; Keuangan</h1>
            <p className="mt-1 text-sm text-slate-600">
              Seluruh laporan dihitung dengan batas hari waktu Indonesia Barat (Asia/Jakarta, WIB) langsung dari
              jurnal dan transaksi aktual.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ekspor CSV</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cetak</span>
            </button>
          </div>
        </div>

        <div className="mt-5 space-y-3 border-t border-slate-200/80 pt-4">
          <div className="flex flex-wrap gap-1.5">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`min-h-[36px] rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  tab === item.id
                    ? 'bg-teal-700 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {tab !== 'balance_sheet' && (
              <div>
                <label htmlFor="rep-start" className="block text-[11px] font-medium text-slate-500">
                  Dari (WIB)
                </label>
                <input
                  id="rep-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="mt-0.5 min-h-[36px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs"
                />
              </div>
            )}
            <div>
              <label htmlFor="rep-end" className="block text-[11px] font-medium text-slate-500">
                {tab === 'balance_sheet' ? 'Per Tanggal (WIB)' : 'Sampai (WIB)'}
              </label>
              <input
                id="rep-end"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="mt-0.5 min-h-[36px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs"
              />
            </div>
            {tab === 'ledger' && (
              <div>
                <label htmlFor="rep-acc" className="block text-[11px] font-medium text-slate-500">
                  Akun Buku Besar
                </label>
                <select
                  id="rep-acc"
                  value={ledgerAccountId}
                  onChange={(e) => setLedgerAccountId(e.target.value)}
                  className="mt-0.5 min-h-[36px] rounded-xl border border-slate-200 bg-white pl-2.5 pr-8 text-xs"
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <GlassPanel className="p-6">
        {loading ? (
          <SkeletonRows rows={6} />
        ) : tab === 'profit_loss' && profitLoss ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Laporan Laba Rugi</h2>
              <p className="font-mono text-xs text-slate-500">
                Periode {profitLoss.startDate} s/d {profitLoss.endDate} (WIB)
              </p>
            </div>

            <div className="grid gap-4 sm:grid-cols-3 border-b border-slate-200 pb-5">
              <div>
                <p className="text-xs text-slate-500">Pendapatan Bersih</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
                  {formatIdr(profitLoss.netRevenueIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Laba Kotor (Margin {profitLoss.grossMarginPercent.toFixed(1)}%)</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-teal-800">
                  {formatIdr(profitLoss.grossProfitIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Laba Bersih (Margin {profitLoss.netMarginPercent.toFixed(1)}%)</p>
                <p
                  className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                    profitLoss.netProfitIdr >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {formatIdr(profitLoss.netProfitIdr)}
                </p>
              </div>
            </div>

            <div className="space-y-4 text-sm">
              <div>
                <p className="text-xs font-semibold text-slate-500 mb-1.5">Pendapatan Penjualan</p>
                {profitLoss.revenueLines.map((l) => (
                  <div key={l.accountId} className="flex justify-between py-1 border-b border-slate-100">
                    <span>
                      <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                      {l.name}
                    </span>
                    <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                  </div>
                ))}
                {profitLoss.contraRevenueLines.map((l) => (
                  <div key={l.accountId} className="flex justify-between py-1 border-b border-slate-100 text-red-700">
                    <span>
                      <span className="font-mono text-xs mr-2">{l.code}</span>
                      {l.name} (Pengurang)
                    </span>
                    <span className="font-mono tabular-nums">({formatIdr(l.amountIdr)})</span>
                  </div>
                ))}
                <div className="flex justify-between py-2 font-semibold text-slate-900">
                  <span>Total Pendapatan Bersih</span>
                  <span className="font-mono tabular-nums">{formatIdr(profitLoss.netRevenueIdr)}</span>
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-500 mb-1.5">Harga Pokok Penjualan (HPP)</p>
                {profitLoss.cogsLines.map((l) => (
                  <div key={l.accountId} className="flex justify-between py-1 border-b border-slate-100">
                    <span>
                      <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                      {l.name}
                    </span>
                    <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                  </div>
                ))}
                <div className="flex justify-between py-2 font-semibold text-teal-800">
                  <span>Laba Kotor</span>
                  <span className="font-mono tabular-nums">{formatIdr(profitLoss.grossProfitIdr)}</span>
                </div>
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-500 mb-1.5">Beban Operasional</p>
                {profitLoss.expenseLines.map((l) => (
                  <div key={l.accountId} className="flex justify-between py-1 border-b border-slate-100">
                    <span>
                      <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                      {l.name}
                    </span>
                    <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                  </div>
                ))}
                <div className="flex justify-between py-2 font-semibold text-slate-900">
                  <span>Total Beban Operasional</span>
                  <span className="font-mono tabular-nums">{formatIdr(profitLoss.totalExpensesIdr)}</span>
                </div>
              </div>

              <div className="flex justify-between border-t-2 border-slate-900 pt-3 text-base font-bold text-slate-900">
                <span>Laba / (Rugi) Bersih</span>
                <span className={`font-mono tabular-nums ${profitLoss.netProfitIdr >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                  {formatIdr(profitLoss.netProfitIdr)}
                </span>
              </div>
            </div>
          </div>
        ) : tab === 'balance_sheet' && balanceSheet ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Neraca (Balance Sheet)</h2>
                <p className="text-xs text-slate-500">Posisi keuangan kumulatif per {balanceSheet.asOfDate} (WIB)</p>
              </div>
              <span
                className={`text-xs font-semibold ${
                  balanceSheet.isBalanced ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {balanceSheet.isBalanced ? 'Aset = Liabilitas + Ekuitas (Seimbang)' : 'Tidak Seimbang'}
              </span>
            </div>

            <div className="grid gap-8 md:grid-cols-2 text-sm">
              <div className="space-y-2">
                <p className="text-xs font-semibold text-slate-500">ASET</p>
                {balanceSheet.assetLines.map((l) => (
                  <div key={l.accountId} className="flex justify-between py-1.5 border-b border-slate-100">
                    <span>
                      <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                      {l.name}
                    </span>
                    <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                  </div>
                ))}
                <div className="flex justify-between border-t-2 border-slate-900 pt-2.5 font-bold">
                  <span>Total Aset</span>
                  <span className="font-mono tabular-nums">{formatIdr(balanceSheet.totalAssetsIdr)}</span>
                </div>
              </div>

              <div className="space-y-4">
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-500">LIABILITAS</p>
                  {balanceSheet.liabilityLines.map((l) => (
                    <div key={l.accountId} className="flex justify-between py-1.5 border-b border-slate-100">
                      <span>
                        <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                        {l.name}
                      </span>
                      <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between py-1.5 font-semibold">
                    <span>Total Liabilitas</span>
                    <span className="font-mono tabular-nums">{formatIdr(balanceSheet.totalLiabilitiesIdr)}</span>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-500">EKUITAS</p>
                  {balanceSheet.equityLines.map((l) => (
                    <div key={l.accountId} className="flex justify-between py-1.5 border-b border-slate-100">
                      <span>
                        <span className="font-mono text-xs text-slate-400 mr-2">{l.code}</span>
                        {l.name}
                      </span>
                      <span className="font-mono tabular-nums">{formatIdr(l.amountIdr)}</span>
                    </div>
                  ))}
                  <div className="flex justify-between py-1.5 border-b border-slate-100 text-teal-800">
                    <span>Laba / (Rugi) Periode Berjalan</span>
                    <span className="font-mono tabular-nums">{formatIdr(balanceSheet.currentEarningsIdr)}</span>
                  </div>
                  <div className="flex justify-between py-1.5 font-semibold">
                    <span>Total Ekuitas</span>
                    <span className="font-mono tabular-nums">{formatIdr(balanceSheet.totalEquityIdr)}</span>
                  </div>
                </div>

                <div className="flex justify-between border-t-2 border-slate-900 pt-2.5 font-bold">
                  <span>Total Liabilitas + Ekuitas</span>
                  <span className="font-mono tabular-nums">
                    {formatIdr(balanceSheet.totalLiabilitiesAndEquityIdr)}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : tab === 'cash_flow' && cashFlow ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Laporan Arus Kas &amp; Rekening</h2>
              <p className="font-mono text-xs text-slate-500">
                {cashFlow.startDate} s/d {cashFlow.endDate} (WIB)
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-4 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs text-slate-500">Saldo Awal</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums">{formatIdr(cashFlow.totalOpeningIdr)}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Kas Masuk</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-emerald-700">
                  +{formatIdr(cashFlow.totalInflowIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Kas Keluar</p>
                <p className="mt-1 font-mono text-xl font-semibold tabular-nums text-red-700">
                  -{formatIdr(cashFlow.totalOutflowIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Saldo Akhir</p>
                <p className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-900">
                  {formatIdr(cashFlow.totalClosingIdr)}
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="pb-2.5 pr-3">Akun Kas / Bank</th>
                    <th className="pb-2.5 pr-3 text-right">Saldo Awal</th>
                    <th className="pb-2.5 pr-3 text-right">Kas Masuk</th>
                    <th className="pb-2.5 pr-3 text-right">Kas Keluar</th>
                    <th className="pb-2.5 pr-3 text-right">Arus Bersih</th>
                    <th className="pb-2.5 text-right">Saldo Akhir</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashFlow.accounts.map((a) => (
                    <tr key={a.cashAccountId}>
                      <td className="py-2.5 pr-3">
                        <p className="font-semibold text-slate-900">{a.name}</p>
                        <p className="font-mono text-xs text-slate-500">CoA {a.coaCode}</p>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{formatIdr(a.openingBalanceIdr)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700">{formatIdr(a.inflowIdr)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-red-700">{formatIdr(a.outflowIdr)}</td>
                      <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{formatIdr(a.netChangeIdr)}</td>
                      <td className="py-2.5 text-right font-mono font-bold tabular-nums">{formatIdr(a.closingBalanceIdr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : tab === 'trial_balance' && trialBalance ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">Neraca Saldo (Trial Balance)</h2>
                <p className="text-xs text-slate-500">
                  Periode {trialBalance.startDate} s/d {trialBalance.endDate} (WIB)
                </p>
              </div>
              <span className={`text-xs font-semibold ${trialBalance.isBalanced ? 'text-emerald-700' : 'text-red-700'}`}>
                {trialBalance.isBalanced ? 'Seimbang (Debit = Kredit)' : 'Tidak Seimbang'}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="pb-2.5 pr-3">Kode</th>
                    <th className="pb-2.5 pr-3">Nama Akun</th>
                    <th className="pb-2.5 pr-3">Tipe</th>
                    <th className="pb-2.5 pr-3 text-right">Mutasi Debit</th>
                    <th className="pb-2.5 pr-3 text-right">Mutasi Kredit</th>
                    <th className="pb-2.5 pr-3 text-right">Saldo Debit</th>
                    <th className="pb-2.5 text-right">Saldo Kredit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {trialBalance.rows.map((r) => (
                    <tr key={r.accountId}>
                      <td className="py-2 pr-3 font-mono font-bold text-slate-900">{r.code}</td>
                      <td className="py-2 pr-3 font-medium text-slate-800">{r.name}</td>
                      <td className="py-2 pr-3 text-slate-500">{ACCOUNT_TYPE_LABELS[r.accountType]}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{formatIdr(r.totalDebitIdr)}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{formatIdr(r.totalCreditIdr)}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">{r.endingDebitIdr > 0 ? formatIdr(r.endingDebitIdr) : '—'}</td>
                      <td className="py-2 text-right font-mono tabular-nums">{r.endingCreditIdr > 0 ? formatIdr(r.endingCreditIdr) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-900 font-bold text-slate-900">
                    <td className="pt-2.5" colSpan={3}>
                      Total
                    </td>
                    <td className="pt-2.5 pr-3 text-right font-mono tabular-nums">{formatIdr(trialBalance.totalDebitIdr)}</td>
                    <td className="pt-2.5 pr-3 text-right font-mono tabular-nums">{formatIdr(trialBalance.totalCreditIdr)}</td>
                    <td className="pt-2.5 pr-3 text-right font-mono tabular-nums">{formatIdr(trialBalance.totalEndingDebitIdr)}</td>
                    <td className="pt-2.5 text-right font-mono tabular-nums">{formatIdr(trialBalance.totalEndingCreditIdr)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        ) : tab === 'ledger' && ledgerReport ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Buku Besar · {ledgerReport.account.code} {ledgerReport.account.name}
                </h2>
                <p className="text-xs text-slate-500">
                  {ledgerReport.startDate} s/d {ledgerReport.endDate} · Saldo Normal:{' '}
                  {ledgerReport.account.normalBalance === 'debit' ? 'Debit' : 'Kredit'}
                </p>
              </div>
              <div className="text-right text-xs font-mono tabular-nums">
                <p className="text-slate-500">Saldo Awal: {formatIdr(ledgerReport.openingBalanceIdr)}</p>
                <p className="font-bold text-slate-900">Saldo Akhir: {formatIdr(ledgerReport.closingBalanceIdr)}</p>
              </div>
            </div>

            {ledgerReport.entries.length === 0 ? (
              <EmptyState
                title="Tidak ada mutasi akun pada periode ini"
                description="Pilih akun atau rentang tanggal lain untuk menelusuri mutasi buku besar."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[780px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2.5 pr-3">Tanggal</th>
                      <th className="pb-2.5 pr-3">No. Jurnal &amp; Sumber</th>
                      <th className="pb-2.5 pr-3">Keterangan</th>
                      <th className="pb-2.5 pr-3 text-right">Debit</th>
                      <th className="pb-2.5 pr-3 text-right">Kredit</th>
                      <th className="pb-2.5 text-right">Saldo Berjalan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ledgerReport.entries.map((e, idx) => (
                      <tr key={`${e.journalId}-${idx}`}>
                        <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">{e.entryDate}</td>
                        <td className="py-2 pr-3">
                          <p className="font-mono font-semibold text-slate-900">{e.journalNumber}</p>
                          <p className="text-[11px] text-slate-500">
                            {JOURNAL_SOURCE_LABELS[e.sourceType] ?? e.sourceType}
                          </p>
                        </td>
                        <td className="py-2 pr-3 text-slate-700">{e.description}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums">
                          {e.debitIdr > 0 ? formatIdr(e.debitIdr) : '—'}
                        </td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums">
                          {e.creditIdr > 0 ? formatIdr(e.creditIdr) : '—'}
                        </td>
                        <td className="py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatIdr(e.runningBalanceIdr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : tab === 'sales' && salesReport ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">
                Laporan Penjualan &amp; Shift{salesReport.isPersonalScope ? ' (Pribadi)' : ''}
              </h2>
              <p className="font-mono text-xs text-slate-500">
                {salesReport.startDate} s/d {salesReport.endDate} (WIB)
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 border-b border-slate-200 pb-5">
              <div>
                <p className="text-xs text-slate-500">Transaksi Selesai</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{salesReport.totals.completedCount}</p>
                <p className="text-[11px] text-slate-500">
                  {salesReport.totals.voidedCount} void · {salesReport.totals.refundedCount} refund
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Penjualan Bersih (Excl. Pajak)</p>
                <p
                  className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                    salesReport.totals.netSalesIdr < 0 ? 'text-red-700' : 'text-teal-800'
                  }`}
                >
                  {formatIdr(salesReport.totals.netSalesIdr)}
                </p>
                {salesReport.totals.returnsIdr > 0 && (
                  <p className="text-[11px] text-red-700">
                    Retur: {formatIdr(salesReport.totals.returnsIdr)}
                  </p>
                )}
              </div>
              <div>
                <p className="text-xs text-slate-500">Total Diterima (Incl. Pajak)</p>
                <p
                  className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                    salesReport.totals.grossReceiptsIdr < 0 ? 'text-red-700' : 'text-slate-900'
                  }`}
                >
                  {formatIdr(salesReport.totals.grossReceiptsIdr)}
                </p>
                <p className="text-[11px] text-slate-500">
                  Diskon {formatIdr(salesReport.totals.discountIdr)} · Pajak {formatIdr(salesReport.totals.taxIdr)}
                  {salesReport.totals.serviceChargeIdr !== 0
                    ? ` · SC ${formatIdr(salesReport.totals.serviceChargeIdr)}`
                    : ''}
                </p>
              </div>
              {salesReport.totals.grossProfitIdr !== null && (
                <div>
                  <p className="text-xs text-slate-500">Estimasi Laba Kotor</p>
                  <p
                    className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                      salesReport.totals.grossProfitIdr < 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatIdr(salesReport.totals.grossProfitIdr)}
                  </p>
                  {salesReport.totals.totalHppIdr !== null && (
                    <p className="text-[11px] text-slate-500">
                      HPP: {formatIdr(salesReport.totals.totalHppIdr)}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">Per Metode Pembayaran</h3>
                {salesReport.byPaymentMethod.length === 0 ? (
                  <p className="text-xs text-slate-500">Belum ada transaksi selesai pada periode ini.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {salesReport.byPaymentMethod.map((m) => (
                        <tr key={m.method}>
                          <td className="py-2 font-medium uppercase text-slate-800">{m.method}</td>
                          <td className="py-2 text-right font-mono tabular-nums text-slate-500">{m.txCount} trx</td>
                          <td className="py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                            {formatIdr(m.totalIdr)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-900 mb-2">Produk Terlaris</h3>
                {salesReport.topProducts.length === 0 ? (
                  <p className="text-xs text-slate-500">Belum ada produk terjual pada periode ini.</p>
                ) : (
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-slate-100">
                      {salesReport.topProducts.slice(0, 10).map((p, idx) => (
                        <tr key={`${p.productId}-${p.variantName ?? 'base'}-${idx}`}>
                          <td className="py-2 font-medium text-slate-800">
                            {p.productName}
                            {p.variantName ? ` · ${p.variantName}` : ''}
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums text-slate-500">{p.qtySold} pcs</td>
                          <td className="py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                            {formatIdr(p.revenueIdr)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        ) : tab === 'inventory' && inventoryReport ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Laporan Persediaan &amp; Mutasi</h2>
              <p className="font-mono text-xs text-slate-500">
                {inventoryReport.startDate} s/d {inventoryReport.endDate} (WIB)
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-4 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs text-slate-500">Bahan Aktif</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{inventoryReport.totals.activeIngredients}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Stok Menipis / Habis</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-800">
                  {inventoryReport.totals.lowStockCount}
                  <span className="ml-1 font-sans text-xs font-normal text-slate-500">
                    ({inventoryReport.totals.outOfStockCount} habis)
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Mutasi Periode Ini</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{inventoryReport.totals.movementCountInRange}</p>
              </div>
              {inventoryReport.canViewCost && inventoryReport.totals.totalValuationIdr !== null && (
                <div>
                  <p className="text-xs text-slate-500">Nilai Valuasi Stok</p>
                  <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-teal-800">
                    {formatIdr(inventoryReport.totals.totalValuationIdr)}
                  </p>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="pb-2 pr-3">SKU &amp; Bahan</th>
                    <th className="pb-2 pr-3">Kategori</th>
                    <th className="pb-2 pr-3 text-right">Sisa Stok</th>
                    <th className="pb-2 pr-3 text-right">Minimum</th>
                    {inventoryReport.canViewCost && <th className="pb-2 text-right">Nilai Valuasi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inventoryReport.items.map((it) => (
                    <tr key={it.id}>
                      <td className="py-2 pr-3">
                        <p className="font-semibold text-slate-900">{it.name}</p>
                        <p className="font-mono text-slate-400">{it.sku}</p>
                      </td>
                      <td className="py-2 pr-3 text-slate-600">{it.category}</td>
                      <td className={`py-2 pr-3 text-right font-mono font-semibold tabular-nums ${it.isLowStock ? 'text-amber-700' : 'text-slate-900'}`}>
                        {it.currentStock} {it.baseUnitCode}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-500">
                        {it.minimumStock} {it.baseUnitCode}
                      </td>
                      {inventoryReport.canViewCost && (
                        <td className="py-2 text-right font-mono tabular-nums text-slate-900">
                          {it.stockValueIdr !== null ? formatIdr(it.stockValueIdr) : '—'}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : tab === 'purchasing' && purchasingReport ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-3">
              <h2 className="text-lg font-bold text-slate-900">Laporan Purchasing &amp; Hutang Supplier</h2>
              <p className="font-mono text-xs text-slate-500">
                {purchasingReport.startDate} s/d {purchasingReport.endDate} (WIB)
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5 border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs text-slate-500">Jumlah PO</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">{purchasingReport.totals.poCount}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Total Nilai PO</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums">
                  {formatIdr(purchasingReport.totals.totalPoValueIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Nilai Diterima (GR)</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-teal-800">
                  {formatIdr(purchasingReport.totals.totalReceivedValueIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Uang Muka / DP (1202)</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-sky-800">
                  {formatIdr(purchasingReport.totals.totalAdvancePaidIdr)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Hutang Diterima (2101)</p>
                <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-amber-800">
                  {formatIdr(purchasingReport.totals.totalOutstandingPayableIdr)}
                </p>
                {purchasingReport.totals.totalCommittedUnreceivedIdr > 0 && (
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    Komitmen belum diterima: {formatIdr(purchasingReport.totals.totalCommittedUnreceivedIdr)}
                  </p>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <h3 className="text-sm font-semibold text-slate-900 mb-2">Hutang PO Sudah Diterima Belum Lunas</h3>
              {purchasingReport.openPayables.length === 0 ? (
                <p className="text-xs text-slate-500">Tidak ada hutang supplier atas barang yang sudah diterima.</p>
              ) : (
                <table className="w-full min-w-[720px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="pb-2 pr-3">No. PO</th>
                      <th className="pb-2 pr-3">Supplier</th>
                      <th className="pb-2 pr-3 text-right">Total PO</th>
                      <th className="pb-2 pr-3 text-right">Diterima (GR)</th>
                      <th className="pb-2 pr-3 text-right">Dibayar</th>
                      <th className="pb-2 text-right">Sisa Hutang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchasingReport.openPayables.map((p) => (
                      <tr key={p.id}>
                        <td className="py-2 pr-3 font-mono font-semibold text-slate-900">{p.poNumber}</td>
                        <td className="py-2 pr-3 text-slate-700">{p.supplierName}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums">{formatIdr(p.totalIdr)}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-teal-800">{formatIdr(p.receivedTotalIdr)}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums text-emerald-700">{formatIdr(p.paidAmountIdr)}</td>
                        <td className="py-2 text-right font-mono font-bold tabular-nums text-amber-800">
                          {formatIdr(p.outstandingIdr)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        ) : (
          <EmptyState
            title="Laporan belum tersedia"
            description="Pilih periode atau jenis laporan lainnya untuk menampilkan ringkasan data."
          />
        )}
      </GlassPanel>
    </div>
  );
}
