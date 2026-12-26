import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Eye, RotateCcw, Search, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { ErrorBanner } from '../LiquidGlass.tsx';
import {
  getPaymentMethodCoaCode,
  getPreferredCashAccountType,
  isCashAccountTypeAllowedForMethod,
} from '../../lib/accounting.ts';
import { formatIdr } from '../../lib/masterData.ts';
import type { PaymentMethod, PosCashAccountOption, SaleTransactionItem } from '../../types/coreOps.ts';

export function SaleHistoryModal({
  open,
  canRefund,
  hasActiveOpenShift = true,
  cashAccounts = [],
  onClose,
  onViewReceipt,
  onSaleMutated,
}: {
  open: boolean;
  canRefund: boolean;
  hasActiveOpenShift?: boolean;
  cashAccounts?: PosCashAccountOption[];
  onClose: () => void;
  onViewReceipt: (sale: SaleTransactionItem) => void;
  onSaleMutated: (message: string) => void;
}) {
  const [sales, setSales] = useState<SaleTransactionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // Void / Refund action state
  const [refundTarget, setRefundTarget] = useState<SaleTransactionItem | null>(null);
  const [refundType, setRefundType] = useState<'void' | 'refund'>('refund');
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('cash');
  const [refundCashAccountId, setRefundCashAccountId] = useState<number | null>(null);
  const [refundReason, setRefundReason] = useState('');
  const [restoreStock, setRestoreStock] = useState(true);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState<string | null>(null);

  const loadSales = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getSales({
        search: search.trim() || undefined,
        status: statusFilter,
        method: methodFilter,
        page,
        pageSize: 8,
      });
      setSales(res.sales);
      setTotalPages(res.totalPages);
      setTotalCount(res.totalCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat transaksi.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, methodFilter, page]);

  useEffect(() => {
    if (open) {
      void loadSales();
    }
  }, [open, loadSales]);

  if (!open) return null;

  function resolveDefaultRefundAccountId(sale: SaleTransactionItem, method: PaymentMethod): number | null {
    const compatible = cashAccounts.filter((c) => isCashAccountTypeAllowedForMethod(method, c.accountType));
    if (compatible.length === 0) return null;
    const origPay = sale.payments[0];
    if (origPay && origPay.method === method && origPay.cashAccountId) {
      const matched = compatible.find((c) => c.id === origPay.cashAccountId);
      if (matched) return matched.id;
    }
    const preferredType = getPreferredCashAccountType(method);
    const preferredCoa = getPaymentMethodCoaCode(method);
    const fallback =
      compatible.find((c) => c.coaCode === preferredCoa) ??
      compatible.find((c) => c.accountType === preferredType) ??
      compatible.find((c) => c.isDefault) ??
      compatible[0];
    return fallback.id;
  }

  function openRefundModal(sale: SaleTransactionItem) {
    const defaultMethod = sale.payments[0]?.method ?? 'cash';
    setRefundTarget(sale);
    setRefundType('refund');
    setRefundMethod(defaultMethod);
    setRefundCashAccountId(resolveDefaultRefundAccountId(sale, defaultMethod));
    setRefundReason('');
    setRestoreStock(true);
    setRefundError(null);
  }

  const compatibleRefundAccounts = cashAccounts.filter((c) =>
    isCashAccountTypeAllowedForMethod(refundMethod, c.accountType),
  );

  async function handleConfirmVoidRefund(e: FormEvent) {
    e.preventDefault();
    if (!refundTarget) return;
    setRefundBusy(true);
    setRefundError(null);
    try {
      const res = await api.voidOrRefundSale(refundTarget.id, {
        refundType,
        reason: refundReason.trim(),
        method: refundMethod,
        cashAccountId: refundCashAccountId ?? undefined,
        restoreStock,
      });
      setRefundTarget(null);
      await loadSales();
      onSaleMutated(res.message);
    } catch (err) {
      setRefundError(err instanceof Error ? err.message : 'Gagal memproses pembatalan/refund.');
    } finally {
      setRefundBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-modal-title"
    >
      <div className="w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <h2 id="history-modal-title" className="text-lg font-bold text-slate-900">
              Riwayat Transaksi POS
            </h2>
            <p className="text-xs text-slate-500">
              PRD 5.3 &amp; 6.4 · Pencarian struk, filter metode/status, dan otorisasi Void/Refund.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup riwayat transaksi"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari nomor struk, customer, atau nama kasir..."
              aria-label="Cari nomor struk, nama customer, atau kasir"
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter status transaksi"
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800"
          >
            <option value="all">Semua Status</option>
            <option value="completed">Selesai</option>
            <option value="voided">Void</option>
            <option value="refunded">Refund</option>
          </select>
          <select
            value={methodFilter}
            onChange={(e) => {
              setMethodFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter metode pembayaran"
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800"
          >
            <option value="all">Semua Metode</option>
            <option value="cash">Tunai</option>
            <option value="qris">QRIS</option>
            <option value="transfer">Transfer</option>
            <option value="card">Kartu</option>
            <option value="other">Lainnya</option>
          </select>
        </div>

        {error && (
          <div className="mt-4">
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          </div>
        )}

        {refundTarget && (
          <form
            onSubmit={handleConfirmVoidRefund}
            className="mt-4 rounded-xl border border-red-200 bg-red-50/70 p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-red-900">
                Pembatalan / Refund: {refundTarget.receiptNumber} ({formatIdr(refundTarget.totalIdr)})
              </p>
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Tutup Form
              </button>
            </div>
            {refundError && <ErrorBanner message={refundError} onDismiss={() => setRefundError(null)} />}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="rf-type" className="block text-xs font-medium text-slate-700">
                  Jenis Aksi
                </label>
                <select
                  id="rf-type"
                  value={refundType}
                  onChange={(e) => setRefundType(e.target.value as 'void' | 'refund')}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="refund">Refund (Pengembalian Pembayaran)</option>
                  <option value="void" disabled={refundTarget.sessionStatus === 'closed'}>
                    {refundTarget.sessionStatus === 'closed'
                      ? 'Void — Nonaktif (shift sudah ditutup)'
                      : 'Void (Pembatalan Transaksi Shift Aktif)'}
                  </option>
                </select>
              </div>
              <div>
                <label htmlFor="rf-method" className="block text-xs font-medium text-slate-700">
                  Metode Pengembalian Dana
                </label>
                <select
                  id="rf-method"
                  value={refundMethod}
                  onChange={(e) => {
                    const nextMethod = e.target.value as PaymentMethod;
                    setRefundMethod(nextMethod);
                    if (refundTarget) {
                      setRefundCashAccountId(resolveDefaultRefundAccountId(refundTarget, nextMethod));
                    }
                  }}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="cash">Tunai</option>
                  <option value="qris">QRIS</option>
                  <option value="transfer">Transfer Bank</option>
                  <option value="card">Kartu</option>
                  <option value="other">Lainnya</option>
                </select>
              </div>
              {compatibleRefundAccounts.length > 1 && (
                <div className="sm:col-span-2">
                  <label htmlFor="rf-cash-account" className="block text-xs font-medium text-slate-700">
                    Akun Pengembalian
                  </label>
                  <select
                    id="rf-cash-account"
                    value={refundCashAccountId ?? ''}
                    onChange={(e) => setRefundCashAccountId(e.target.value ? Number(e.target.value) : null)}
                    className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
                  >
                    {compatibleRefundAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.coaCode})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            {(refundTarget.sessionStatus === 'closed' ||
              (refundTarget.payments[0] && refundMethod !== refundTarget.payments[0].method)) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-1">
                {refundTarget.sessionStatus === 'closed' && (
                  <p>
                    Shift asal struk ini ({refundTarget.sessionCode}) sudah ditutup sehingga hanya{' '}
                    <strong>Refund</strong> yang diizinkan.
                    {refundMethod === 'cash'
                      ? hasActiveOpenShift
                        ? ' Refund tunai akan dicatat pada kas shift aktif Anda saat ini.'
                        : ' Anda belum membuka shift kasir untuk refund tunai—buka shift dahulu atau pilih Transfer/QRIS.'
                      : ''}
                  </p>
                )}
                {refundTarget.payments[0] && refundMethod !== refundTarget.payments[0].method && (
                  <p>
                    Catatan: Metode pengembalian berbeda dengan metode bayar awal (
                    {refundTarget.payments[0].method.toUpperCase()}).
                  </p>
                )}
              </div>
            )}
            <div>
              <label htmlFor="rf-reason" className="block text-xs font-medium text-slate-700">
                Alasan Wajib (Min. 3 Karakter)
              </label>
              <input
                id="rf-reason"
                type="text"
                required
                maxLength={300}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Misal: Salah input pesanan pelanggan / pesanan dibatalkan sebelum disajikan"
                className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-300 bg-white px-3 text-sm"
              />
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={restoreStock}
                onChange={(e) => setRestoreStock(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-teal-700"
              />
              <span>Kembalikan stok bahan baku (mutasi pembalik otomatis sesuai resep transaksi)</span>
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRefundTarget(null)}
                className="min-h-[36px] rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={refundBusy}
                className="min-h-[36px] rounded-lg bg-red-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {refundBusy ? 'Memproses...' : `Konfirmasi ${refundType === 'void' ? 'Void' : 'Refund'}`}
              </button>
            </div>
          </form>
        )}

        <div className="mt-4 overflow-x-auto">
          {loading ? (
            <p className="py-8 text-center text-sm text-slate-500">Memuat riwayat transaksi...</p>
          ) : sales.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">Belum ada transaksi yang sesuai filter.</p>
          ) : (
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 pr-4">Nomor Struk &amp; Waktu</th>
                  <th className="py-2.5 pr-4">Kasir &amp; Shift</th>
                  <th className="py-2.5 pr-4">Item &amp; Metode</th>
                  <th className="py-2.5 pr-4 text-right">Total</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70">
                {sales.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/80">
                    <td className="py-3 pr-4">
                      <p className="font-mono font-semibold text-slate-900">{s.receiptNumber}</p>
                      {s.customerName?.trim() && (
                        <p className="text-xs font-medium text-teal-800">a.n. {s.customerName}</p>
                      )}
                      <p className="text-xs text-slate-500">
                        {new Date(s.createdAt).toLocaleString('id-ID')}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-700">
                      <p className="font-medium text-slate-900">{s.cashierName}</p>
                      <p className="font-mono text-slate-500">{s.sessionCode}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs text-slate-700">
                      <p className="tabular-nums">
                        {s.items.reduce((acc, i) => acc + i.quantity, 0)} item ·{' '}
                        {s.payments[0]?.method.toUpperCase() ?? '-'}
                      </p>
                      <p className="max-w-[200px] truncate text-slate-500">
                        {s.items.map((i) => `${i.quantity}x ${i.productName}`).join(', ')}
                      </p>
                    </td>
                    <td className="py-3 pr-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatIdr(s.totalIdr)}
                    </td>
                    <td className="py-3 pr-4 text-xs font-semibold">
                      <span
                        className={
                          s.status === 'completed'
                            ? 'text-emerald-700'
                            : s.status === 'voided'
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }
                      >
                        {s.status === 'completed'
                          ? 'Selesai'
                          : s.status === 'voided'
                            ? 'Void'
                            : 'Refund'}
                      </span>
                    </td>
                    <td className="py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onViewReceipt(s)}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Struk</span>
                        </button>
                        {canRefund && s.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => openRefundModal(s)}
                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Void/Refund</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Halaman {page} dari {totalPages} · {totalCount} transaksi
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sebelumnya</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
              >
                <span>Berikutnya</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
