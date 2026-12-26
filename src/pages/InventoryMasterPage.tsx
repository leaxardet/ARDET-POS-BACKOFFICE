import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownUp,
  Calculator,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  Ruler,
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
import { StockOpnameTab } from '../components/inventory/StockOpnameTab.tsx';
import { StockOpsTab } from '../components/inventory/StockOpsTab.tsx';
import { computeStockHealth } from '../lib/coreOps.ts';
import {
  canViewIngredientCost,
  convertUnitQuantity,
  formatIdr,
  milliIdrToIdr,
} from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type { IngredientItem, UnitCategory, UnitConversionItem, UnitItem } from '../types/masterData.ts';

type InvTab = 'ingredients' | 'movements' | 'opnames' | 'units';
type IngSort = 'name' | 'category' | 'stock' | 'minStock';

const PAGE_SIZE = 10;
const INGREDIENT_CATEGORIES = ['Biji Kopi', 'Susu & Dairy', 'Sirup & Pemanis', 'Teh & Bubuk', 'Bahan Makanan', 'Kemasan', 'Umum'];

export function InventoryMasterPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'inventory.manage');
  const canOpname = hasPermission(currentUser.permissions, 'inventory.opname');
  const canViewCost = canViewIngredientCost(currentUser.permissions);

  const [tab, setTab] = useState<InvTab>('ingredients');
  const [stockHealthFilter, setStockHealthFilter] = useState<'all' | 'attention'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [units, setUnits] = useState<UnitItem[]>([]);
  const [conversions, setConversions] = useState<UnitConversionItem[]>([]);
  const [ingredients, setIngredients] = useState<IngredientItem[]>([]);

  // Ingredients filter/sort/pagination
  const [search, setSearch] = useState('');
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [sortBy, setSortBy] = useState<IngSort>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  // Ingredient modal
  const [ingModalOpen, setIngModalOpen] = useState(false);
  const [editingIng, setEditingIng] = useState<IngredientItem | null>(null);
  const [ingSku, setIngSku] = useState('');
  const [ingName, setIngName] = useState('');
  const [ingCat, setIngCat] = useState('Biji Kopi');
  const [ingUnitId, setIngUnitId] = useState('');
  const [ingMinStock, setIngMinStock] = useState('0');
  const [ingRefCost, setIngRefCost] = useState('0');
  const [ingSaving, setIngSaving] = useState(false);
  const [ingModalError, setIngModalError] = useState<string | null>(null);

  const [archiveTarget, setArchiveTarget] = useState<IngredientItem | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  // Unit & conversion modals
  const [unitModalOpen, setUnitModalOpen] = useState(false);
  const [unitCode, setUnitCode] = useState('');
  const [unitName, setUnitName] = useState('');
  const [unitCat, setUnitCat] = useState<UnitCategory>('count');
  const [unitSaving, setUnitSaving] = useState(false);
  const [unitModalError, setUnitModalError] = useState<string | null>(null);

  const [convFromId, setConvFromId] = useState('');
  const [convToId, setConvToId] = useState('');
  const [convMult, setConvMult] = useState('1');
  const [convSaving, setConvSaving] = useState(false);
  const [convError, setConvError] = useState<string | null>(null);
  const [editingConvId, setEditingConvId] = useState<number | null>(null);
  const [editingConvMult, setEditingConvMult] = useState('');
  const [convEditBusy, setConvEditBusy] = useState(false);

  // Conversion calculator test
  const [calcQty, setCalcQty] = useState('1');
  const [calcFromId, setCalcFromId] = useState('');
  const [calcToId, setCalcToId] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [unitRes, convRes, ingRes] = await Promise.all([
        api.getUnits(),
        api.getUnitConversions(),
        api.getIngredients(),
      ]);
      setUnits(unitRes.units);
      setConversions(convRes.conversions);
      setIngredients(ingRes.ingredients);
      const activeUnitsList = unitRes.units.filter((u) => u.isActive);
      if (activeUnitsList.length >= 2) {
        setConvFromId((prev) => prev || String(activeUnitsList[1].id));
        setConvToId((prev) => prev || String(activeUnitsList[0].id));
        setCalcFromId((prev) => prev || String(activeUnitsList[1].id));
        setCalcToId((prev) => prev || String(activeUnitsList[0].id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data bahan baku dan satuan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredIngredients = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = ingredients.filter((i) => {
      if (archiveFilter === 'active' && i.isArchived) return false;
      if (archiveFilter === 'archived' && !i.isArchived) return false;
      if (stockHealthFilter === 'attention') {
        const health = computeStockHealth(i.currentStock, i.minimumStock);
        if (health === 'ok') return false;
      }
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        i.sku.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q)
      );
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === 'stock') return (a.currentStock - b.currentStock) * dir;
      if (sortBy === 'minStock') return (a.minimumStock - b.minimumStock) * dir;
      if (sortBy === 'category') return a.category.localeCompare(b.category) * dir;
      return a.name.localeCompare(b.name) * dir;
    });
  }, [ingredients, search, archiveFilter, stockHealthFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredIngredients.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedIngredients = useMemo(
    () => filteredIngredients.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredIngredients, currentPage],
  );

  const calcResult = useMemo(() => {
    const q = Number(calcQty);
    const f = Number(calcFromId);
    const t = Number(calcToId);
    if (!Number.isFinite(q) || !f || !t) return null;
    return convertUnitQuantity(
      q,
      f,
      t,
      conversions.map((c) => ({
        fromUnitId: c.fromUnitId,
        toUnitId: c.toUnitId,
        multiplier: c.multiplier,
        isActive: c.isActive,
      })),
    );
  }, [calcQty, calcFromId, calcToId, conversions]);

  function openCreateIngredient() {
    setEditingIng(null);
    setIngSku('');
    setIngName('');
    setIngCat('Biji Kopi');
    const activeUnitsList = units.filter((u) => u.isActive);
    const defaultUnit = activeUnitsList.find((u) => u.code === 'g') ?? activeUnitsList[0] ?? units[0];
    setIngUnitId(defaultUnit ? String(defaultUnit.id) : '');
    setIngMinStock('100');
    setIngRefCost('0');
    setIngModalError(null);
    setIngModalOpen(true);
  }

  function openEditIngredient(ing: IngredientItem) {
    setEditingIng(ing);
    setIngSku(ing.sku);
    setIngName(ing.name);
    setIngCat(ing.category);
    setIngUnitId(String(ing.baseUnitId));
    setIngMinStock(String(ing.minimumStock));
    setIngRefCost(ing.avgCostMilliIdr !== null ? String(milliIdrToIdr(ing.avgCostMilliIdr)) : '0');
    setIngModalError(null);
    setIngModalOpen(true);
  }

  function openCreateUnit() {
    setUnitCode('');
    setUnitName('');
    setUnitCat('count');
    setUnitModalError(null);
    setUnitModalOpen(true);
  }

  async function handleSaveIngredient(e: FormEvent) {
    e.preventDefault();
    setIngSaving(true);
    setIngModalError(null);
    try {
      const refNum = ingRefCost === '' ? 0 : Number(ingRefCost);
      if (!Number.isInteger(refNum) || refNum < 0) {
        setIngModalError('Biaya referensi per satuan dasar harus berupa bilangan bulat non-negatif.');
        setIngSaving(false);
        return;
      }
      const payload = {
        sku: ingSku,
        name: ingName,
        category: ingCat,
        baseUnitId: Number(ingUnitId),
        minimumStock: Number(ingMinStock || 0),
        referenceCostIdr: refNum,
      };
      if (editingIng) {
        await api.updateIngredient(editingIng.id, payload);
        setSuccess(`Bahan baku "${ingName}" berhasil diperbarui.`);
      } else {
        await api.createIngredient(payload);
        setSuccess(`Bahan baku "${ingName}" berhasil ditambahkan.`);
      }
      setIngModalOpen(false);
      await loadAll();
    } catch (err) {
      setIngModalError(err instanceof Error ? err.message : 'Gagal menyimpan bahan baku.');
    } finally {
      setIngSaving(false);
    }
  }

  async function handleConfirmArchive() {
    if (!archiveTarget) return;
    setArchiveBusy(true);
    setError(null);
    try {
      const nextArchived = !archiveTarget.isArchived;
      await api.updateIngredient(archiveTarget.id, { isArchived: nextArchived });
      setSuccess(
        `Bahan "${archiveTarget.name}" ${nextArchived ? 'diarsipkan' : 'diaktifkan kembali'}.`,
      );
      setArchiveTarget(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui status arsip bahan.');
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleSaveUnit(e: FormEvent) {
    e.preventDefault();
    setUnitSaving(true);
    setUnitModalError(null);
    try {
      await api.createUnit({ code: unitCode, name: unitName, category: unitCat });
      setSuccess(`Satuan "${unitName}" (${unitCode}) berhasil ditambahkan.`);
      setUnitModalOpen(false);
      setUnitCode('');
      setUnitName('');
      await loadAll();
    } catch (err) {
      setUnitModalError(err instanceof Error ? err.message : 'Gagal menambahkan satuan.');
    } finally {
      setUnitSaving(false);
    }
  }

  async function handleToggleUnitActive(u: UnitItem) {
    setConvError(null);
    setError(null);
    try {
      const nextActive = !u.isActive;
      await api.updateUnit(u.id, { isActive: nextActive });
      setSuccess(`Satuan "${u.code}" ${nextActive ? 'diaktifkan' : 'dinonaktifkan'}.`);
      await loadAll();
    } catch (err) {
      setConvError(err instanceof Error ? err.message : 'Gagal mengubah status satuan.');
    }
  }

  async function handleCreateConversion(e: FormEvent) {
    e.preventDefault();
    setConvSaving(true);
    setConvError(null);
    try {
      await api.createUnitConversion({
        fromUnitId: Number(convFromId),
        toUnitId: Number(convToId),
        multiplier: Number(convMult),
      });
      setSuccess('Aturan konversi satuan berhasil ditambahkan.');
      await loadAll();
    } catch (err) {
      setConvError(err instanceof Error ? err.message : 'Gagal menyimpan konversi satuan.');
    } finally {
      setConvSaving(false);
    }
  }

  async function handleSaveConversionMultiplier(c: UnitConversionItem) {
    setConvEditBusy(true);
    setConvError(null);
    try {
      const res = await api.updateUnitConversion(c.id, { multiplier: Number(editingConvMult) });
      setSuccess(res.message);
      setEditingConvId(null);
      await loadAll();
    } catch (err) {
      setConvError(err instanceof Error ? err.message : 'Gagal memperbarui faktor konversi.');
    } finally {
      setConvEditBusy(false);
    }
  }

  async function handleToggleConversion(c: UnitConversionItem) {
    setConvError(null);
    try {
      await api.updateUnitConversion(c.id, { isActive: !c.isActive });
      setSuccess(`Konversi ${c.fromUnitCode} → ${c.toUnitCode} ${c.isActive ? 'dinonaktifkan' : 'diaktifkan'}.`);
      await loadAll();
    } catch (err) {
      setConvError(err instanceof Error ? err.message : 'Gagal mengubah status konversi.');
    }
  }

  if (loading) {
    return (
      <GlassPanel className="p-6">
        <SkeletonRows rows={6} />
      </GlassPanel>
    );
  }

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs font-medium text-teal-800">Persediaan &amp; Master · PRD 5.7</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Bahan Baku, Mutasi Stok &amp; Stock Opname</h1>
            <p className="mt-1 text-sm text-slate-600">
              Pantau stok tersedia dan status batas minimum, catat mutasi stok awal/pemakaian/penyesuaian, lakukan stock opname fisik, serta kelola satuan dan konversi.
            </p>
          </div>

          {canManage && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {tab === 'units' ? (
                <button
                  type="button"
                  onClick={openCreateUnit}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah Satuan</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openCreateIngredient}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah Bahan Baku</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-1 rounded-xl bg-slate-100/90 p-1">
          <button
            type="button"
            onClick={() => setTab('ingredients')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'ingredients' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stok &amp; Master Bahan ({ingredients.filter((i) => !i.isArchived).length})
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'movements' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Mutasi Stok
          </button>
          <button
            type="button"
            onClick={() => setTab('opnames')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'opnames' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stock Opname
          </button>
          <button
            type="button"
            onClick={() => setTab('units')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'units' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Satuan &amp; Konversi ({units.length} satuan · {conversions.length} aturan)
          </button>
        </div>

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

      {tab === 'ingredients' && (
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
                placeholder="Cari nama bahan, SKU, atau kategori..."
                aria-label="Cari bahan baku"
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={stockHealthFilter}
                onChange={(e) => {
                  setStockHealthFilter(e.target.value as 'all' | 'attention');
                  setPage(1);
                }}
                aria-label="Filter status ketersediaan stok"
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
              >
                <option value="all">Semua Kondisi Stok</option>
                <option value="attention">Stok Menipis / Habis</option>
              </select>

              <select
                value={archiveFilter}
                onChange={(e) => {
                  setArchiveFilter(e.target.value as 'active' | 'archived' | 'all');
                  setPage(1);
                }}
                aria-label="Filter arsip bahan baku"
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
              >
                <option value="active">Bahan Aktif</option>
                <option value="archived">Diarsipkan</option>
                <option value="all">Semua Bahan</option>
              </select>
            </div>
          </div>

          {pagedIngredients.length === 0 ? (
            <div className="mt-5">
              <EmptyState
                title="Belum ada master bahan baku"
                description="Daftarkan bahan baku utama seperti Espresso Beans, Fresh Milk, Gula Aren, dan Cup sebelum menyusun resep produk."
                action={
                  canManage ? (
                    <button
                      type="button"
                      onClick={openCreateIngredient}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>Tambah Bahan Pertama</span>
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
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
                          <span>Bahan Baku &amp; SKU</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => {
                            if (sortBy === 'category') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setSortBy('category');
                              setSortDir('asc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Kategori</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">Satuan Dasar</th>
                      <th className="py-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (sortBy === 'stock') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setSortBy('stock');
                              setSortDir('asc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Stok Saat Ini</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">Status Stok</th>
                      <th className="py-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (sortBy === 'minStock') setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setSortBy('minStock');
                              setSortDir('desc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Min. Stok</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      {canViewCost && <th className="py-3 pr-4 text-right">Biaya Rata-Rata</th>}
                      <th className="py-3 pr-4">Pemakaian Resep</th>
                      {canManage && <th className="py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedIngredients.map((ing) => {
                      const health = computeStockHealth(ing.currentStock, ing.minimumStock);
                      return (
                      <tr key={ing.id} className="hover:bg-white/60">
                        <td className="py-3.5 pr-4">
                          <p className="font-semibold text-slate-900">{ing.name}</p>
                          <p className="mt-0.5 font-mono text-xs text-slate-500">
                            {ing.sku}
                            {ing.isArchived ? ' · Diarsipkan' : ''}
                          </p>
                        </td>
                        <td className="py-3.5 pr-4 text-slate-700">{ing.category}</td>
                        <td className="py-3.5 pr-4 font-mono text-xs text-slate-800">
                          {ing.baseUnitCode} ({ing.baseUnitName})
                        </td>
                        <td className="py-3.5 pr-4 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {ing.currentStock} {ing.baseUnitCode}
                        </td>
                        <td className="py-3.5 pr-4 text-xs font-semibold">
                          <span
                            className={
                              health === 'out'
                                ? 'text-red-700'
                                : health === 'low'
                                  ? 'text-amber-800'
                                  : 'text-emerald-700'
                            }
                          >
                            {health === 'out' ? 'Stok Habis' : health === 'low' ? 'Stok Menipis' : 'Aman'}
                          </span>
                        </td>
                        <td className="py-3.5 pr-4 text-right font-mono tabular-nums text-slate-700">
                          {ing.minimumStock} {ing.baseUnitCode}
                        </td>
                        {canViewCost && (
                          <td className="py-3.5 pr-4 text-right font-mono tabular-nums text-slate-900">
                            {ing.avgCostMilliIdr !== null
                              ? `${formatIdr(milliIdrToIdr(ing.avgCostMilliIdr))} / ${ing.baseUnitCode}`
                              : '-'}
                          </td>
                        )}
                        <td className="py-3.5 pr-4 text-xs text-slate-600 tabular-nums">
                          {ing.recipeUsageCount > 0 ? `${ing.recipeUsageCount} resep aktif` : 'Belum dipakai'}
                        </td>
                        {canManage && (
                          <td className="py-3.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditIngredient(ing)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Ubah</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setArchiveTarget(ing)}
                                className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-amber-800"
                              >
                                {ing.isArchived ? (
                                  <>
                                    <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Pulihkan</span>
                                  </>
                                ) : (
                                  <>
                                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>Arsipkan</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Halaman {currentPage} dari {totalPages} · {filteredIngredients.length} bahan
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
      )}

      {tab === 'movements' && (
        <StockOpsTab
          ingredients={ingredients}
          units={units}
          conversions={conversions}
          canManage={canManage}
          canViewCost={canViewCost}
          onMovementRecorded={(msg) => {
            setSuccess(msg);
            void loadAll();
          }}
        />
      )}

      {tab === 'opnames' && (
        <StockOpnameTab
          ingredients={ingredients}
          canOpname={canOpname}
          canViewCost={canViewCost}
          onOpnameCompleted={(msg) => {
            setSuccess(msg);
            void loadAll();
          }}
        />
      )}

      {tab === 'units' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <GlassPanel className="p-6 lg:col-span-7 space-y-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <Ruler className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span>Daftar Aturan Konversi Satuan</span>
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Konversi bersifat dua arah otomatis dan mendukung konversi bertingkat (misal: 1 kg = 1.000 g, 1 g = 1.000 mg).
              </p>
            </div>

            {convError && <ErrorBanner message={convError} onDismiss={() => setConvError(null)} />}

            {canManage && (
              <form
                onSubmit={handleCreateConversion}
                className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 space-y-3"
              >
                <p className="text-xs font-semibold text-slate-800">Tambah Aturan Konversi Baru</p>
                <div className="grid gap-2 sm:grid-cols-12 sm:items-center text-sm">
                  <span className="sm:col-span-1 font-mono text-center text-slate-700">1</span>
                  <select
                    value={convFromId}
                    onChange={(e) => setConvFromId(e.target.value)}
                    aria-label="Satuan asal konversi"
                    className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                  >
                    {units
                      .filter((u) => u.isActive)
                      .map((u) => (
                        <option key={u.id} value={String(u.id)}>
                          {u.code} ({u.name})
                        </option>
                      ))}
                  </select>
                  <span className="sm:col-span-1 text-center font-mono text-slate-600">=</span>
                  <input
                    type="number"
                    step="any"
                    min="0.0001"
                    max="1000000"
                    required
                    value={convMult}
                    onChange={(e) => setConvMult(e.target.value)}
                    aria-label="Faktor pengali konversi"
                    className="sm:col-span-2 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm tabular-nums text-slate-900"
                  />
                  <select
                    value={convToId}
                    onChange={(e) => setConvToId(e.target.value)}
                    aria-label="Satuan tujuan konversi"
                    className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                  >
                    {units
                      .filter((u) => u.isActive)
                      .map((u) => (
                        <option key={u.id} value={String(u.id)}>
                          {u.code} ({u.name})
                        </option>
                      ))}
                  </select>
                  <button
                    type="submit"
                    disabled={convSaving}
                    className="sm:col-span-2 min-h-[38px] rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap"
                  >
                    {convSaving ? 'Menyimpan...' : 'Simpan'}
                  </button>
                </div>
              </form>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="py-2.5 pr-4">Relasi Konversi</th>
                    <th className="py-2.5 pr-4">Status</th>
                    {canManage && <th className="py-2.5 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {conversions.map((c) => {
                    const isEditingThis = editingConvId === c.id;
                    return (
                      <tr key={c.id}>
                        <td className="py-3 pr-4 font-mono text-slate-900 tabular-nums">
                          {isEditingThis ? (
                            <div className="inline-flex flex-wrap items-center gap-1.5">
                              <span>1 {c.fromUnitCode} =</span>
                              <input
                                type="number"
                                step="any"
                                min="0.0001"
                                max="1000000"
                                value={editingConvMult}
                                onChange={(e) => setEditingConvMult(e.target.value)}
                                aria-label={`Faktor pengali konversi ${c.fromUnitCode} ke ${c.toUnitCode}`}
                                className="w-24 min-h-[32px] rounded-lg border border-teal-500 bg-white px-2 text-xs font-mono text-slate-900"
                              />
                              <span>{c.toUnitCode}</span>
                            </div>
                          ) : (
                            <span>
                              1 {c.fromUnitCode} = {c.multiplier} {c.toUnitCode}
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4">
                          <span
                            className={`text-xs font-semibold ${
                              c.isActive ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {c.isActive ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        {canManage && (
                          <td className="py-3 text-right">
                            {isEditingThis ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={convEditBusy}
                                  onClick={() => void handleSaveConversionMultiplier(c)}
                                  className="min-h-[32px] rounded-lg bg-teal-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                                >
                                  Simpan
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingConvId(null)}
                                  className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
                                >
                                  Batal
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingConvId(c.id);
                                    setEditingConvMult(String(c.multiplier));
                                    setConvError(null);
                                  }}
                                  className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  Ubah
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleConversion(c)}
                                  className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  {c.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </GlassPanel>

          <GlassPanel className="p-6 lg:col-span-5 space-y-5">
            <div>
              <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
                <Calculator className="h-4 w-4 text-teal-700" aria-hidden="true" />
                <span>Simulasi Konversi Satuan</span>
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Uji konsistensi konversi sebelum memilih satuan pada resep atau pembelian bahan.
              </p>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-200/80 bg-white/80 p-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="calc-qty" className="block text-xs font-medium text-slate-700">
                    Jumlah
                  </label>
                  <input
                    id="calc-qty"
                    type="number"
                    step="any"
                    min="0"
                    value={calcQty}
                    onChange={(e) => setCalcQty(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm tabular-nums text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="calc-from" className="block text-xs font-medium text-slate-700">
                    Dari Satuan
                  </label>
                  <select
                    id="calc-from"
                    value={calcFromId}
                    onChange={(e) => setCalcFromId(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={String(u.id)}>
                        {u.code} ({u.name})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="calc-to" className="block text-xs font-medium text-slate-700">
                  Ke Satuan Tujuan
                </label>
                <select
                  id="calc-to"
                  value={calcToId}
                  onChange={(e) => setCalcToId(e.target.value)}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                >
                  {units.map((u) => (
                    <option key={u.id} value={String(u.id)}>
                      {u.code} ({u.name})
                    </option>
                  ))}
                </select>
              </div>

              {calcResult && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-sm ${
                    calcResult.ok
                      ? 'border-emerald-200 bg-emerald-50/90 text-emerald-950'
                      : 'border-amber-200 bg-amber-50/90 text-amber-900'
                  }`}
                >
                  {calcResult.ok ? (
                    <p className="font-mono font-semibold tabular-nums">
                      Hasil: {calcResult.quantity}{' '}
                      {units.find((u) => String(u.id) === calcToId)?.code ?? ''}
                    </p>
                  ) : (
                    <p className="text-xs">{calcResult.error}</p>
                  )}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700">Satuan Terdaftar ({units.length})</h3>
              <div className="mt-2 divide-y divide-slate-200/70 rounded-xl border border-slate-200/80 bg-white/70">
                {units.map((u) => (
                  <div key={u.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <span className={`font-semibold ${u.isActive ? 'text-slate-900' : 'text-slate-400 line-through'}`}>
                        <span className="font-mono">{u.code}</span> · {u.name}
                      </span>
                      <span className="ml-2 text-slate-500">
                        {u.category === 'weight' ? 'Berat' : u.category === 'volume' ? 'Volume' : 'Hitung'}
                        {u.isBase ? ' · Dasar' : ''}
                      </span>
                    </div>
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => void handleToggleUnitActive(u)}
                        className="shrink-0 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                      >
                        {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </GlassPanel>
        </div>
      )}

      {/* Modal Tambah / Edit Bahan Baku */}
      {ingModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ing-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-lg rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="ing-modal-title" className="text-lg font-semibold text-slate-900">
                {editingIng ? `Ubah Bahan: ${editingIng.name}` : 'Tambah Bahan Baku Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setIngModalOpen(false)}
                aria-label="Tutup modal bahan baku"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveIngredient} className="mt-4 space-y-4">
              {ingModalError && <ErrorBanner message={ingModalError} onDismiss={() => setIngModalError(null)} />}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="ing-sku" className="block text-sm font-medium text-slate-700">
                    SKU Bahan
                  </label>
                  <input
                    id="ing-sku"
                    type="text"
                    required
                    maxLength={40}
                    value={ingSku}
                    onChange={(e) => setIngSku(e.target.value)}
                    placeholder="Misal: BHN-SUSU-01"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm uppercase text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="ing-cat" className="block text-sm font-medium text-slate-700">
                    Kategori Bahan
                  </label>
                  <select
                    id="ing-cat"
                    value={ingCat}
                    onChange={(e) => setIngCat(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    {INGREDIENT_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="ing-name" className="block text-sm font-medium text-slate-700">
                  Nama Bahan Baku
                </label>
                <input
                  id="ing-name"
                  type="text"
                  required
                  maxLength={80}
                  value={ingName}
                  onChange={(e) => setIngName(e.target.value)}
                  placeholder="Misal: Susu Segar UHT Full Cream"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="ing-unit" className="block text-sm font-medium text-slate-700">
                    Satuan Dasar
                  </label>
                  <select
                    id="ing-unit"
                    required
                    disabled={Boolean(editingIng && editingIng.totalRecipeRefCount > 0)}
                    value={ingUnitId}
                    onChange={(e) => setIngUnitId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 disabled:bg-slate-100 disabled:text-slate-600 focus:border-teal-600 focus:outline-none"
                  >
                    {units
                      .filter((u) => u.isActive || (editingIng && u.id === editingIng.baseUnitId))
                      .map((u) => (
                        <option key={u.id} value={String(u.id)}>
                          {u.code} ({u.name})
                        </option>
                      ))}
                  </select>
                  {editingIng && editingIng.totalRecipeRefCount > 0 && (
                    <p className="mt-1 text-[11px] text-amber-800">
                      Dikunci karena bahan dipakai pada {editingIng.totalRecipeRefCount} baris resep.
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="ing-min" className="block text-sm font-medium text-slate-700">
                    Batas Min. Stok
                  </label>
                  <input
                    id="ing-min"
                    type="number"
                    min={0}
                    step="any"
                    required
                    value={ingMinStock}
                    onChange={(e) => setIngMinStock(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="ing-cost" className="block text-sm font-medium text-slate-700">
                    Biaya Ref. (Rp)
                  </label>
                  <input
                    id="ing-cost"
                    type="number"
                    min={0}
                    step={1}
                    value={ingRefCost}
                    onChange={(e) => setIngRefCost(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>
              <p className="text-xs text-slate-500">
                Biaya referensi per 1 satuan dasar dipakai sebagai estimasi awal biaya resep sebelum penerimaan pembelian (Weighted Average) atau stok awal bernilai modal dicatat.
              </p>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIngModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={ingSaving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {ingSaving ? 'Menyimpan...' : 'Simpan Bahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Tambah Satuan */}
      {unitModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unit-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="unit-modal-title" className="text-lg font-semibold text-slate-900">
                Tambah Satuan Baru
              </h2>
              <button
                type="button"
                onClick={() => setUnitModalOpen(false)}
                aria-label="Tutup modal satuan"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveUnit} className="mt-4 space-y-4">
              {unitModalError && <ErrorBanner message={unitModalError} onDismiss={() => setUnitModalError(null)} />}
              <div>
                <label htmlFor="unit-code" className="block text-sm font-medium text-slate-700">
                  Kode Satuan
                </label>
                <input
                  id="unit-code"
                  type="text"
                  required
                  maxLength={16}
                  value={unitCode}
                  onChange={(e) => setUnitCode(e.target.value)}
                  placeholder="Misal: btl, sachet, karton"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="unit-name" className="block text-sm font-medium text-slate-700">
                  Nama Satuan
                </label>
                <input
                  id="unit-name"
                  type="text"
                  required
                  maxLength={40}
                  value={unitName}
                  onChange={(e) => setUnitName(e.target.value)}
                  placeholder="Misal: Botol 750ml"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="unit-cat" className="block text-sm font-medium text-slate-700">
                  Kategori Satuan
                </label>
                <select
                  id="unit-cat"
                  value={unitCat}
                  onChange={(e) => setUnitCat(e.target.value as UnitCategory)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                >
                  <option value="count">Satuan Hitung / Kemasan (count)</option>
                  <option value="weight">Berat (weight)</option>
                  <option value="volume">Volume (volume)</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setUnitModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={unitSaving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {unitSaving ? 'Menyimpan...' : 'Simpan Satuan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={archiveTarget !== null}
        title={archiveTarget?.isArchived ? 'Pulihkan Bahan Baku?' : 'Arsipkan Bahan Baku?'}
        description={
          archiveTarget?.isArchived
            ? `Bahan "${archiveTarget?.name}" akan dikembalikan ke daftar aktif untuk dipakai pada resep dan pembelian.`
            : `Bahan "${archiveTarget?.name}" akan diarsipkan agar catatan resep atau transaksi historis tetap terjaga.`
        }
        confirmLabel={archiveTarget?.isArchived ? 'Ya, Pulihkan' : 'Ya, Arsipkan'}
        danger={!archiveTarget?.isArchived}
        busy={archiveBusy}
        onConfirm={() => void handleConfirmArchive()}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  );
}
