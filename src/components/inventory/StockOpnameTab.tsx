import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, ClipboardCheck, Plus, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../LiquidGlass.tsx';
import { computeOpnameDiscrepancy } from '../../lib/coreOps.ts';
import { formatIdr, milliIdrToIdr } from '../../lib/masterData.ts';
import type { StockOpnameItem } from '../../types/coreOps.ts';
import type { IngredientItem } from '../../types/masterData.ts';

interface OpnameDraftLine {
  ingredientId: number;
  ingredientName: string;
  baseUnitCode: string;
  systemStock: number;
  physicalStockInput: string;
  reason: string;
}

export function StockOpnameTab({
  ingredients,
  canOpname,
  canViewCost,
  onOpnameCompleted,
}: {
  ingredients: IngredientItem[];
  canOpname: boolean;
  canViewCost: boolean;
  onOpnameCompleted: (message: string) => void;
}) {
  const [opnames, setOpnames] = useState<StockOpnameItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [draftLines, setDraftLines] = useState<OpnameDraftLine[]>([]);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const activeIngredients = ingredients.filter((i) => !i.isArchived);

  const loadOpnames = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getStockOpnames();
      setOpnames(res.opnames);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat stock opname.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOpnames();
  }, [loadOpnames]);

  function openNewOpname() {
    setNotes('');
    setModalError(null);
    setDraftLines(
      activeIngredients.map((i) => ({
        ingredientId: i.id,
        ingredientName: i.name,
        baseUnitCode: i.baseUnitCode,
        systemStock: i.currentStock,
        physicalStockInput: String(i.currentStock),
        reason: '',
      })),
    );
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (draftLines.length === 0) return;
    setSaving(true);
    setModalError(null);
    try {
      const payloadItems = draftLines.map((line) => {
        const physicalStock = Number(line.physicalStockInput);
        if (!Number.isFinite(physicalStock) || physicalStock < 0) {
          throw new Error(`Stok fisik "${line.ingredientName}" harus angka non-negatif.`);
        }
        const diff = computeOpnameDiscrepancy(line.systemStock, physicalStock);
        const trimmedReason = line.reason.trim();
        if (Math.abs(diff) > 1e-9 && trimmedReason.length < 3) {
          throw new Error(
            `Bahan "${line.ingredientName}" memiliki selisih (${diff} ${line.baseUnitCode}). Isi alasan selisih minimal 3 karakter.`,
          );
        }
        return {
          ingredientId: line.ingredientId,
          physicalStock,
          reason: trimmedReason,
        };
      });

      const res = await api.createStockOpname({
        notes: notes.trim(),
        items: payloadItems,
      });
      setModalOpen(false);
      await loadOpnames();
      onOpnameCompleted(res.message);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal menyimpan hasil stock opname.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <GlassPanel className="p-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ClipboardCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
            <span>Stock Opname &amp; Rekonsiliasi Fisik (PRD 5.7)</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Bandingkan stok fisik gudang dengan saldo sistem dan sesuaikan selisih secara teraudit.
          </p>
        </div>

        {canOpname && (
          <button
            type="button"
            disabled={activeIngredients.length === 0}
            onClick={openNewOpname}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Mulai Stock Opname</span>
          </button>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {loading ? (
        <SkeletonRows rows={4} />
      ) : opnames.length === 0 ? (
        <EmptyState
          title="Belum ada riwayat stock opname"
          description="Jalankan stock opname berkala untuk memastikan saldo stok sistem sesuai dengan persediaan fisik."
        />
      ) : (
        <div className="space-y-4">
          {opnames.map((op) => (
            <div key={op.id} className="rounded-xl border border-slate-200/90 bg-white/80 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5">
                <div>
                  <p className="font-mono text-sm font-bold text-slate-900">{op.opnameNumber}</p>
                  <p className="text-xs text-slate-500">
                    {new Date(op.createdAt).toLocaleString('id-ID')} · Petugas: {op.actorName}
                  </p>
                </div>
                <div className="text-right text-xs tabular-nums">
                  <p className="font-semibold text-slate-800">{op.itemCount} bahan diperiksa</p>
                  <p className={op.totalVarianceItems > 0 ? 'text-amber-800 font-semibold' : 'text-emerald-700'}>
                    {op.totalVarianceItems} item berselisih
                  </p>
                </div>
              </div>

              {op.notes && <p className="text-xs text-slate-600">Catatan: {op.notes}</p>}

              {op.items && op.items.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-3">Bahan Baku</th>
                        <th className="py-1.5 pr-3 text-right">Stok Sistem</th>
                        <th className="py-1.5 pr-3 text-right">Stok Fisik</th>
                        <th className="py-1.5 pr-3 text-right">Selisih</th>
                        {canViewCost && <th className="py-1.5 pr-3 text-right">Nilai Selisih</th>}
                        <th className="py-1.5">Alasan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {op.items.map((it) => (
                        <tr key={it.id}>
                          <td className="py-2 pr-3 font-medium text-slate-900">{it.ingredientName}</td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-600">
                            {it.systemStock} {it.baseUnitCode}
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-900">
                            {it.physicalStock} {it.baseUnitCode}
                          </td>
                          <td
                            className={`py-2 pr-3 text-right font-mono font-semibold tabular-nums ${
                              it.discrepancy === 0
                                ? 'text-slate-500'
                                : it.discrepancy > 0
                                  ? 'text-emerald-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {it.discrepancy > 0 ? `+${it.discrepancy}` : it.discrepancy} {it.baseUnitCode}
                          </td>
                          {canViewCost && (
                            <td className="py-2 pr-3 text-right font-mono tabular-nums text-slate-700">
                              {it.costMilliIdr !== null ? formatIdr(milliIdrToIdr(it.costMilliIdr)) : '-'}
                            </td>
                          )}
                          <td className="py-2 text-slate-600">{it.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="opname-modal-title"
        >
          <div className="glass-panel-solid max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 id="opname-modal-title" className="text-lg font-semibold text-slate-900">
                  Lembar Hitung Stock Opname
                </h3>
                <p className="text-xs text-slate-500">
                  Masukkan stok fisik hasil perhitungan gudang. Setiap item yang berselisih wajib diisi alasan minimal 3 karakter.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Tutup modal stock opname"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {modalError && <ErrorBanner message={modalError} onDismiss={() => setModalError(null)} />}

              <div>
                <label htmlFor="opname-notes" className="block text-sm font-medium text-slate-700">
                  Catatan Umum Opname (Opsional)
                </label>
                <input
                  id="opname-notes"
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Misal: Opname rutin akhir pekan gudang utama"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>

              {draftLines.some((line) => {
                const phys = Number(line.physicalStockInput);
                return line.systemStock === 0 && Number.isFinite(phys) && phys > 0;
              }) && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-900"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">Perhatian: Menambah stok dari posisi 0 lewat Stock Opname</p>
                    <p className="mt-0.5 text-amber-800">
                      Selisih lebih pada Stock Opname akan dikreditkan ke{' '}
                      <span className="font-mono font-semibold">5201 · Beban Selisih / Kerusakan Persediaan</span>{' '}
                      sehingga menurunkan HPP (bisa menjadi negatif) dan menaikkan laba bersih. Jika ini{' '}
                      <span className="font-semibold">stok awal/modal baru</span>, gunakan menu{' '}
                      <span className="font-semibold">Stok Awal (+)</span> pada tab Mutasi Stok (masuk ke{' '}
                      <span className="font-mono">3101 · Modal Pemilik</span>) atau buat{' '}
                      <span className="font-semibold">Purchase Order</span> jika hasil pembelian.
                    </p>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                      <th className="px-3 py-2.5">Bahan Baku</th>
                      <th className="px-3 py-2.5 text-right">Stok Sistem</th>
                      <th className="px-3 py-2.5">Stok Fisik</th>
                      <th className="px-3 py-2.5 text-right">Selisih</th>
                      <th className="px-3 py-2.5">Alasan Selisih</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {draftLines.map((line, idx) => {
                      const phys = Number(line.physicalStockInput);
                      const diff = Number.isFinite(phys)
                        ? computeOpnameDiscrepancy(line.systemStock, phys)
                        : 0;
                      return (
                        <tr key={line.ingredientId}>
                          <td className="px-3 py-2.5 font-semibold text-slate-900">
                            {line.ingredientName} ({line.baseUnitCode})
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-600">
                            {line.systemStock}
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="number"
                              min={0}
                              step="any"
                              required
                              value={line.physicalStockInput}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftLines((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, physicalStockInput: val } : row)),
                                );
                              }}
                              aria-label={`Stok fisik ${line.ingredientName}`}
                              className="w-28 min-h-[34px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums"
                            />
                          </td>
                          <td
                            className={`px-3 py-2.5 text-right font-mono font-semibold tabular-nums ${
                              diff === 0 ? 'text-slate-400' : diff > 0 ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {diff > 0 ? `+${diff}` : diff}
                          </td>
                          <td className="px-3 py-2.5">
                            <input
                              type="text"
                              maxLength={200}
                              value={line.reason}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDraftLines((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, reason: val } : row)),
                                );
                              }}
                              placeholder={Math.abs(diff) > 1e-9 ? 'Wajib diisi min. 3 karakter' : 'Opsional'}
                              aria-label={`Alasan selisih ${line.ingredientName}`}
                              className={`min-h-[34px] w-full rounded-lg border px-2.5 text-xs ${
                                Math.abs(diff) > 1e-9 && line.reason.trim().length < 3
                                  ? 'border-amber-400 bg-amber-50/40'
                                  : 'border-slate-200 bg-white'
                              }`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {saving ? 'Menyimpan...' : 'Simpan & Sesuaikan Stok'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </GlassPanel>
  );
}
