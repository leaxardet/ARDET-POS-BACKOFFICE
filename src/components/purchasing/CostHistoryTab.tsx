import { useCallback, useEffect, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { api } from '../../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../LiquidGlass.tsx';
import { formatIdr, milliIdrToIdr } from '../../lib/masterData.ts';
import type { CostHistoryItem } from '../../types/coreOps.ts';

export function CostHistoryTab() {
  const [histories, setHistories] = useState<CostHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCostHistories();
      setHistories(res.histories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat histori harga beli bahan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <GlassPanel className="p-6 space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <TrendingUp className="h-4 w-4 text-teal-700" aria-hidden="true" />
          <span>Histori Harga Beli &amp; Perubahan Weighted Average Cost (PRD 5.8)</span>
        </h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Melacak perubahan biaya rata-rata bahan baku setiap kali penerimaan barang dikonfirmasi.
        </p>
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {loading ? (
        <SkeletonRows rows={4} />
      ) : histories.length === 0 ? (
        <EmptyState
          title="Belum ada histori perubahan harga beli"
          description="Histori harga beli akan otomatis tercatat ketika barang dari Purchase Order diterima."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                <th className="py-2.5 pr-4">Waktu &amp; Referensi</th>
                <th className="py-2.5 pr-4">Bahan Baku</th>
                <th className="py-2.5 pr-4 text-right">Qty Masuk</th>
                <th className="py-2.5 pr-4 text-right">Harga Beli / Dasar</th>
                <th className="py-2.5 pr-4 text-right">Rata-Rata Sebelum</th>
                <th className="py-2.5 text-right">Rata-Rata Baru</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70">
              {histories.map((h) => (
                <tr key={h.id} className="hover:bg-white/60">
                  <td className="py-3 pr-4 text-xs text-slate-600">
                    <p className="font-mono font-semibold text-slate-900">{h.sourceRef || '-'}</p>
                    <p>{new Date(h.createdAt).toLocaleString('id-ID')}</p>
                  </td>
                  <td className="py-3 pr-4">
                    <p className="font-semibold text-slate-900">{h.ingredientName}</p>
                    <p className="font-mono text-xs text-slate-500">{h.ingredientSku}</p>
                  </td>
                  <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums text-emerald-700 font-semibold">
                    +{h.quantityBaseAdded} {h.baseUnitCode}
                  </td>
                  <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums text-slate-800">
                    {formatIdr(milliIdrToIdr(h.purchaseUnitCostMilliIdr))} / {h.baseUnitCode}
                  </td>
                  <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums text-slate-500">
                    {formatIdr(milliIdrToIdr(h.prevAvgCostMilliIdr))}
                  </td>
                  <td className="py-3 text-right font-mono text-xs font-bold tabular-nums text-teal-800">
                    {formatIdr(milliIdrToIdr(h.newAvgCostMilliIdr))} / {h.baseUnitCode}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </GlassPanel>
  );
}
