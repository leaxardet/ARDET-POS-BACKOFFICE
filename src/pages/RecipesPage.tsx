import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDownUp,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  History,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { api } from '../api/client.ts';
import {
  ConfirmModal,
  EmptyState,
  ErrorBanner,
  GlassPanel,
  SkeletonRows,
  SuccessBanner,
} from '../components/LiquidGlass.tsx';
import {
  computeGrossMargin,
  computeLineCostMilliIdr,
  convertUnitQuantity,
  formatIdr,
  milliIdrToIdr,
  toLocalDateTimeInputValue,
} from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type {
  IngredientItem,
  ProductItem,
  RecipeItem,
  UnitConversionItem,
  UnitItem,
} from '../types/masterData.ts';

type RecipeSort = 'name' | 'cost' | 'margin';
const PAGE_SIZE = 10;

interface RecipeDraftRow {
  ingredientId: string;
  quantity: string;
  unitId: string;
  notes: string;
}

export function RecipesPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'recipes.manage');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [recipes, setRecipes] = useState<RecipeItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [ingredients, setIngredients] = useState<IngredientItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [conversions, setConversions] = useState<UnitConversionItem[]>([]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'has_scheduled' | 'all'>('active');
  const [sortBy, setSortBy] = useState<RecipeSort>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  // Version history modal
  const [historyRecipe, setHistoryRecipe] = useState<RecipeItem | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Recipe active/inactive confirm modal
  const [toggleTarget, setToggleTarget] = useState<RecipeItem | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);

  // Recipe version composer modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRecipe, setEditingRecipe] = useState<RecipeItem | null>(null);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [recipeName, setRecipeName] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(() => toLocalDateTimeInputValue());
  const [versionNotes, setVersionNotes] = useState('');
  const [draftItems, setDraftItems] = useState<RecipeDraftRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [recRes, prodRes, ingRes, unitRes, convRes] = await Promise.all([
        api.getRecipes(),
        api.getProducts(),
        api.getIngredients(),
        api.getUnits(),
        api.getUnitConversions(),
      ]);
      setRecipes(recRes.recipes);
      setProducts(prodRes.products.filter((p) => !p.isArchived));
      setIngredients(ingRes.ingredients.filter((i) => !i.isArchived));
      setUnits(unitRes.units.filter((u) => u.isActive));
      setConversions(convRes.conversions.filter((c) => c.isActive));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data resep dan bahan baku.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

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

  const unrecipedProductCount = useMemo(() => {
    const activeProdWithRecipe = new Set(recipes.filter((r) => r.isActive).map((r) => r.productId));
    return products.filter((p) => !activeProdWithRecipe.has(p.id)).length;
  }, [products, recipes]);

  const filteredRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = recipes.filter((r) => {
      if (statusFilter === 'active' && !r.isActive) return false;
      if (statusFilter === 'inactive' && r.isActive) return false;
      if (statusFilter === 'has_scheduled' && !r.versions.some((v) => v.status === 'scheduled')) return false;
      if (!q) return true;
      return (
        r.name.toLowerCase().includes(q) ||
        r.productName.toLowerCase().includes(q) ||
        r.productSku.toLowerCase().includes(q) ||
        (r.variantName?.toLowerCase().includes(q) ?? false)
      );
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      const aCost = a.activeVersion?.estimatedCostIdr ?? 0;
      const bCost = b.activeVersion?.estimatedCostIdr ?? 0;
      if (sortBy === 'cost') return (aCost - bCost) * dir;
      if (sortBy === 'margin') {
        const aSell = a.variantPriceIdr ?? a.sellingPriceIdr;
        const bSell = b.variantPriceIdr ?? b.sellingPriceIdr;
        const aMargin = computeGrossMargin(aSell, aCost).marginPercent;
        const bMargin = computeGrossMargin(bSell, bCost).marginPercent;
        return (aMargin - bMargin) * dir;
      }
      return a.productName.localeCompare(b.productName) * dir;
    });
  }, [recipes, search, statusFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredRecipes.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedRecipes = useMemo(
    () => filteredRecipes.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredRecipes, currentPage],
  );

  const selectedProduct = useMemo(
    () => products.find((p) => String(p.id) === selectedProductId) ?? null,
    [products, selectedProductId],
  );

  // Live conversion & estimated HPP preview for draft rows
  const livePreview = useMemo(() => {
    let totalMilli = 0;
    let hasConversionError = false;

    const rows = draftItems.map((row) => {
      const ing = ingredients.find((i) => String(i.id) === row.ingredientId);
      const qty = Number(row.quantity);
      const uId = Number(row.unitId);
      if (!ing || !Number.isFinite(qty) || qty <= 0 || !uId) {
        return { valid: false, convertedText: '-', costIdr: 0, error: 'Lengkapi bahan, takaran, dan satuan' };
      }
      const conv = convertUnitQuantity(qty, uId, ing.baseUnitId, conversionEdges);
      if (!conv.ok) {
        hasConversionError = true;
        return { valid: false, convertedText: '-', costIdr: 0, error: conv.error };
      }
      const lineMilli = computeLineCostMilliIdr(conv.quantity, ing.avgCostMilliIdr ?? 0);
      totalMilli += lineMilli;
      return {
        valid: true,
        convertedText: `${conv.quantity} ${ing.baseUnitCode}`,
        costIdr: milliIdrToIdr(lineMilli),
        error: null as string | null,
      };
    });

    const totalCostIdr = milliIdrToIdr(totalMilli);
    const activeVariant = selectedProduct?.variants.find((v) => String(v.id) === selectedVariantId);
    const sellingPriceIdr = activeVariant ? activeVariant.priceIdr : selectedProduct?.sellingPriceIdr ?? 0;
    const margin = computeGrossMargin(sellingPriceIdr, totalCostIdr);

    return { rows, totalCostIdr, sellingPriceIdr, margin, hasConversionError };
  }, [draftItems, ingredients, conversionEdges, selectedProduct, selectedVariantId]);

  function openNewRecipe() {
    const firstProd = products[0];
    const firstIng = ingredients[0];
    setEditingRecipe(null);
    setSelectedProductId(firstProd ? String(firstProd.id) : '');
    setSelectedVariantId('');
    setRecipeName('');
    setEffectiveDate(toLocalDateTimeInputValue());
    setVersionNotes('Komposisi awal resep');
    setModalError(null);
    setDraftItems(
      firstIng
        ? [
            {
              ingredientId: String(firstIng.id),
              quantity: '1',
              unitId: String(firstIng.baseUnitId),
              notes: '',
            },
          ]
        : [],
    );
    setEditorOpen(true);
  }

  function openNewVersionForRecipe(r: RecipeItem) {
    setEditingRecipe(r);
    setSelectedProductId(String(r.productId));
    setSelectedVariantId(r.variantId ? String(r.variantId) : '');
    setRecipeName(r.name);
    setEffectiveDate(toLocalDateTimeInputValue());
    setVersionNotes('');
    setModalError(null);
    const baseItems = r.activeVersion?.items ?? [];
    setDraftItems(
      baseItems.length > 0
        ? baseItems.map((it) => ({
            ingredientId: String(it.ingredientId),
            quantity: String(it.quantity),
            unitId: String(it.unitId),
            notes: it.notes,
          }))
        : ingredients[0]
          ? [
              {
                ingredientId: String(ingredients[0].id),
                quantity: '1',
                unitId: String(ingredients[0].baseUnitId),
                notes: '',
              },
            ]
          : [],
    );
    setEditorOpen(true);
  }

  function addDraftRow() {
    const used = new Set(draftItems.map((d) => d.ingredientId));
    const nextIng = ingredients.find((i) => !used.has(String(i.id))) ?? ingredients[0];
    if (!nextIng) return;
    setDraftItems((prev) => [
      ...prev,
      {
        ingredientId: String(nextIng.id),
        quantity: '1',
        unitId: String(nextIng.baseUnitId),
        notes: '',
      },
    ]);
  }

  async function handleSaveRecipeVersion(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    try {
      const res = await api.createRecipeVersion({
        productId: Number(selectedProductId),
        variantId: selectedVariantId ? Number(selectedVariantId) : null,
        name: recipeName.trim() || undefined,
        effectiveFrom: new Date(effectiveDate).toISOString(),
        versionNotes: versionNotes.trim() || undefined,
        items: draftItems.map((d) => ({
          ingredientId: Number(d.ingredientId),
          quantity: Number(d.quantity),
          unitId: Number(d.unitId),
          notes: d.notes.trim() || undefined,
        })),
      });
      setSuccess(res.message);
      setEditorOpen(false);
      await loadAll();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal menyimpan versi resep.');
    } finally {
      setSaving(false);
    }
  }

  async function handleActivateScheduledVersion(recipeId: number, versionId: number) {
    setHistoryError(null);
    try {
      await api.updateRecipeStatus(recipeId, { activateVersionId: versionId });
      setSuccess('Versi resep terjadwal berhasil diaktifkan sekarang.');
      setHistoryRecipe(null);
      await loadAll();
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : 'Gagal mengaktifkan versi resep.');
    }
  }

  async function handleConfirmToggleRecipe() {
    if (!toggleTarget) return;
    setToggleBusy(true);
    setError(null);
    try {
      const nextActive = !toggleTarget.isActive;
      await api.updateRecipeStatus(toggleTarget.id, { isActive: nextActive });
      setSuccess(`Resep "${toggleTarget.name}" ${nextActive ? 'diaktifkan' : 'dinonaktifkan'}.`);
      setToggleTarget(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status resep.');
    } finally {
      setToggleBusy(false);
    }
  }

  if (loading) {
    return (
      <GlassPanel className="p-6">
        <SkeletonRows rows={6} />
      </GlassPanel>
    );
  }

  const readyToBuildRecipe = products.length > 0 && ingredients.length > 0;

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs font-medium text-teal-800">Master Data · PRD 5.6</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Resep &amp; Versi Komposisi Bahan</h1>
            <p className="mt-1 text-sm text-slate-600">
              Hubungkan produk/varian dengan takaran bahan baku beserta konversi satuan otomatis. Setiap pembaruan menghasilkan versi baru agar komposisi transaksi historis tidak berubah.
            </p>
          </div>

          {canManage && (
            <button
              type="button"
              onClick={openNewRecipe}
              disabled={!readyToBuildRecipe}
              title={!readyToBuildRecipe ? 'Pastikan minimal 1 produk dan 1 bahan baku aktif sudah tersedia' : undefined}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Buat / Perbarui Resep</span>
            </button>
          )}
        </div>

        {!readyToBuildRecipe && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-900">
            Untuk membuat resep, pastikan Anda sudah mendaftarkan minimal 1 <strong>Produk</strong> aktif dan 1 <strong>Bahan Baku</strong> aktif.
          </div>
        )}

        {readyToBuildRecipe && unrecipedProductCount > 0 && (
          <div className="mt-4 rounded-xl border border-teal-200/80 bg-teal-50/70 px-4 py-2.5 text-xs text-teal-900">
            Terdapat <strong>{unrecipedProductCount} produk aktif</strong> yang belum memiliki resep terkait.
          </div>
        )}

        {error && (
          <div className="mt-4">
            <ErrorBanner message={error} onDismiss={() => setError(null)} />
          </div>
        )}
        {success && (
          <div className="mt-4">
            <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />
          </div>
        )}
      </GlassPanel>

      <GlassPanel className="p-6">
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
              placeholder="Cari nama resep, produk, SKU, atau varian..."
              aria-label="Cari resep"
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'active' | 'inactive' | 'has_scheduled' | 'all');
              setPage(1);
            }}
            aria-label="Filter status resep"
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
          >
            <option value="active">Resep Aktif</option>
            <option value="has_scheduled">Punya Versi Terjadwal</option>
            <option value="inactive">Nonaktif</option>
            <option value="all">Semua Resep</option>
          </select>
        </div>

        {pagedRecipes.length === 0 ? (
          <div className="mt-5">
            <EmptyState
              title="Belum ada resep produk pada filter ini"
              description="Susun resep untuk menghitung kebutuhan bahan otomatis saat transaksi POS dan mengestimasi HPP per porsi."
              action={
                canManage && readyToBuildRecipe && recipes.length === 0 ? (
                  <button
                    type="button"
                    onClick={openNewRecipe}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                  >
                    <ClipboardList className="h-4 w-4" aria-hidden="true" />
                    <span>Buat Resep Pertama</span>
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="py-3 pr-4">
                      <button
                        type="button"
                        onClick={() => {
                          if (sortBy === 'name') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                          else {
                            setSortBy('name');
                            setSortDir('asc');
                          }
                        }}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Produk / Varian</span>
                        <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </th>
                    <th className="py-3 pr-4">Versi Aktif &amp; Komposisi</th>
                    <th className="py-3 pr-4 text-right">Harga Jual</th>
                    <th className="py-3 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          if (sortBy === 'cost') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                          else {
                            setSortBy('cost');
                            setSortDir('desc');
                          }
                        }}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Est. Biaya Bahan</span>
                        <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </th>
                    <th className="py-3 pr-4 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          if (sortBy === 'margin') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                          else {
                            setSortBy('margin');
                            setSortDir('desc');
                          }
                        }}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Est. Margin</span>
                        <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </th>
                    <th className="py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {pagedRecipes.map((r) => {
                    const activeVer = r.activeVersion;
                    const pendingScheduled =
                      r.versions.find((v) => v.status === 'scheduled' && v.id !== activeVer?.id) ?? null;
                    const sellPrice = r.variantPriceIdr ?? r.sellingPriceIdr;
                    const estCost = activeVer?.estimatedCostIdr ?? 0;
                    const margin = computeGrossMargin(sellPrice, estCost);
                    return (
                      <tr key={r.id} className="hover:bg-white/60">
                        <td className="py-3.5 pr-4 align-top">
                          <p className="font-semibold text-slate-900">
                            {r.productName}
                            {r.variantName ? ` (${r.variantName})` : ''}
                            {!r.isActive && <span className="ml-2 text-xs font-normal text-slate-500">(Nonaktif)</span>}
                          </p>
                          <p className="mt-0.5 font-mono text-xs text-slate-500">
                            {r.productSku} · {r.name}
                          </p>
                        </td>
                        <td className="py-3.5 pr-4 align-top text-xs text-slate-700">
                          {activeVer ? (
                            <div>
                              <p className="font-semibold text-slate-900">
                                v{activeVer.versionNumber}
                                <span aria-hidden="true"> · </span>
                                <span
                                  className={
                                    activeVer.status === 'active' ? 'text-emerald-700' : 'text-amber-700'
                                  }
                                >
                                  {activeVer.status === 'active' ? 'Berlaku' : 'Terjadwal'}
                                </span>
                                <span aria-hidden="true"> · </span>
                                <span className="font-normal text-slate-500">
                                  sejak {new Date(activeVer.effectiveFrom).toLocaleDateString('id-ID')}
                                </span>
                              </p>
                              {pendingScheduled && (
                                <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                                  Terjadwal: v{pendingScheduled.versionNumber} (mulai{' '}
                                  {new Date(pendingScheduled.effectiveFrom).toLocaleDateString('id-ID')})
                                </p>
                              )}
                              <p className="mt-1 text-slate-600">
                                {activeVer.items
                                  .map((it) => `${it.ingredientName} (${it.quantity} ${it.unitCode})`)
                                  .join(' · ')}
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-500">Belum ada versi</span>
                          )}
                        </td>
                        <td className="py-3.5 pr-4 align-top text-right font-mono tabular-nums text-slate-900">
                          {formatIdr(sellPrice)}
                        </td>
                        <td className="py-3.5 pr-4 align-top text-right font-mono tabular-nums text-slate-900">
                          {formatIdr(estCost)}
                        </td>
                        <td className="py-3.5 pr-4 align-top text-right font-mono tabular-nums text-emerald-800">
                          {margin.marginPercent}%
                        </td>
                        <td className="py-3.5 align-top text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setHistoryError(null);
                                setHistoryRecipe(r);
                              }}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              <History className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Versi ({r.versions.length})</span>
                            </button>
                            {canManage && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openNewVersionForRecipe(r)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-teal-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                                >
                                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Versi Baru</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setToggleTarget(r)}
                                  className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  {r.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                <span className="tabular-nums">
                  Halaman {currentPage} dari {totalPages} · {filteredRecipes.length} resep
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Sebelumnya</span>
                  </button>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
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
      </GlassPanel>

      {/* Modal Editor Versi Resep */}
      {editorOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recipe-editor-title"
        >
          <div className="glass-panel-solid max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="recipe-editor-title" className="text-lg font-semibold text-slate-900">
                {editingRecipe ? `Versi Baru: ${editingRecipe.name}` : 'Susun Versi Resep Produk'}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                aria-label="Tutup editor resep"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveRecipeVersion} className="mt-4 space-y-4">
              {modalError && <ErrorBanner message={modalError} onDismiss={() => setModalError(null)} />}

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="rec-prod" className="block text-sm font-medium text-slate-700">
                    Produk
                  </label>
                  <select
                    id="rec-prod"
                    required
                    disabled={editingRecipe !== null}
                    value={selectedProductId}
                    onChange={(e) => {
                      setSelectedProductId(e.target.value);
                      setSelectedVariantId('');
                    }}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 focus:border-teal-600 focus:outline-none"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={String(p.id)}>
                        {p.name} [{p.sku}]
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="rec-var" className="block text-sm font-medium text-slate-700">
                    Varian Produk (Opsional)
                  </label>
                  <select
                    id="rec-var"
                    value={selectedVariantId}
                    onChange={(e) => setSelectedVariantId(e.target.value)}
                    disabled={editingRecipe !== null || !selectedProduct || !selectedProduct.hasVariants}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 focus:border-teal-600 focus:outline-none"
                  >
                    <option value="">Resep Utama (Semua / Tanpa Varian)</option>
                    {(selectedProduct?.variants ?? [])
                      .filter((v) => !v.isArchived)
                      .map((v) => (
                        <option key={v.id} value={String(v.id)}>
                          {v.name} ({formatIdr(v.priceIdr)})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {editingRecipe && (
                <p className="-mt-2 text-xs text-slate-500">
                  Target produk dan varian dikunci saat menyusun versi baru untuk resep yang sudah ada.
                </p>
              )}

              <div>
                <label htmlFor="rec-name" className="block text-sm font-medium text-slate-700">
                  Nama Resep (Opsional)
                </label>
                <input
                  id="rec-name"
                  type="text"
                  maxLength={100}
                  value={recipeName}
                  onChange={(e) => setRecipeName(e.target.value)}
                  placeholder="Kosongkan untuk otomatis: Resep [Nama Produk]"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="rec-eff" className="block text-sm font-medium text-slate-700">
                    Tanggal Mulai Berlaku Versi
                  </label>
                  <input
                    id="rec-eff"
                    type="datetime-local"
                    required
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="rec-notes" className="block text-sm font-medium text-slate-700">
                    Catatan Perubahan Versi
                  </label>
                  <input
                    id="rec-notes"
                    type="text"
                    maxLength={300}
                    value={versionNotes}
                    onChange={(e) => setVersionNotes(e.target.value)}
                    placeholder="Misal: Kalibrasi takaran espresso 18g"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">Komposisi Bahan Baku per 1 Porsi</span>
                  <button
                    type="button"
                    onClick={addDraftRow}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Tambah Bahan</span>
                  </button>
                </div>

                {draftItems.map((row, idx) => {
                  const preview = livePreview.rows[idx];
                  return (
                    <div key={idx} className="space-y-1">
                      <div className="grid gap-2 sm:grid-cols-12 sm:items-center">
                        <select
                          value={row.ingredientId}
                          onChange={(e) => {
                            const nextIngId = e.target.value;
                            const nextIng = ingredients.find((i) => String(i.id) === nextIngId);
                            setDraftItems((prev) =>
                              prev.map((item, i) =>
                                i === idx
                                  ? {
                                      ...item,
                                      ingredientId: nextIngId,
                                      unitId: nextIng ? String(nextIng.baseUnitId) : item.unitId,
                                    }
                                  : item,
                              ),
                            );
                          }}
                          aria-label={`Bahan baris ${idx + 1}`}
                          className="sm:col-span-5 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                        >
                          {ingredients.map((ing) => (
                            <option key={ing.id} value={String(ing.id)}>
                              {ing.name} ({ing.baseUnitCode})
                            </option>
                          ))}
                        </select>

                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          required
                          value={row.quantity}
                          onChange={(e) =>
                            setDraftItems((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, quantity: e.target.value } : item)),
                            )
                          }
                          aria-label={`Takaran baris ${idx + 1}`}
                          className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm tabular-nums text-slate-900"
                        />

                        <select
                          value={row.unitId}
                          onChange={(e) =>
                            setDraftItems((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, unitId: e.target.value } : item)),
                            )
                          }
                          aria-label={`Satuan baris ${idx + 1}`}
                          className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                        >
                          {units.map((u) => (
                            <option key={u.id} value={String(u.id)}>
                              {u.code} ({u.name})
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          disabled={draftItems.length <= 1}
                          onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label={`Hapus bahan baris ${idx + 1}`}
                          className="sm:col-span-1 flex min-h-[38px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-red-700 disabled:opacity-40"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      {preview && (
                        <div className="flex items-center justify-between px-1 text-xs">
                          {preview.valid ? (
                            <span className="text-slate-500 font-mono tabular-nums">
                              Konversi dasar: {preview.convertedText}
                            </span>
                          ) : (
                            <span className="text-red-700">{preview.error}</span>
                          )}
                          <span className="font-mono text-slate-600 tabular-nums">
                            Est. biaya: {formatIdr(preview.costIdr)}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="grid gap-3 rounded-xl border border-slate-200/80 bg-white/80 p-4 sm:grid-cols-3 text-xs">
                <div>
                  <span className="text-slate-500">Harga Jual Menu</span>
                  <p className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatIdr(livePreview.sellingPriceIdr)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Estimasi HPP Bahan Baku</span>
                  <p className="mt-0.5 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {formatIdr(livePreview.totalCostIdr)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Estimasi Laba Kotor</span>
                  <p className="mt-0.5 font-mono text-base font-semibold text-emerald-800 tabular-nums">
                    {formatIdr(livePreview.margin.grossProfitIdr)} ({livePreview.margin.marginPercent}%)
                  </p>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving || livePreview.hasConversionError || draftItems.length === 0}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {saving ? 'Menyimpan...' : 'Simpan Sebagai Versi Baru'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Riwayat Versi Resep */}
      {historyRecipe && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rec-hist-title"
        >
          <div className="glass-panel-solid max-h-[88vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 id="rec-hist-title" className="text-lg font-semibold text-slate-900">
                  Riwayat Versi: {historyRecipe.productName}
                  {historyRecipe.variantName ? ` (${historyRecipe.variantName})` : ''}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Versi lama tetap dipertahankan agar audit dan transaksi lampau tidak berubah.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoryRecipe(null)}
                aria-label="Tutup riwayat versi resep"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              {historyError && <ErrorBanner message={historyError} onDismiss={() => setHistoryError(null)} />}
              {historyRecipe.versions.map((v) => (
                <div key={v.id} className="rounded-xl border border-slate-200 bg-white/85 p-4 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-semibold text-slate-900">Versi v{v.versionNumber}</span>
                      <span aria-hidden="true"> · </span>
                      <span
                        className={`text-xs font-semibold ${
                          v.status === 'active'
                            ? 'text-emerald-700'
                            : v.status === 'scheduled'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {v.status === 'active'
                          ? 'Aktif Berlaku'
                          : v.status === 'scheduled'
                            ? 'Terjadwal'
                            : 'Digantikan'}
                      </span>
                      <p className="mt-0.5 text-xs text-slate-500">
                        Berlaku mulai {new Date(v.effectiveFrom).toLocaleString('id-ID')} · oleh {v.createdByName}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                        Est. HPP: {formatIdr(v.estimatedCostIdr)}
                      </span>
                      {canManage && v.status !== 'active' && (
                        <button
                          type="button"
                          onClick={() => void handleActivateScheduledVersion(historyRecipe.id, v.id)}
                          className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-100"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Aktifkan Sekarang</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {v.notes && <p className="mt-2 text-xs text-slate-600">Catatan: {v.notes}</p>}

                  <div className="mt-3 divide-y divide-slate-200/70 border-t border-slate-200/70 pt-2 text-xs">
                    {v.items.map((it) => (
                      <div key={it.id} className="flex items-center justify-between py-1.5">
                        <span className="text-slate-800">
                          {it.ingredientName}{' '}
                          <span className="font-mono text-slate-500">[{it.ingredientSku}]</span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {it.quantity} {it.unitCode} ({it.quantityInBaseUnit} {it.baseUnitCode})
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={toggleTarget !== null}
        title={toggleTarget?.isActive ? 'Nonaktifkan Resep Ini?' : 'Aktifkan Kembali Resep?'}
        description={
          toggleTarget?.isActive
            ? `Resep "${toggleTarget?.name}" akan dinonaktifkan dari perhitungan aktif, tetapi seluruh riwayat versi tetap tersimpan.`
            : `Resep "${toggleTarget?.name}" akan diaktifkan kembali beserta versi aktif terakhirnya.`
        }
        confirmLabel={toggleTarget?.isActive ? 'Ya, Nonaktifkan' : 'Ya, Aktifkan'}
        danger={toggleTarget?.isActive}
        busy={toggleBusy}
        onConfirm={() => void handleConfirmToggleRecipe()}
        onCancel={() => setToggleTarget(null)}
      />
    </div>
  );
}
