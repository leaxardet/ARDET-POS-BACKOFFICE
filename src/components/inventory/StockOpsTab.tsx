import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowRightLeft, ChevronLeft, ChevronRight, Plus, Search, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../LiquidGlass.tsx';
import { convertUnitQuantity, formatIdr, milliIdrToIdr } from '../../lib/masterData.ts';
import type { StockMovementItem, StockMovementType } from '../../types/coreOps.ts';
import type { IngredientItem, UnitConversionItem, UnitItem } from '../../types/masterData.ts';

const MOVEMENT_LABELS: Record<StockMovementType, string> = {
  initial: 'Stok Awal',
  purchase_receipt: 'Penerimaan Pembelian',
  sale_deduction: 'Pemakaian POS (Resep)',
  sale_reversal: 'Pembalikan Void/Refund',
  usage: 'Pemakaian Manual',
  adjustment_in: 'Penyesuaian Masuk',
  adjustment_out: 'Penyesuaian Keluar',
  opname_adjustment: 'Penyesuaian Opname',
};

export function StockOpsTab({
  ingredients,
  units,
  conversions = [],
  canManage,
  canViewCost,
  onMovementRecorded,
}: {
  ingredients: IngredientItem[];
  units: UnitItem[];
  conversions?: UnitConversionItem[];
  canManage: boolean;
  canViewCost: boolean;
  onMovementRecorded: (message: string) => void;
}) {
  const [movements, setMovements] = useState<StockMovementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [ingId, setIngId] = useState('');
  const [movType, setMovType] = useState<'initial' | 'usage' | 'adjustment_in' | 'adjustment_out'>('initial');
  const [qty, setQty] = useState('');
  const [unitId, setUnitId] = useState('');
  const [unitCostInput, setUnitCostInput] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const activeIngredients = ingredients.filter((i) => !i.isArchived);
  const convEdges = useMemo(
    () =>
      conversions.map((c) => ({
        fromUnitId: c.fromUnitId,
        toUnitId: c.toUnitId,
        multiplier: c.multiplier,
        isActive: c.isActive,
      })),
    [conversions],
  );
  const selectedIng = activeIngredients.find((i) => String(i.id) === ingId) ?? null;
  const compatibleUnits = useMemo(() => {
    const active = units.filter((u) => u.isActive);
    if (!selectedIng) return active;
    const filtered = active.filter(
      (u) => u.id === selectedIng.baseUnitId || convertUnitQuantity(1, u.id, selectedIng.baseUnitId, convEdges).ok,
    );
    return filtered.length > 0 ? filtered : active.filter((u) => u.id === selectedIng.baseUnitId);
  }, [units, selectedIng, convEdges]);

  const loadMovements = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getStockMovements({
        search: search.trim() || undefined,
        movementType: typeFilter,
        page,
        pageSize: 15,
      });
      setMovements(res.movements);
      setTotalPages(res.totalPages);
      setTotalCount(res.totalCount);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat histori mutasi stok.');
    } finally {
      setLoading(false);
    }
  }, [search, typeFilter, page]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements]);

  function openModal() {
    const firstIng = activeIngredients[0];
    setIngId(firstIng ? String(firstIng.id) : '');
    setUnitId(firstIng ? String(firstIng.baseUnitId) : '');
    setMovType('initial');
    setQty('');
    setUnitCostInput('');
    setNotes('');
    setModalError(null);
    setModalOpen(true);
  }

  function handleSelectIngredient(nextIngId: string) {
    setIngId(nextIngId);
    const found = activeIngredients.find((i) => String(i.id) === nextIngId);
    if (found) setUnitId(String(found.baseUnitId));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    try {
      const res = await api.createStockMovement({
        ingredientId: Number(ingId),
        movementType: movType,
        quantity: Number(qty),
        unitId: unitId ? Number(unitId) : undefined,
        unitCostIdr:
          movType === 'initial' && canViewCost && unitCostInput.trim() !== ''
            ? Number(unitCostInput)
            : undefined,
        notes: notes.trim(),
      });
      setModalOpen(false);
      await loadMovements();
      onMovementRecorded(res.message);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal mencatat mutasi stok.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <GlassPanel className="p-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <ArrowRightLeft className="h-4 w-4 text-teal-700" aria-hidden="true" />
            <span>Buku Besar Mutasi Stok Bahan Baku</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Mencatat stok awal, penerimaan pembelian, pemakaian POS, pembalikan void/refund, dan penyesuaian.
          </p>
        </div>

        {canManage && (
          <button
            type="button"
            disabled={activeIngredients.length === 0}
            onClick={openModal}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Catat Mutasi Manual</span>
          </button>
        )}
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari bahan baku, nomor referensi (GV-/GR-/OPN-), atau catatan..."
            aria-label="Cari histori mutasi stok"
            className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
          />
        </div>

        <select
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(1);
          }}
          aria-label="Filter jenis mutasi stok"
          className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800"
        >
          <option value="all">Semua Jenis Mutasi</option>
          {Object.entries(MOVEMENT_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {loading ? (
        <SkeletonRows rows={5} />
      ) : movements.length === 0 ? (
        <EmptyState
          title="Belum ada histori mutasi stok"
          description="Catat stok awal bahan baku atau terima barang dari Purchase Order untuk mulai melacak pergerakan persediaan."
        />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 pr-4">Waktu &amp; Pelaku</th>
                  <th className="py-2.5 pr-4">Bahan Baku</th>
                  <th className="py-2.5 pr-4">Jenis Mutasi</th>
                  <th className="py-2.5 pr-4 text-right">Perubahan</th>
                  <th className="py-2.5 pr-4 text-right">Saldo Stok</th>
                  {canViewCost && <th className="py-2.5 pr-4 text-right">Nilai Mutasi</th>}
                  <th className="py-2.5">Referensi &amp; Catatan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70">
                {movements.map((m) => (
                  <tr key={m.id} className="hover:bg-white/60">
                    <td className="py-3 pr-4 text-xs text-slate-600">
                      <p className="font-medium text-slate-900">{m.actorName}</p>
                      <p className="font-mono">{new Date(m.createdAt).toLocaleString('id-ID')}</p>
                    </td>
                    <td className="py-3 pr-4">
                      <p className="font-semibold text-slate-900">{m.ingredientName}</p>
                      <p className="font-mono text-xs text-slate-500">{m.ingredientSku}</p>
                    </td>
                    <td className="py-3 pr-4 text-xs font-medium text-slate-800">
                      {MOVEMENT_LABELS[m.movementType] ?? m.movementType}
                    </td>
                    <td
                      className={`py-3 pr-4 text-right font-mono font-semibold tabular-nums ${
                        m.quantityDeltaBase >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {m.quantityDeltaBase >= 0 ? '+' : ''}
                      {m.quantityDeltaBase} {m.baseUnitCode}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums text-slate-800">
                      {m.stockBefore} → <strong className="text-slate-950">{m.stockAfter}</strong> {m.baseUnitCode}
                    </td>
                    {canViewCost && (
                      <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums text-slate-800">
                        {m.totalCostMilliIdr !== null ? formatIdr(milliIdrToIdr(m.totalCostMilliIdr)) : '-'}
                      </td>
                    )}
                    <td className="py-3 text-xs text-slate-600">
                      <p className="font-mono text-slate-800">{m.referenceCode || '-'}</p>
                      <p className="max-w-xs truncate">{m.notes}</p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-slate-200/80 pt-3 text-xs text-slate-600">
              <span className="tabular-nums">
                Halaman {page} dari {totalPages} · {totalCount} mutasi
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
        </>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mov-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-lg rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 id="mov-modal-title" className="text-lg font-semibold text-slate-900">
                Catat Mutasi Stok Manual
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Tutup modal mutasi stok"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="mt-4 space-y-4">
              {modalError && <ErrorBanner message={modalError} onDismiss={() => setModalError(null)} />}

              <div>
                <label htmlFor="mov-ing" className="block text-sm font-medium text-slate-700">
                  Bahan Baku
                </label>
                <select
                  id="mov-ing"
                  required
                  value={ingId}
                  onChange={(e) => handleSelectIngredient(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                >
                  {activeIngredients.map((i) => (
                    <option key={i.id} value={String(i.id)}>
                      {i.name} (Stok: {i.currentStock} {i.baseUnitCode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="mov-type" className="block text-sm font-medium text-slate-700">
                  Jenis Mutasi
                </label>
                <select
                  id="mov-type"
                  value={movType}
                  onChange={(e) =>
                    setMovType(e.target.value as 'initial' | 'usage' | 'adjustment_in' | 'adjustment_out')
                  }
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                >
                  <option value="initial">Stok Awal (+)</option>
                  <option value="adjustment_in">Penyesuaian Masuk (+)</option>
                  <option value="usage">Pemakaian Manual / Spoilage (-)</option>
                  <option value="adjustment_out">Penyesuaian Keluar (-)</option>
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="mov-qty" className="block text-sm font-medium text-slate-700">
                    Kuantitas
                  </label>
                  <input
                    id="mov-qty"
                    type="number"
                    step="any"
                    min="0.0001"
                    required
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    placeholder="Misal: 500"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="mov-unit" className="block text-sm font-medium text-slate-700">
                    Satuan Input
                  </label>
                  <select
                    id="mov-unit"
                    value={unitId}
                    onChange={(e) => setUnitId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                  >
                    {compatibleUnits.map((u) => (
                      <option key={u.id} value={String(u.id)}>
                        {u.code} ({u.name})
                      </option>
                    ))}
                  </select>
                  {selectedIng &&
                    Number(qty) > 0 &&
                    Number(unitId) !== selectedIng.baseUnitId &&
                    (() => {
                      const c = convertUnitQuantity(Number(qty), Number(unitId), selectedIng.baseUnitId, convEdges);
                      return c.ok ? (
                        <p className="mt-1 font-mono text-[11px] text-teal-800 tabular-nums">
                          Setara: {c.quantity} {selectedIng.baseUnitCode}
                        </p>
                      ) : null;
                    })()}
                </div>
              </div>

              {movType === 'initial' && canViewCost && (
                <div>
                  <label htmlFor="mov-unit-cost" className="block text-sm font-medium text-slate-700">
                    Nilai Modal per Satuan Input (Rp, Opsional)
                  </label>
                  <input
                    id="mov-unit-cost"
                    type="number"
                    min={0}
                    step={1}
                    value={unitCostInput}
                    onChange={(e) => setUnitCostInput(e.target.value)}
                    placeholder="Kosongkan jika ingin memakai biaya rata-rata saat ini"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums text-slate-900"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Jika diisi lebih dari 0, biaya rata-rata tertimbang bahan dan histori harga beli ikut diperbarui.
                  </p>
                </div>
              )}

              <div>
                <label htmlFor="mov-notes" className="block text-sm font-medium text-slate-700">
                  Alasan / Catatan Wajib
                </label>
                <input
                  id="mov-notes"
                  type="text"
                  required
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Misal: Saldo stok awal pembukaan atau bahan susu basi"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                />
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
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Mutasi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </GlassPanel>
  );
}
