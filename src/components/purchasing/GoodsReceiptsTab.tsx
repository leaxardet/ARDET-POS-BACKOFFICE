import { useCallback, useEffect, useState } from 'react';
import { PackageCheck } from 'lucide-react';
import { api } from '../../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../LiquidGlass.tsx';
import { formatIdr, milliIdrToIdr } from '../../lib/masterData.ts';
import type { GoodsReceiptItem } from '../../types/coreOps.ts';

export function GoodsReceiptsTab() {
  const [receipts, setReceipts] = useState<GoodsReceiptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getGoodsReceipts();
      setReceipts(res.receipts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat riwayat penerimaan barang.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReceipts();
  }, [loadReceipts]);

  return (
    <GlassPanel className="p-6 space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <PackageCheck className="h-4 w-4 text-teal-700" aria-hidden="true" />
          <span>Riwayat Penerimaan Barang (Goods Receipts)</span>
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Dokumen penerimaan yang telah menambah saldo stok bahan baku dan memperbarui biaya rata-rata tertimbang.
        </p>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {loading ? (
        <SkeletonRows rows={4} />
      ) : receipts.length === 0 ? (
        <EmptyState
          title="Belum ada penerimaan barang"
          description="Konfirmasi penerimaan barang pada salah satu Purchase Order agar dokumen Goods Receipt tercatat di sini."
        />
      ) : (
        <div className="space-y-4">
          {receipts.map((gr) => (
            <div key={gr.id} className="rounded-xl border border-slate-200/90 bg-white/85 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5">
                <div>
                  <p className="font-mono text-sm font-bold text-slate-900">
                    {gr.receiptNumber} · <span className="text-teal-800">{gr.poNumber}</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    Supplier: {gr.supplierName} · Diterima oleh {gr.receivedByName} pada{' '}
                    {new Date(gr.createdAt).toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="text-right text-xs tabular-nums">
                  <p className="font-mono text-sm font-bold text-slate-900">
                    Nilai Bersih: {formatIdr(gr.totalReceivedIdr)}
                  </p>
                  {(gr.discountIdr > 0 || gr.extraCostIdr > 0) && (
                    <p className="text-slate-500">
                      Diskon {formatIdr(gr.discountIdr)} · Ongkir/Tambahan {formatIdr(gr.extraCostIdr)}
                    </p>
                  )}
                </div>
              </div>

              {gr.notes && <p className="text-xs text-slate-600">Catatan: {gr.notes}</p>}

              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-1.5 pr-3">Bahan Baku</th>
                      <th className="py-1.5 pr-3 text-right">Qty Diterima</th>
                      <th className="py-1.5 pr-3 text-right">Konversi Dasar</th>
                      <th className="py-1.5 text-right">Biaya Efektif / Satuan Dasar</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {gr.items.map((it) => (
                      <tr key={it.id}>
                        <td className="py-1.5 pr-3 font-medium text-slate-900">{it.ingredientName}</td>
                        <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-slate-800">
                          {it.quantityReceived} {it.unitCode}
                        </td>
                        <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-teal-800 font-semibold">
                          +{it.quantityInBaseUnit} {it.baseUnitCode}
                        </td>
                        <td className="py-1.5 text-right font-mono tabular-nums text-slate-900">
                          {formatIdr(milliIdrToIdr(it.effectiveCostPerBaseMilliIdr))} / {it.baseUnitCode}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </GlassPanel>
  );
}
