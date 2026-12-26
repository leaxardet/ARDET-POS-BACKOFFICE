import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2, CreditCard, PackageCheck, Plus, Search, Trash2, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { ConfirmModal, EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../LiquidGlass.tsx';
import { computePurchaseOrderTotals } from '../../lib/coreOps.ts';
import { convertUnitQuantity, formatIdr } from '../../lib/masterData.ts';
import type { PurchaseOrderItem, PurchaseOrderStatus, PurchasePaymentStatus } from '../../types/coreOps.ts';
import type { CashAccountItem } from '../../types/financial.ts';
import type { IngredientItem, SupplierItem, UnitConversionItem, UnitItem } from '../../types/masterData.ts';

interface DraftPoLine {
  ingredientId: string;
  quantityOrdered: string;
  unitId: string;
  unitPriceIdr: string;
}

const STATUS_LABEL: Record<PurchaseOrderStatus, string> = {
  draft: 'Draft (Belum Dipesan)',
  ordered: 'Dipesan',
  partial_received: 'Diterima Sebagian',
  received: 'Diterima Penuh',
  cancelled: 'Dibatalkan',
};

const PAY_LABEL: Record<PurchasePaymentStatus, string> = {
  unpaid: 'Belum Lunas (Hutang)',
  partial: 'Dibayar Sebagian',
  paid: 'Lunas',
};

export function PurchaseOrdersTab({
  suppliers,
  ingredients,
  units,
  canManage,
  onChanged,
}: {
  suppliers: SupplierItem[];
  ingredients: IngredientItem[];
  units: UnitItem[];
  canManage: boolean;
  onChanged: (message: string) => void;
}) {
  const [orders, setOrders] = useState<PurchaseOrderItem[]>([]);
  const [conversions, setConversions] = useState<UnitConversionItem[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');

  // Create PO modal
  const [createOpen, setCreateOpen] = useState(false);
  const [supplierId, setSupplierId] = useState('');
  const [poStatus, setPoStatus] = useState<'draft' | 'ordered'>('ordered');
  const [expectedDate, setExpectedDate] = useState('');
  const [discountIdr, setDiscountIdr] = useState('0');
  const [extraCostIdr, setExtraCostIdr] = useState('0');
  const [paidAmountIdr, setPaidAmountIdr] = useState('0');
  const [createCashAccountId, setCreateCashAccountId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<DraftPoLine[]>([]);
  const [savingPo, setSavingPo] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Receive goods modal
  const [receiveTarget, setReceiveTarget] = useState<PurchaseOrderItem | null>(null);
  const [receiveQtys, setReceiveQtys] = useState<Record<number, string>>({});
  const [receiveDiscount, setReceiveDiscount] = useState('0');
  const [receiveExtraCost, setReceiveExtraCost] = useState('0');
  const [receiveNotes, setReceiveNotes] = useState('');
  const [receiving, setReceiving] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);

  // Payment modal
  const [payTarget, setPayTarget] = useState<PurchaseOrderItem | null>(null);
  const [addPaymentInput, setAddPaymentInput] = useState('0');
  const [payCashAccountId, setPayCashAccountId] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Cancel confirm
  const [cancelTarget, setCancelTarget] = useState<PurchaseOrderItem | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);

  const activeSuppliers = suppliers.filter((s) => s.isActive);
  const activeIngredients = ingredients.filter((i) => !i.isArchived);
  const activeUnits = units.filter((u) => u.isActive);
  const conversionEdges = useMemo(
    () =>
      conversions.map((c) => ({
        fromUnitId: c.fromUnitId,
        toUnitId: c.toUnitId,
        multiplier: c.multiplier,
        isActive: c.isActive,
      })),
    [conversions],
  );

  function getCompatibleUnits(ingredientIdStr: string): UnitItem[] {
    const ing = activeIngredients.find((i) => String(i.id) === ingredientIdStr);
    if (!ing) return activeUnits;
    const compatible = activeUnits.filter(
      (u) => u.id === ing.baseUnitId || convertUnitQuantity(1, u.id, ing.baseUnitId, conversionEdges).ok,
    );
    return compatible.length > 0 ? compatible : activeUnits.filter((u) => u.id === ing.baseUnitId);
  }

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [poRes, convRes, cashRes] = await Promise.all([
        api.getPurchaseOrders({
          search: search.trim() || undefined,
          status: statusFilter,
        }),
        api.getUnitConversions().catch(() => ({ conversions: [] as UnitConversionItem[] })),
        canManage
          ? api.getCashAccounts().catch(() => ({ cashAccounts: [] as CashAccountItem[] }))
          : Promise.resolve({ cashAccounts: [] as CashAccountItem[] }),
      ]);
      setOrders(poRes.orders);
      setConversions(convRes.conversions);
      setCashAccounts(cashRes.cashAccounts.filter((c) => c.isActive));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat daftar Purchase Order.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, canManage]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  function openCreatePo() {
    setSupplierId(activeSuppliers[0] ? String(activeSuppliers[0].id) : '');
    setPoStatus('ordered');
    setExpectedDate('');
    setDiscountIdr('0');
    setExtraCostIdr('0');
    setPaidAmountIdr('0');
    const defaultCash = cashAccounts.find((c) => c.isDefault) ?? cashAccounts[0];
    setCreateCashAccountId(defaultCash ? String(defaultCash.id) : '');
    setNotes('');
    setCreateError(null);
    const firstIng = activeIngredients[0];
    setLines(
      firstIng
        ? [
            {
              ingredientId: String(firstIng.id),
              quantityOrdered: '1',
              unitId: String(firstIng.baseUnitId),
              unitPriceIdr: '0',
            },
          ]
        : [],
    );
    setCreateOpen(true);
  }

  function addDraftLine() {
    const firstIng = activeIngredients[0];
    if (!firstIng) return;
    setLines((prev) => [
      ...prev,
      {
        ingredientId: String(firstIng.id),
        quantityOrdered: '1',
        unitId: String(firstIng.baseUnitId),
        unitPriceIdr: '0',
      },
    ]);
  }

  const poPreviewTotals = useMemo(
    () =>
      computePurchaseOrderTotals({
        items: lines.map((l) => ({
          quantityOrdered: Math.max(0, Number(l.quantityOrdered) || 0),
          unitPriceIdr: Math.max(0, Number(l.unitPriceIdr) || 0),
        })),
        discountIdr: Math.max(0, Number(discountIdr) || 0),
        extraCostIdr: Math.max(0, Number(extraCostIdr) || 0),
      }),
    [lines, discountIdr, extraCostIdr],
  );

  async function handleSavePo(e: FormEvent) {
    e.preventDefault();
    setSavingPo(true);
    setCreateError(null);
    try {
      const res = await api.createPurchaseOrder({
        supplierId: Number(supplierId),
        status: poStatus,
        discountIdr: Number(discountIdr || 0),
        extraCostIdr: Number(extraCostIdr || 0),
        paidAmountIdr: Number(paidAmountIdr || 0),
        cashAccountId:
          Number(paidAmountIdr || 0) > 0 && createCashAccountId ? Number(createCashAccountId) : undefined,
        expectedDate,
        notes: notes.trim(),
        items: lines.map((l) => ({
          ingredientId: Number(l.ingredientId),
          quantityOrdered: Number(l.quantityOrdered),
          unitId: Number(l.unitId),
          unitPriceIdr: Number(l.unitPriceIdr),
        })),
      });
      setCreateOpen(false);
      await loadOrders();
      onChanged(res.message);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Gagal membuat Purchase Order.');
    } finally {
      setSavingPo(false);
    }
  }

  async function handleMarkOrdered(po: PurchaseOrderItem) {
    setError(null);
    try {
      const res = await api.updatePurchaseOrder(po.id, { status: 'ordered' });
      await loadOrders();
      onChanged(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim Purchase Order.');
    }
  }

  function openReceiveModal(po: PurchaseOrderItem) {
    setReceiveTarget(po);
    const map: Record<number, string> = {};
    for (const item of po.items) {
      const rem = Math.max(0, Math.round((item.quantityOrdered - item.quantityReceived) * 1e6) / 1e6);
      if (rem > 0) map[item.id] = String(rem);
    }
    setReceiveQtys(map);
    setReceiveDiscount(po.status === 'draft' || po.status === 'ordered' ? String(po.discountIdr) : '0');
    setReceiveExtraCost(po.status === 'draft' || po.status === 'ordered' ? String(po.extraCostIdr) : '0');
    setReceiveNotes('');
    setReceiveError(null);
  }

  async function handleConfirmReceive(e: FormEvent) {
    e.preventDefault();
    if (!receiveTarget) return;
    setReceiving(true);
    setReceiveError(null);
    try {
      const itemsToReceive = receiveTarget.items
        .map((it) => ({
          purchaseItemId: it.id,
          quantityReceived: Number(receiveQtys[it.id] || 0),
        }))
        .filter((it) => Number.isFinite(it.quantityReceived) && it.quantityReceived > 0);

      if (itemsToReceive.length === 0) {
        setReceiveError('Masukkan kuantitas penerimaan > 0 untuk minimal satu bahan.');
        setReceiving(false);
        return;
      }

      const res = await api.receivePurchaseOrder(receiveTarget.id, {
        items: itemsToReceive,
        discountIdr: Number(receiveDiscount || 0),
        extraCostIdr: Number(receiveExtraCost || 0),
        notes: receiveNotes.trim(),
      });
      setReceiveTarget(null);
      await loadOrders();
      onChanged(res.message);
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : 'Gagal mengonfirmasi penerimaan barang.');
    } finally {
      setReceiving(false);
    }
  }

  function openPaymentModal(po: PurchaseOrderItem) {
    setPayTarget(po);
    const remaining = Math.max(0, po.totalIdr - po.paidAmountIdr);
    setAddPaymentInput(String(remaining));
    const defaultCash = cashAccounts.find((c) => c.isDefault) ?? cashAccounts[0];
    setPayCashAccountId(defaultCash ? String(defaultCash.id) : '');
    setPayError(null);
  }

  async function handleConfirmPayment(e: FormEvent) {
    e.preventDefault();
    if (!payTarget) return;
    setPayBusy(true);
    setPayError(null);
    try {
      const res = await api.updatePurchasePayment(payTarget.id, {
        addPaymentIdr: Number(addPaymentInput),
        cashAccountId: payCashAccountId ? Number(payCashAccountId) : undefined,
      });
      setPayTarget(null);
      await loadOrders();
      onChanged(res.message);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Gagal mencatat pembayaran.');
    } finally {
      setPayBusy(false);
    }
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) return;
    setCancelBusy(true);
    setError(null);
    try {
      const res = await api.updatePurchaseOrder(cancelTarget.id, { status: 'cancelled' });
      setCancelTarget(null);
      await loadOrders();
      onChanged(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membatalkan Purchase Order.');
    } finally {
      setCancelBusy(false);
    }
  }

  return (
    <GlassPanel className="p-6 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nomor PO atau nama supplier..."
              aria-label="Cari Purchase Order"
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter status PO"
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800"
          >
            <option value="all">Semua Status PO</option>
            <option value="draft">Draft</option>
            <option value="ordered">Dipesan</option>
            <option value="partial_received">Diterima Sebagian</option>
            <option value="received">Diterima Penuh</option>
            <option value="cancelled">Dibatalkan</option>
          </select>
        </div>

        {canManage && (
          <button
            type="button"
            disabled={activeSuppliers.length === 0 || activeIngredients.length === 0}
            onClick={openCreatePo}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Buat Purchase Order</span>
          </button>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {loading ? (
        <SkeletonRows rows={5} />
      ) : orders.length === 0 ? (
        <EmptyState
          title="Belum ada Purchase Order"
          description="Buat PO ke supplier terdaftar untuk memesan bahan baku. Stok akan bertambah setelah penerimaan barang dikonfirmasi."
        />
      ) : (
        <div className="space-y-4">
          {orders.map((po) => {
            const debtIdr = Math.max(0, po.totalIdr - po.paidAmountIdr);
            return (
              <div key={po.id} className="rounded-xl border border-slate-200/90 bg-white/85 p-4 space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-slate-200/70 pb-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900">{po.poNumber}</span>
                      <span className="text-slate-400">·</span>
                      <span className="text-sm font-semibold text-teal-800">{po.supplierName}</span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      Dibuat {new Date(po.createdAt).toLocaleString('id-ID')} oleh {po.createdByName}
                      {po.expectedDate ? ` · Estimasi tiba: ${po.expectedDate}` : ''}
                    </p>
                  </div>

                  <div className="text-left sm:text-right text-xs">
                    <p
                      className={`font-semibold ${
                        po.status === 'received'
                          ? 'text-emerald-700'
                          : po.status === 'cancelled'
                            ? 'text-slate-500'
                            : 'text-amber-800'
                      }`}
                    >
                      {STATUS_LABEL[po.status]}
                    </p>
                    <p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-slate-900">
                      Total: {formatIdr(po.totalIdr)}
                    </p>
                    <p className="text-slate-600 tabular-nums">
                      {PAY_LABEL[po.paymentStatus]}
                      {debtIdr > 0 && po.status !== 'cancelled' ? ` · Sisa hutang ${formatIdr(debtIdr)}` : ''}
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[540px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-3">Bahan Baku</th>
                        <th className="py-1.5 pr-3 text-right">Dipesan</th>
                        <th className="py-1.5 pr-3 text-right">Diterima</th>
                        <th className="py-1.5 pr-3 text-right">Harga Beli</th>
                        <th className="py-1.5 text-right">Subtotal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {po.items.map((it) => (
                        <tr key={it.id}>
                          <td className="py-1.5 pr-3 font-medium text-slate-900">
                            {it.ingredientName}{' '}
                            <span className="font-mono text-slate-400">({it.ingredientSku})</span>
                          </td>
                          <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-slate-800">
                            {it.quantityOrdered} {it.unitCode}
                          </td>
                          <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-teal-800 font-semibold">
                            {it.quantityReceived} {it.unitCode}
                          </td>
                          <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-slate-700">
                            {formatIdr(it.unitPriceIdr)} / {it.unitCode}
                          </td>
                          <td className="py-1.5 text-right font-mono tabular-nums text-slate-900">
                            {formatIdr(it.lineTotalIdr)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {canManage && po.status !== 'cancelled' && (
                  <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-2.5">
                    {po.status === 'draft' && (
                      <button
                        type="button"
                        onClick={() => void handleMarkOrdered(po)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-teal-700" />
                        <span>Tandai Dipesan</span>
                      </button>
                    )}
                    {(po.status === 'draft' || po.status === 'ordered' || po.status === 'partial_received') && (
                      <button
                        type="button"
                        onClick={() => openReceiveModal(po)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-teal-700 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-800"
                      >
                        <PackageCheck className="h-3.5 w-3.5" />
                        <span>Konfirmasi Terima Barang</span>
                      </button>
                    )}
                    {po.paymentStatus !== 'paid' && (
                      <button
                        type="button"
                        onClick={() => openPaymentModal(po)}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <CreditCard className="h-3.5 w-3.5" />
                        <span>Catat Pembayaran</span>
                      </button>
                    )}
                    {(po.status === 'draft' || po.status === 'ordered') && (
                      <button
                        type="button"
                        onClick={() => setCancelTarget(po)}
                        className="min-h-[34px] rounded-lg border border-red-200 bg-white px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        Batalkan PO
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create PO Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="po-create-title"
        >
          <div className="glass-panel-solid max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 id="po-create-title" className="text-lg font-semibold text-slate-900">
                  Buat Purchase Order Baru
                </h3>
                <p className="text-xs text-slate-500">
                  Pembuatan PO belum menambah stok bahan baku hingga penerimaan barang dikonfirmasi.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Tutup modal buat PO"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSavePo} className="mt-4 space-y-4">
              {createError && <ErrorBanner message={createError} onDismiss={() => setCreateError(null)} />}

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="po-sup" className="block text-xs font-medium text-slate-700">
                    Supplier
                  </label>
                  <select
                    id="po-sup"
                    required
                    value={supplierId}
                    onChange={(e) => setSupplierId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    {activeSuppliers.map((s) => (
                      <option key={s.id} value={String(s.id)}>
                        {s.name} ({s.paymentTerms})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="po-status" className="block text-xs font-medium text-slate-700">
                    Status Awal
                  </label>
                  <select
                    id="po-status"
                    value={poStatus}
                    onChange={(e) => setPoStatus(e.target.value as 'draft' | 'ordered')}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="ordered">Dipesan (Siap Terima)</option>
                    <option value="draft">Draft</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="po-date" className="block text-xs font-medium text-slate-700">
                    Estimasi Tanggal Tiba
                  </label>
                  <input
                    id="po-date"
                    type="date"
                    value={expectedDate}
                    onChange={(e) => setExpectedDate(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-slate-700">Daftar Bahan Dibeli</p>
                  <button
                    type="button"
                    onClick={addDraftLine}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Tambah Baris</span>
                  </button>
                </div>

                {lines.map((line, idx) => (
                  <div
                    key={idx}
                    className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-12 sm:items-end"
                  >
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] text-slate-600">Bahan Baku</label>
                      <select
                        value={line.ingredientId}
                        onChange={(e) => {
                          const nextIngId = e.target.value;
                          const ing = activeIngredients.find((i) => String(i.id) === nextIngId);
                          setLines((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? {
                                    ...row,
                                    ingredientId: nextIngId,
                                    unitId: ing ? String(ing.baseUnitId) : row.unitId,
                                  }
                                : row,
                            ),
                          );
                        }}
                        aria-label={`Bahan baris ${idx + 1}`}
                        className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                      >
                        {activeIngredients.map((i) => (
                          <option key={i.id} value={String(i.id)}>
                            {i.name} (Dasar: {i.baseUnitCode})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-slate-600">Qty Beli</label>
                      <input
                        type="number"
                        step="any"
                        min="0.0001"
                        required
                        value={line.quantityOrdered}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, quantityOrdered: val } : row)),
                          );
                        }}
                        aria-label={`Kuantitas beli baris ${idx + 1}`}
                        className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] text-slate-600">Satuan</label>
                      <select
                        value={line.unitId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, unitId: val } : row)),
                          );
                        }}
                        aria-label={`Satuan beli baris ${idx + 1}`}
                        className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs"
                      >
                        {getCompatibleUnits(line.ingredientId).map((u) => (
                          <option key={u.id} value={String(u.id)}>
                            {u.code}
                          </option>
                        ))}
                      </select>
                      {(() => {
                        const ing = activeIngredients.find((i) => String(i.id) === line.ingredientId);
                        const qtyVal = Number(line.quantityOrdered);
                        const unitNum = Number(line.unitId);
                        if (!ing || !Number.isFinite(qtyVal) || qtyVal <= 0 || unitNum === ing.baseUnitId) {
                          return null;
                        }
                        const conv = convertUnitQuantity(qtyVal, unitNum, ing.baseUnitId, conversionEdges);
                        return conv.ok ? (
                          <p className="mt-0.5 font-mono text-[10px] text-teal-800 tabular-nums">
                            = {conv.quantity} {ing.baseUnitCode}
                          </p>
                        ) : null;
                      })()}
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] text-slate-600">Harga Beli / Satuan (Rp)</label>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        required
                        value={line.unitPriceIdr}
                        onChange={(e) => {
                          const val = e.target.value;
                          setLines((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, unitPriceIdr: val } : row)),
                          );
                        }}
                        aria-label={`Harga beli baris ${idx + 1}`}
                        className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      {lines.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label={`Hapus baris ${idx + 1}`}
                          className="rounded-lg p-2 text-slate-400 hover:bg-white hover:text-red-700"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="po-discount" className="block text-xs font-medium text-slate-700">
                    Diskon Pembelian (Rp)
                  </label>
                  <input
                    id="po-discount"
                    type="number"
                    min={0}
                    step={1}
                    value={discountIdr}
                    onChange={(e) => setDiscountIdr(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="po-extra" className="block text-xs font-medium text-slate-700">
                    Biaya Ongkir / Tambahan (Rp)
                  </label>
                  <input
                    id="po-extra"
                    type="number"
                    min={0}
                    step={1}
                    value={extraCostIdr}
                    onChange={(e) => setExtraCostIdr(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="po-paid" className="block text-xs font-medium text-slate-700">
                    DP / Dibayar Awal (Rp)
                  </label>
                  <input
                    id="po-paid"
                    type="number"
                    min={0}
                    step={1}
                    value={paidAmountIdr}
                    onChange={(e) => setPaidAmountIdr(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              {Number(paidAmountIdr || 0) > 0 && cashAccounts.length > 0 && (
                <div>
                  <label htmlFor="po-create-cash" className="block text-xs font-medium text-slate-700">
                    Sumber Dana DP (Akun Kas / Bank)
                  </label>
                  <select
                    id="po-create-cash"
                    value={createCashAccountId}
                    onChange={(e) => setCreateCashAccountId(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    {cashAccounts.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name} ({c.coaCode}) — Saldo {formatIdr(c.balanceIdr)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs">
                <span>Subtotal: {formatIdr(poPreviewTotals.subtotalIdr)}</span>
                <span className="font-mono text-sm font-bold text-teal-800 tabular-nums">
                  Total PO: {formatIdr(poPreviewTotals.totalIdr)}
                </span>
              </div>

              <div>
                <label htmlFor="po-notes" className="block text-xs font-medium text-slate-700">
                  Catatan PO (Opsional)
                </label>
                <input
                  id="po-notes"
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Instruksi pengiriman / nomor invoice supplier"
                  className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingPo}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {savingPo ? 'Menyimpan PO...' : 'Simpan Purchase Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receive Goods Modal */}
      {receiveTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gr-modal-title"
        >
          <div className="glass-panel-solid max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 id="gr-modal-title" className="text-lg font-semibold text-slate-900">
                  Konfirmasi Penerimaan Barang · {receiveTarget.poNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  Supplier: {receiveTarget.supplierName}. Stok &amp; Weighted Average Cost akan diperbarui otomatis.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiveTarget(null)}
                aria-label="Tutup modal penerimaan barang"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmReceive} className="mt-4 space-y-4">
              {receiveError && <ErrorBanner message={receiveError} onDismiss={() => setReceiveError(null)} />}

              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                {receiveTarget.items.map((it) => {
                  const remaining = Math.max(0, Math.round((it.quantityOrdered - it.quantityReceived) * 1e6) / 1e6);
                  if (remaining <= 0) return null;
                  return (
                    <div key={it.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{it.ingredientName}</p>
                        <p className="text-xs text-slate-500 tabular-nums">
                          Sisa pesanan: {remaining} {it.unitCode} · Harga: {formatIdr(it.unitPriceIdr)}/{it.unitCode}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          step="any"
                          min={0}
                          max={remaining}
                          value={receiveQtys[it.id] ?? ''}
                          onChange={(e) =>
                            setReceiveQtys((prev) => ({ ...prev, [it.id]: e.target.value }))
                          }
                          aria-label={`Kuantitas diterima ${it.ingredientName}`}
                          className="w-28 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 font-mono text-sm tabular-nums"
                        />
                        <span className="font-mono text-xs text-slate-600">{it.unitCode}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="gr-disc" className="block text-xs font-medium text-slate-700">
                    Diskon Penerimaan Ini (Rp)
                  </label>
                  <input
                    id="gr-disc"
                    type="number"
                    min={0}
                    step={1}
                    value={receiveDiscount}
                    onChange={(e) => setReceiveDiscount(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="gr-extra" className="block text-xs font-medium text-slate-700">
                    Biaya Ongkir / Tambahan Penerimaan (Rp)
                  </label>
                  <input
                    id="gr-extra"
                    type="number"
                    min={0}
                    step={1}
                    value={receiveExtraCost}
                    onChange={(e) => setReceiveExtraCost(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              {(() => {
                const gross = receiveTarget.items.reduce((acc, it) => {
                  const q = Math.max(0, Number(receiveQtys[it.id] || 0) || 0);
                  return acc + Math.round(q * it.unitPriceIdr);
                }, 0);
                const disc = Math.max(0, Number(receiveDiscount || 0) || 0);
                const extra = Math.max(0, Number(receiveExtraCost || 0) || 0);
                const estNet = Math.max(0, gross - disc + extra);
                return (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-600">Estimasi Nilai Penerimaan Ini (Gross - Diskon + Ongkir)</span>
                      <span className="font-mono font-bold text-teal-800 tabular-nums">{formatIdr(estNet)}</span>
                    </div>
                    {receiveTarget.status === 'partial_received' && (
                      <p className="text-[11px] text-amber-800">
                        PO diterima bertahap: masukkan diskon atau ongkir khusus pengiriman ini saja agar tidak terhitung ganda.
                      </p>
                    )}
                  </div>
                );
              })()}

              <div>
                <label htmlFor="gr-notes" className="block text-xs font-medium text-slate-700">
                  Catatan Penerimaan / Surat Jalan (Opsional)
                </label>
                <input
                  id="gr-notes"
                  type="text"
                  maxLength={300}
                  value={receiveNotes}
                  onChange={(e) => setReceiveNotes(e.target.value)}
                  placeholder="Misal: Nomor surat jalan SJ-004, kemasan utuh"
                  className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReceiveTarget(null)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={receiving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {receiving ? 'Mengonfirmasi...' : 'Konfirmasi & Tambah Stok'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Payment Modal */}
      {payTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pay-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 id="pay-modal-title" className="text-lg font-semibold text-slate-900">
                Catat Pembayaran · {payTarget.poNumber}
              </h3>
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                aria-label="Tutup modal pembayaran PO"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmPayment} className="mt-4 space-y-4">
              {payError && <ErrorBanner message={payError} onDismiss={() => setPayError(null)} />}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 tabular-nums">
                <p>Total Tagihan PO: {formatIdr(payTarget.totalIdr)}</p>
                <p>Sudah Dibayar: {formatIdr(payTarget.paidAmountIdr)}</p>
                <p className="font-bold text-slate-900">
                  Sisa Hutang: {formatIdr(Math.max(0, payTarget.totalIdr - payTarget.paidAmountIdr))}
                </p>
              </div>
              <div>
                <label htmlFor="po-add-pay" className="block text-sm font-medium text-slate-700">
                  Nominal Pembayaran Baru (Rp)
                </label>
                <input
                  id="po-add-pay"
                  type="number"
                  min={1}
                  max={Math.max(1, payTarget.totalIdr - payTarget.paidAmountIdr)}
                  step={1}
                  required
                  value={addPaymentInput}
                  onChange={(e) => setAddPaymentInput(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                />
              </div>
              {cashAccounts.length > 0 && (
                <div>
                  <label htmlFor="po-pay-cash" className="block text-sm font-medium text-slate-700">
                    Sumber Dana (Kas / Bank)
                  </label>
                  <select
                    id="po-pay-cash"
                    value={payCashAccountId}
                    onChange={(e) => setPayCashAccountId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    {cashAccounts.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name} ({c.coaCode}) — Saldo {formatIdr(c.balanceIdr)}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPayTarget(null)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={payBusy}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {payBusy ? 'Menyimpan...' : 'Simpan Pembayaran'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={cancelTarget !== null}
        title="Batalkan Purchase Order?"
        description={`Purchase Order "${cancelTarget?.poNumber}" ke ${cancelTarget?.supplierName} akan dibatalkan dan tidak lagi dapat menerima barang.`}
        confirmLabel="Ya, Batalkan PO"
        danger
        busy={cancelBusy}
        onConfirm={() => void handleConfirmCancel()}
        onCancel={() => setCancelTarget(null)}
      />
    </GlassPanel>
  );
}
