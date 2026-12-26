import { useEffect, useState, type FormEvent } from 'react';
import { Clock, DollarSign, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { ErrorBanner } from '../LiquidGlass.tsx';
import { computeShiftCashSummary } from '../../lib/coreOps.ts';
import { formatIdr } from '../../lib/masterData.ts';
import type { CashSessionItem } from '../../types/coreOps.ts';

export function ShiftModal({
  open,
  currentShift,
  shiftsHistory,
  canManageShift,
  onClose,
  onShiftUpdated,
}: {
  open: boolean;
  currentShift: CashSessionItem | null;
  shiftsHistory: CashSessionItem[];
  canManageShift: boolean;
  onClose: () => void;
  onShiftUpdated: (shift: CashSessionItem | null, message: string) => void;
}) {
  const [view, setView] = useState<'active' | 'history'>('active');
  const [openingCash, setOpeningCash] = useState('100000');
  const [openNotes, setOpenNotes] = useState('');
  const [actualCash, setActualCash] = useState(
    currentShift ? String(currentShift.summary.expectedCashIdr) : '0',
  );
  const [discrepancyReason, setDiscrepancyReason] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDiscrepancyReason('');
    setCloseNotes('');
    setOpenNotes('');
    setActualCash(currentShift ? String(currentShift.summary.expectedCashIdr) : '0');
  }, [open, currentShift?.id, currentShift?.summary.expectedCashIdr]);

  if (!open) return null;

  const parsedActual = actualCash.trim() === '' ? 0 : Number(actualCash);
  const liveCloseCalc = currentShift
    ? computeShiftCashSummary({
        openingCashIdr: currentShift.openingCashIdr,
        cashSalesIdr: currentShift.summary.cashSalesIdr,
        cashRefundsIdr: currentShift.summary.cashRefundsIdr,
        actualCashIdr: Number.isFinite(parsedActual) ? parsedActual : 0,
      })
    : null;
  const discrepancy = liveCloseCalc?.discrepancyIdr ?? 0;

  async function handleOpenShift(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cash = Number(openingCash || 0);
      if (!Number.isInteger(cash) || cash < 0) {
        setError('Kas awal harus berupa bilangan bulat non-negatif.');
        setBusy(false);
        return;
      }
      const res = await api.openShift({ openingCashIdr: cash, notes: openNotes });
      onShiftUpdated(res.shift, res.message);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuka shift kasir.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(e: FormEvent) {
    e.preventDefault();
    if (!currentShift) return;
    setBusy(true);
    setError(null);
    try {
      const cash = Number(actualCash === '' ? 0 : actualCash);
      if (!Number.isInteger(cash) || cash < 0) {
        setError('Kas fisik aktual harus berupa bilangan bulat non-negatif.');
        setBusy(false);
        return;
      }
      if (discrepancy !== 0 && discrepancyReason.trim().length < 3) {
        setError('Selisih kas terdeteksi. Wajib mengisi alasan selisih minimal 3 karakter.');
        setBusy(false);
        return;
      }
      const res = await api.closeShift(currentShift.id, {
        actualCashIdr: cash,
        discrepancyReason: discrepancyReason.trim(),
        notes: closeNotes.trim(),
      });
      onShiftUpdated(null, res.message);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menutup shift kasir.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shift-modal-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <h2 id="shift-modal-title" className="text-lg font-bold text-slate-900">
              Manajemen Shift Kasir
            </h2>
            <p className="text-xs text-slate-500">
              PRD 5.4 · Buka shift, ringkasan metode pembayaran, tutup shift, dan rekonsiliasi kas.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal shift kasir"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex items-center gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setView('active')}
            className={`min-h-[36px] flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              view === 'active' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {currentShift ? `Shift Aktif (${currentShift.sessionCode})` : 'Buka Shift Baru'}
          </button>
          <button
            type="button"
            onClick={() => setView('history')}
            className={`min-h-[36px] flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
              view === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Riwayat Shift ({shiftsHistory.length})
          </button>
        </div>

        {error && (
          <div className="mt-4">
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          </div>
        )}

        {view === 'active' ? (
          currentShift ? (
            <form onSubmit={handleCloseShift} className="mt-5 space-y-5">
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs sm:grid-cols-3">
                <div>
                  <p className="text-slate-500">Kas Awal</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {formatIdr(currentShift.openingCashIdr)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Penjualan Tunai</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {formatIdr(currentShift.summary.cashSalesIdr)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Refund Tunai</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-red-700 tabular-nums">
                    -{formatIdr(currentShift.summary.cashRefundsIdr)}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">QRIS / Transfer / Kartu</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {formatIdr(
                      currentShift.summary.qrisSalesIdr +
                        currentShift.summary.transferSalesIdr +
                        currentShift.summary.cardSalesIdr +
                        currentShift.summary.otherSalesIdr,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Transaksi Selesai</p>
                  <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                    {currentShift.summary.totalTransactions} struk
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Kas Diharapkan</p>
                  <p className="mt-0.5 font-mono text-sm font-bold text-teal-800 tabular-nums">
                    {formatIdr(currentShift.summary.expectedCashIdr)}
                  </p>
                </div>
              </div>

              {canManageShift ? (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="shift-actual-cash" className="block text-sm font-medium text-slate-700">
                        Kas Fisik Akhir Laci (Rp)
                      </label>
                      <input
                        id="shift-actual-cash"
                        type="number"
                        min={0}
                        step={1}
                        required
                        value={actualCash}
                        onChange={(e) => setActualCash(e.target.value)}
                        className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums text-slate-900 focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 flex flex-col justify-center">
                      <span className="text-xs text-slate-500">Selisih Kas (Aktual - Ekspektasi)</span>
                      <span
                        className={`mt-0.5 font-mono text-base font-bold tabular-nums ${
                          discrepancy === 0
                            ? 'text-emerald-700'
                            : discrepancy > 0
                              ? 'text-amber-700'
                              : 'text-red-700'
                        }`}
                      >
                        {discrepancy >= 0 ? `+${formatIdr(discrepancy)}` : formatIdr(discrepancy)}
                      </span>
                    </div>
                  </div>

                  {discrepancy !== 0 && (
                    <div>
                      <label htmlFor="shift-discrepancy-reason" className="block text-sm font-medium text-red-800">
                        Alasan Selisih Kas (Wajib diisi untuk Audit Log)
                      </label>
                      <input
                        id="shift-discrepancy-reason"
                        type="text"
                        required
                        maxLength={300}
                        value={discrepancyReason}
                        onChange={(e) => setDiscrepancyReason(e.target.value)}
                        placeholder="Misal: Uang kembalian kurang Rp5.000 atau salah hitung receh"
                        className="mt-1 min-h-[42px] w-full rounded-xl border border-red-300 bg-white px-3 text-sm text-slate-900 focus:border-red-600 focus:outline-none"
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="shift-close-notes" className="block text-sm font-medium text-slate-700">
                      Catatan Tutup Shift (Opsional)
                    </label>
                    <input
                      id="shift-close-notes"
                      type="text"
                      maxLength={300}
                      value={closeNotes}
                      onChange={(e) => setCloseNotes(e.target.value)}
                      placeholder="Catatan serah terima shift berikutnya"
                      className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>

                  <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      onClick={onClose}
                      className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                    >
                      Biarkan Terbuka
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[42px] rounded-xl bg-red-700 px-5 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                    >
                      {busy ? 'Menutup Shift...' : 'Tutup Shift & Simpan Rekonsiliasi'}
                    </button>
                  </div>
                </>
              ) : (
                <p className="text-sm text-amber-800">
                  Akun Anda tidak memiliki izin kelola shift (`pos.shift`) untuk menutup sesi ini.
                </p>
              )}
            </form>
          ) : (
            <form onSubmit={handleOpenShift} className="mt-5 space-y-4">
              {!canManageShift ? (
                <p className="text-sm text-amber-800">
                  Anda tidak memiliki izin `pos.shift` untuk membuka shift kasir.
                </p>
              ) : (
                <>
                  <div>
                    <label htmlFor="shift-opening-cash" className="block text-sm font-medium text-slate-700">
                      Modal / Kas Awal Laci (Rp)
                    </label>
                    <div className="relative mt-1">
                      <DollarSign className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        id="shift-opening-cash"
                        type="number"
                        min={0}
                        step={1}
                        required
                        value={openingCash}
                        onChange={(e) => setOpeningCash(e.target.value)}
                        className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 font-mono text-sm tabular-nums text-slate-900 focus:border-teal-700 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="shift-open-notes" className="block text-sm font-medium text-slate-700">
                      Catatan Buka Shift (Opsional)
                    </label>
                    <input
                      id="shift-open-notes"
                      type="text"
                      maxLength={300}
                      value={openNotes}
                      onChange={(e) => setOpenNotes(e.target.value)}
                      placeholder="Misal: Shift pagi kasir meja utama"
                      className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      onClick={onClose}
                      className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="min-h-[42px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                    >
                      {busy ? 'Membuka Shift...' : 'Buka Shift Kasir'}
                    </button>
                  </div>
                </>
              )}
            </form>
          )
        ) : (
          <div className="mt-4 space-y-3">
            {shiftsHistory.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                Belum ada riwayat shift kasir tercatat.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
                {shiftsHistory.map((s) => (
                  <div key={s.id} className="p-3.5 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        <span className="font-mono font-semibold text-slate-900">{s.sessionCode}</span>
                        <span className="text-slate-500">· {s.userName}</span>
                      </div>
                      <span
                        className={`font-semibold ${
                          s.status === 'open' ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {s.status === 'open' ? 'Aktif' : 'Ditutup'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-slate-600 sm:grid-cols-4">
                      <span>Kas Awal: {formatIdr(s.openingCashIdr)}</span>
                      <span>Omzet: {formatIdr(s.summary.grossSalesIdr)}</span>
                      <span>
                        Aktual:{' '}
                        {s.actualCashIdr !== null ? formatIdr(s.actualCashIdr) : '-'}
                      </span>
                      <span
                        className={
                          s.discrepancyIdr && s.discrepancyIdr !== 0
                            ? 'font-semibold text-red-700'
                            : 'text-slate-700'
                        }
                      >
                        Selisih:{' '}
                        {s.discrepancyIdr !== null ? formatIdr(s.discrepancyIdr) : '-'}
                      </span>
                    </div>
                    {s.discrepancyReason && (
                      <p className="text-red-700">Alasan selisih: {s.discrepancyReason}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
