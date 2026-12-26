import { useCallback, useEffect, useMemo, useState } from 'react';
import { Camera, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { api } from '../api/client.ts';
import {
  EmptyState,
  ErrorBanner,
  GlassPanel,
  SkeletonRows,
  SuccessBanner,
} from '../components/LiquidGlass.tsx';
import { formatIdr } from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type { HppProductOverviewItem, HppSnapshotItem } from '../types/financial.ts';

type HppTab = 'live' | 'snapshots';

export function HppPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'hpp.manage');
  const [tab, setTab] = useState<HppTab>('live');
  const [items, setItems] = useState<HppProductOverviewItem[]>([]);
  const [summary, setSummary] = useState({
    totalItems: 0,
    withRecipeCount: 0,
    missingRecipeCount: 0,
    lowMarginCount: 0,
    zeroCostWarningCount: 0,
    averageMarginPercent: 0,
  });
  const [snapshots, setSnapshots] = useState<HppSnapshotItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'low_margin' | 'no_recipe' | 'zero_cost'>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ovRes, snRes] = await Promise.all([
        api.getHppOverview(),
        api.getHppSnapshots({ pageSize: 50 }),
      ]);
      setItems(ovRes.items);
      setSummary(ovRes.summary);
      setSnapshots(snRes.snapshots);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data HPP produk.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (q) {
        const hay = `${it.productName} ${it.variantName ?? ''} ${it.effectiveSku} ${it.categoryName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filterMode === 'low_margin') return it.hasActiveRecipe && it.marginPercent < 30;
      if (filterMode === 'no_recipe') return !it.hasActiveRecipe;
      if (filterMode === 'zero_cost') return it.hasActiveRecipe && it.hasZeroCostIngredient;
      return true;
    });
  }, [items, search, filterMode]);

  async function handleSnapshotSingle(item: HppProductOverviewItem) {
    setSavingKey(item.key);
    setError(null);
    setSuccess(null);
    try {
      const res = await api.createHppSnapshot({
        mode: 'single',
        productId: item.productId,
        variantId: item.variantId,
        notes: 'Snapshot manual dari menu HPP Produk',
      });
      setSuccess(res.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan snapshot HPP.');
    } finally {
      setSavingKey(null);
    }
  }

  async function handleSnapshotAll() {
    setSavingKey('ALL');
    setError(null);
    setSuccess(null);
    try {
      const res = await api.createHppSnapshot({
        mode: 'all',
        notes: 'Penguncian massal HPP Weighted Average',
      });
      setSuccess(res.message);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan snapshot massal HPP.');
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">HPP Produk &amp; Margin</h1>
            <p className="mt-1 text-sm text-slate-600">
              Kalkulasi otomatis dari versi resep aktif dan biaya rata-rata tertimbang (Weighted Average) bahan baku.
            </p>
          </div>
          {canManage && summary.withRecipeCount > 0 && (
            <button
              type="button"
              disabled={savingKey !== null}
              onClick={() => void handleSnapshotAll()}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              <span>{savingKey === 'ALL' ? 'Mengunci...' : 'Kunci Semua Snapshot HPP'}</span>
            </button>
          )}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4 border-t border-slate-200/80 pt-5">
          <div>
            <p className="text-xs text-slate-500">Produk / Varian Beresep</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {summary.withRecipeCount}
              <span className="ml-1.5 font-sans text-xs font-normal text-slate-500">
                / {summary.totalItems} item
              </span>
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Rata-rata Margin Kotor</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-teal-800">
              {summary.averageMarginPercent.toFixed(1)}%
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Margin di Bawah 30%</p>
            <p
              className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${
                summary.lowMarginCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {summary.lowMarginCount}
              <span className="ml-1.5 font-sans text-xs font-normal text-slate-500">item</span>
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Perlu Tinjauan Data</p>
            <p className="mt-1 text-sm font-medium text-slate-800 tabular-nums">
              {summary.missingRecipeCount} tanpa resep · {summary.zeroCostWarningCount} bahan Rp0
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-4">
          <button
            type="button"
            onClick={() => setTab('live')}
            className={`min-h-[38px] rounded-xl px-4 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              tab === 'live'
                ? 'bg-teal-700 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Kalkulasi HPP Live
          </button>
          <button
            type="button"
            onClick={() => setTab('snapshots')}
            className={`min-h-[38px] rounded-xl px-4 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              tab === 'snapshots'
                ? 'bg-teal-700 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            Riwayat Snapshot ({snapshots.length})
          </button>
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}

      {tab === 'live' ? (
        <GlassPanel className="p-6 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari produk, varian, SKU, atau kategori..."
                aria-label="Cari HPP produk"
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-teal-600"
              />
            </div>
            <select
              aria-label="Filter status HPP"
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value as typeof filterMode)}
              className="min-h-[40px] rounded-xl border border-slate-200 bg-white pl-3 pr-8 text-sm"
            >
              <option value="all">Semua Produk &amp; Varian</option>
              <option value="low_margin">Margin &lt; 30%</option>
              <option value="no_recipe">Belum Ada Resep Aktif</option>
              <option value="zero_cost">Ada Bahan Biaya Rp0</option>
            </select>
          </div>

          {loading ? (
            <SkeletonRows rows={5} />
          ) : filteredItems.length === 0 ? (
            <EmptyState
              title="Tidak ada data HPP sesuai filter"
              description="Pastikan produk aktif sudah memiliki resep di menu Resep dan stok bahan sudah tercatat dengan harga modal."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="pb-3 pr-3 w-[32%]">Produk / Varian</th>
                    <th className="pb-3 pr-3">Resep Aktif</th>
                    <th className="pb-3 pr-3 text-right">Harga Jual</th>
                    <th className="pb-3 pr-3 text-right">HPP Live</th>
                    <th className="pb-3 pr-3 text-right">Laba Kotor</th>
                    <th className="pb-3 pr-3 text-right">Margin</th>
                    {canManage && <th className="pb-3 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {filteredItems.map((it) => {
                    const expanded = expandedKey === it.key;
                    const deltaFromLast =
                      it.lastSnapshotHppIdr !== null ? it.hppIdr - it.lastSnapshotHppIdr : null;
                    return (
                      <tr key={it.key} className="align-top hover:bg-white/50">
                        <td className="py-3 pr-3">
                          <button
                            type="button"
                            onClick={() => setExpandedKey(expanded ? null : it.key)}
                            className="flex items-start gap-2 text-left"
                          >
                            {expanded ? (
                              <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                            ) : (
                              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
                            )}
                            <div>
                              <p className="font-semibold text-slate-900">
                                {it.productName}
                                {it.variantName ? ` · ${it.variantName}` : ''}
                              </p>
                              <p className="text-xs text-slate-500">
                                <span className="font-mono">{it.effectiveSku}</span> · {it.categoryName}
                              </p>
                            </div>
                          </button>

                          {expanded && (
                            <div className="mt-2.5 ml-6 text-xs text-slate-700">
                              {it.ingredients.length === 0 ? (
                                <p className="text-slate-500">Belum ada komponen bahan pada resep aktif.</p>
                              ) : (
                                <div className="overflow-x-auto border-t border-slate-200 pt-2">
                                  <table className="w-full min-w-[420px] text-left">
                                    <thead>
                                      <tr className="text-[11px] text-slate-500">
                                        <th className="pb-1 pr-2">Bahan</th>
                                        <th className="pb-1 pr-2 text-right">Takaran</th>
                                        <th className="pb-1 pr-2 text-right">Biaya Rata-rata</th>
                                        <th className="pb-1 text-right">Subtotal HPP</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {it.ingredients.map((ing) => (
                                        <tr key={ing.ingredientId}>
                                          <td className="py-1 pr-2">{ing.ingredientName}</td>
                                          <td className="py-1 pr-2 text-right font-mono tabular-nums">
                                            {ing.quantityInBaseUnit} {ing.baseUnitCode}
                                          </td>
                                          <td
                                            className={`py-1 pr-2 text-right font-mono tabular-nums ${
                                              ing.avgCostMilliIdr <= 0 ? 'text-amber-700 font-semibold' : ''
                                            }`}
                                          >
                                            Rp{(ing.avgCostMilliIdr / 1000).toLocaleString('id-ID', {
                                              maximumFractionDigits: 2,
                                            })}
                                            /{ing.baseUnitCode}
                                          </td>
                                          <td className="py-1 text-right font-mono tabular-nums">
                                            {formatIdr(ing.lineCostIdr)}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3 pr-3 text-xs text-slate-600">
                          {it.hasActiveRecipe ? (
                            <>
                              <span className="font-mono font-medium text-slate-900">
                                v{it.recipeVersionNumber}
                              </span>
                              {it.hasZeroCostIngredient && (
                                <p className="mt-0.5 text-[11px] text-amber-800">Ada bahan Rp0</p>
                              )}
                            </>
                          ) : (
                            <span className="text-amber-800">Belum ada resep</span>
                          )}
                        </td>
                        <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-900">
                          {formatIdr(it.sellingPriceIdr)}
                        </td>
                        <td className="py-3 pr-3 text-right font-mono tabular-nums">
                          {it.hasActiveRecipe ? (
                            <>
                              <span className="font-semibold text-slate-900">{formatIdr(it.hppIdr)}</span>
                              {deltaFromLast !== null && deltaFromLast !== 0 && (
                                <p
                                  className={`text-[11px] ${
                                    deltaFromLast > 0 ? 'text-red-700' : 'text-emerald-700'
                                  }`}
                                >
                                  {deltaFromLast > 0 ? '+' : ''}
                                  {formatIdr(deltaFromLast)} vs snap
                                </p>
                              )}
                            </>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-800">
                          {it.hasActiveRecipe ? (
                            formatIdr(it.grossProfitIdr)
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td
                          className={`py-3 pr-3 text-right font-mono font-semibold tabular-nums ${
                            !it.hasActiveRecipe
                              ? 'text-slate-400'
                              : it.marginPercent < 30
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {it.hasActiveRecipe ? `${it.marginPercent.toFixed(1)}%` : '—'}
                        </td>
                        {canManage && (
                          <td className="py-3 text-right">
                            <button
                              type="button"
                              disabled={!it.hasActiveRecipe || savingKey !== null}
                              onClick={() => void handleSnapshotSingle(it)}
                              className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45 whitespace-nowrap"
                            >
                              {savingKey === it.key ? 'Menyimpan...' : 'Kunci Snapshot'}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </GlassPanel>
      ) : (
        <GlassPanel className="p-6">
          {loading ? (
            <SkeletonRows rows={5} />
          ) : snapshots.length === 0 ? (
            <EmptyState
              title="Belum ada riwayat snapshot HPP"
              description="Klik Kunci Snapshot pada tab Kalkulasi HPP Live untuk menyimpan arsip biaya produksi produk secara periodik."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="pb-3 pr-3">Kode &amp; Waktu</th>
                    <th className="pb-3 pr-3">Produk / Varian</th>
                    <th className="pb-3 pr-3 text-right">Harga Jual</th>
                    <th className="pb-3 pr-3 text-right">HPP Terkunci</th>
                    <th className="pb-3 pr-3 text-right">Margin</th>
                    <th className="pb-3">Catatan &amp; Oleh</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {snapshots.map((s) => (
                    <tr key={s.id} className="hover:bg-white/50">
                      <td className="py-3 pr-3">
                        <p className="font-mono text-xs font-semibold text-slate-900">{s.snapshotCode}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {new Date(s.createdAt).toLocaleString('id-ID')}
                        </p>
                      </td>
                      <td className="py-3 pr-3">
                        <p className="font-medium text-slate-900">
                          {s.productName}
                          {s.variantName ? ` · ${s.variantName}` : ''}
                        </p>
                        <p className="text-xs text-slate-500">Resep v{s.recipeVersionNumber ?? '-'}</p>
                      </td>
                      <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-800">
                        {formatIdr(s.sellingPriceIdr)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatIdr(s.hppIdr)}
                      </td>
                      <td className="py-3 pr-3 text-right font-mono font-semibold tabular-nums text-teal-800">
                        {s.marginPercent.toFixed(1)}%
                      </td>
                      <td className="py-3 text-xs text-slate-600">
                        <p>{s.notes}</p>
                        <p className="text-slate-400">Oleh {s.createdByName}</p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </GlassPanel>
      )}
    </div>
  );
}
