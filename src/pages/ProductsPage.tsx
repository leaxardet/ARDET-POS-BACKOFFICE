import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Edit3,
  History,
  Plus,
  Search,
  Tag,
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
import { formatIdr } from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type {
  CategoryItem,
  ModifierItem,
  ProductItem,
  ProductPriceHistoryItem,
} from '../types/masterData.ts';

type ProductTab = 'products' | 'categories' | 'modifiers' | 'history';
type SortKey = 'name' | 'category' | 'price';

interface VariantFormRow {
  id?: number;
  name: string;
  sku: string;
  priceIdr: string;
  isAvailable: boolean;
}

const PAGE_SIZE = 10;

export function ProductsPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'products.manage');

  const [tab, setTab] = useState<ProductTab>('products');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [modifiers, setModifiers] = useState<ModifierItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [histories, setHistories] = useState<ProductPriceHistoryItem[]>([]);

  // Filter, sort & pagination for products
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [archiveFilter, setArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  // Category modal state
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<CategoryItem | null>(null);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catSortOrder, setCatSortOrder] = useState('0');
  const [catSaving, setCatSaving] = useState(false);
  const [catModalError, setCatModalError] = useState<string | null>(null);

  // Category table filter & pagination
  const [catSearch, setCatSearch] = useState('');
  const [catStatusFilter, setCatStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [catSortBy, setCatSortBy] = useState<'sortOrder' | 'name' | 'productCount'>('sortOrder');
  const [catSortDir, setCatSortDir] = useState<'asc' | 'desc'>('asc');
  const [catPage, setCatPage] = useState(1);

  // Modifier modal state
  const [modModalOpen, setModModalOpen] = useState(false);
  const [editingModifier, setEditingModifier] = useState<ModifierItem | null>(null);
  const [modGroup, setModGroup] = useState('');
  const [modName, setModName] = useState('');
  const [modPrice, setModPrice] = useState('0');
  const [modSaving, setModSaving] = useState(false);
  const [modModalError, setModModalError] = useState<string | null>(null);
  const [modArchiveTarget, setModArchiveTarget] = useState<ModifierItem | null>(null);
  const [modArchiveBusy, setModArchiveBusy] = useState(false);

  // Modifier table filter & pagination
  const [modSearch, setModSearch] = useState('');
  const [modArchiveFilter, setModArchiveFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [modPage, setModPage] = useState(1);

  // History filter & pagination
  const [histSearch, setHistSearch] = useState('');
  const [histPage, setHistPage] = useState(1);

  // Product modal state
  const [prodModalOpen, setProdModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  const [prodCatId, setProdCatId] = useState<string>('');
  const [prodSku, setProdSku] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodPrice, setProdPrice] = useState('0');
  const [prodAvailable, setProdAvailable] = useState(true);
  const [prodHasVariants, setProdHasVariants] = useState(false);
  const [prodVariants, setProdVariants] = useState<VariantFormRow[]>([]);
  const [prodModifierIds, setProdModifierIds] = useState<number[]>([]);
  const [prodReason, setProdReason] = useState('');
  const [prodSaving, setProdSaving] = useState(false);
  const [prodModalError, setProdModalError] = useState<string | null>(null);

  // Archive confirm modal
  const [archiveTarget, setArchiveTarget] = useState<ProductItem | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, modRes, prodRes, histRes] = await Promise.all([
        api.getCategories(),
        api.getModifiers(),
        api.getProducts(),
        api.getProductPriceHistory(),
      ]);
      setCategories(catRes.categories);
      setModifiers(modRes.modifiers);
      setProducts(prodRes.products);
      setHistories(histRes.histories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data produk dan kategori.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (archiveFilter === 'active' && p.isArchived) return false;
      if (archiveFilter === 'archived' && !p.isArchived) return false;
      if (categoryFilter !== 'all' && String(p.categoryId) !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q) ||
        p.variants.some((v) => v.name.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q))
      );
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === 'price') return (a.sellingPriceIdr - b.sellingPriceIdr) * dir;
      if (sortBy === 'category') return a.categoryName.localeCompare(b.categoryName) * dir;
      return a.name.localeCompare(b.name) * dir;
    });
  }, [products, search, categoryFilter, archiveFilter, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredProducts.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagedProducts = useMemo(
    () => filteredProducts.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filteredProducts, currentPage],
  );

  function toggleSort(nextKey: SortKey) {
    if (sortBy === nextKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(nextKey);
      setSortDir('asc');
    }
  }

  const filteredCategories = useMemo(() => {
    const q = catSearch.trim().toLowerCase();
    const list = categories.filter((c) => {
      if (catStatusFilter === 'active' && !c.isActive) return false;
      if (catStatusFilter === 'inactive' && c.isActive) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
    const dir = catSortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (catSortBy === 'productCount') return (a.productCount - b.productCount) * dir;
      if (catSortBy === 'name') return a.name.localeCompare(b.name) * dir;
      return (a.sortOrder - b.sortOrder) * dir;
    });
  }, [categories, catSearch, catStatusFilter, catSortBy, catSortDir]);

  const catTotalPages = Math.max(1, Math.ceil(filteredCategories.length / PAGE_SIZE));
  const catCurrentPage = Math.min(catPage, catTotalPages);
  const pagedCategories = useMemo(
    () => filteredCategories.slice((catCurrentPage - 1) * PAGE_SIZE, catCurrentPage * PAGE_SIZE),
    [filteredCategories, catCurrentPage],
  );

  const filteredModifiers = useMemo(() => {
    const q = modSearch.trim().toLowerCase();
    return modifiers.filter((m) => {
      if (modArchiveFilter === 'active' && m.isArchived) return false;
      if (modArchiveFilter === 'archived' && !m.isArchived) return false;
      if (!q) return true;
      return m.name.toLowerCase().includes(q) || m.groupName.toLowerCase().includes(q);
    });
  }, [modifiers, modSearch, modArchiveFilter]);

  const modTotalPages = Math.max(1, Math.ceil(filteredModifiers.length / PAGE_SIZE));
  const modCurrentPage = Math.min(modPage, modTotalPages);
  const pagedModifiers = useMemo(
    () => filteredModifiers.slice((modCurrentPage - 1) * PAGE_SIZE, modCurrentPage * PAGE_SIZE),
    [filteredModifiers, modCurrentPage],
  );

  const filteredHistories = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    if (!q) return histories;
    return histories.filter(
      (h) =>
        h.productName.toLowerCase().includes(q) ||
        h.productSku.toLowerCase().includes(q) ||
        (h.variantName?.toLowerCase().includes(q) ?? false) ||
        h.reason.toLowerCase().includes(q) ||
        h.changedByName.toLowerCase().includes(q),
    );
  }, [histories, histSearch]);

  const histTotalPages = Math.max(1, Math.ceil(filteredHistories.length / PAGE_SIZE));
  const histCurrentPage = Math.min(histPage, histTotalPages);
  const pagedHistories = useMemo(
    () => filteredHistories.slice((histCurrentPage - 1) * PAGE_SIZE, histCurrentPage * PAGE_SIZE),
    [filteredHistories, histCurrentPage],
  );

  // Category modal handlers
  function openCreateCategory() {
    setEditingCategory(null);
    setCatName('');
    setCatDesc('');
    setCatSortOrder(String(categories.length + 1));
    setCatModalError(null);
    setCatModalOpen(true);
  }

  function openEditCategory(cat: CategoryItem) {
    setEditingCategory(cat);
    setCatName(cat.name);
    setCatDesc(cat.description);
    setCatSortOrder(String(cat.sortOrder));
    setCatModalError(null);
    setCatModalOpen(true);
  }

  async function handleSaveCategory(e: FormEvent) {
    e.preventDefault();
    setCatSaving(true);
    setCatModalError(null);
    try {
      const sortOrder = Number(catSortOrder || 0);
      if (editingCategory) {
        await api.updateCategory(editingCategory.id, {
          name: catName,
          description: catDesc,
          sortOrder,
        });
        setSuccess(`Kategori "${catName}" berhasil diperbarui.`);
      } else {
        await api.createCategory({ name: catName, description: catDesc, sortOrder });
        setSuccess(`Kategori "${catName}" berhasil ditambahkan.`);
      }
      setCatModalOpen(false);
      await loadAll();
    } catch (err) {
      setCatModalError(err instanceof Error ? err.message : 'Gagal menyimpan kategori.');
    } finally {
      setCatSaving(false);
    }
  }

  async function handleToggleCategoryActive(cat: CategoryItem) {
    setError(null);
    try {
      await api.updateCategory(cat.id, { isActive: !cat.isActive });
      setSuccess(`Kategori "${cat.name}" ${cat.isActive ? 'dinonaktifkan' : 'diaktifkan'}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status kategori.');
    }
  }

  // Modifier modal handlers
  function openCreateModifier() {
    setEditingModifier(null);
    setModGroup('Topping');
    setModName('');
    setModPrice('0');
    setModModalError(null);
    setModModalOpen(true);
  }

  function openEditModifier(mod: ModifierItem) {
    setEditingModifier(mod);
    setModGroup(mod.groupName);
    setModName(mod.name);
    setModPrice(String(mod.priceDeltaIdr));
    setModModalError(null);
    setModModalOpen(true);
  }

  async function handleSaveModifier(e: FormEvent) {
    e.preventDefault();
    setModSaving(true);
    setModModalError(null);
    try {
      const priceDeltaIdr = Number(modPrice || 0);
      if (editingModifier) {
        await api.updateModifier(editingModifier.id, {
          groupName: modGroup,
          name: modName,
          priceDeltaIdr,
        });
        setSuccess(`Modifier "${modName}" berhasil diperbarui.`);
      } else {
        await api.createModifier({ groupName: modGroup, name: modName, priceDeltaIdr });
        setSuccess(`Modifier "${modName}" berhasil ditambahkan.`);
      }
      setModModalOpen(false);
      await loadAll();
    } catch (err) {
      setModModalError(err instanceof Error ? err.message : 'Gagal menyimpan modifier.');
    } finally {
      setModSaving(false);
    }
  }

  async function handleToggleModifierAvailable(mod: ModifierItem) {
    setError(null);
    try {
      await api.updateModifier(mod.id, { isAvailable: !mod.isAvailable });
      setSuccess(`Status ketersediaan modifier "${mod.name}" diperbarui.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui modifier.');
    }
  }

  async function handleConfirmModifierArchive() {
    if (!modArchiveTarget) return;
    setModArchiveBusy(true);
    setError(null);
    try {
      const nextArchived = !modArchiveTarget.isArchived;
      await api.updateModifier(modArchiveTarget.id, {
        isArchived: nextArchived,
        isAvailable: nextArchived ? false : true,
      });
      setSuccess(
        `Modifier "${modArchiveTarget.name}" ${nextArchived ? 'berhasil diarsipkan' : 'berhasil dipulihkan'}.`,
      );
      setModArchiveTarget(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status arsip modifier.');
    } finally {
      setModArchiveBusy(false);
    }
  }

  // Product modal handlers
  function openCreateProduct() {
    const activeCats = categories.filter((c) => c.isActive);
    setEditingProduct(null);
    setProdCatId(activeCats[0] ? String(activeCats[0].id) : '');
    setProdSku('');
    setProdName('');
    setProdDesc('');
    setProdPrice('18000');
    setProdAvailable(true);
    setProdHasVariants(false);
    setProdVariants([]);
    setProdModifierIds([]);
    setProdReason('');
    setProdModalError(null);
    setProdModalOpen(true);
  }

  function openEditProduct(p: ProductItem) {
    setEditingProduct(p);
    setProdCatId(String(p.categoryId));
    setProdSku(p.sku);
    setProdName(p.name);
    setProdDesc(p.description);
    setProdPrice(String(p.sellingPriceIdr));
    setProdAvailable(p.isAvailable);
    setProdHasVariants(p.hasVariants);
    setProdVariants(
      p.variants
        .filter((v) => !v.isArchived)
        .map((v) => ({
          id: v.id,
          name: v.name,
          sku: v.sku,
          priceIdr: String(v.priceIdr),
          isAvailable: v.isAvailable,
        })),
    );
    setProdModifierIds(p.modifierIds);
    setProdReason('');
    setProdModalError(null);
    setProdModalOpen(true);
  }

  function addVariantRow() {
    const baseSku = (prodSku || 'PRD').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    setProdVariants((prev) => [
      ...prev,
      {
        name: prev.length === 0 ? 'Regular' : prev.length === 1 ? 'Large' : `Varian ${prev.length + 1}`,
        sku: `${baseSku}-V${prev.length + 1}`,
        priceIdr: prodPrice || '0',
        isAvailable: true,
      },
    ]);
  }

  async function handleSaveProduct(e: FormEvent) {
    e.preventDefault();
    setProdSaving(true);
    setProdModalError(null);
    try {
      const payload = {
        categoryId: Number(prodCatId),
        sku: prodSku,
        name: prodName,
        description: prodDesc,
        sellingPriceIdr: Number(prodPrice || 0),
        isAvailable: prodAvailable,
        hasVariants: prodHasVariants,
        variants: prodHasVariants
          ? prodVariants.map((v) => ({
              id: v.id,
              name: v.name,
              sku: v.sku,
              priceIdr: Number(v.priceIdr || 0),
              isAvailable: v.isAvailable,
            }))
          : [],
        modifierIds: prodModifierIds,
        changeReason: prodReason.trim() || undefined,
      };

      if (editingProduct) {
        await api.updateProduct(editingProduct.id, payload);
        setSuccess(`Produk "${prodName}" berhasil diperbarui.`);
      } else {
        await api.createProduct(payload);
        setSuccess(`Produk "${prodName}" berhasil ditambahkan.`);
      }
      setProdModalOpen(false);
      await loadAll();
    } catch (err) {
      setProdModalError(err instanceof Error ? err.message : 'Gagal menyimpan data produk.');
    } finally {
      setProdSaving(false);
    }
  }

  async function handleQuickToggleAvailable(p: ProductItem) {
    setError(null);
    try {
      await api.updateProduct(p.id, {
        isAvailable: !p.isAvailable,
        changeReason: !p.isAvailable ? 'Diaktifkan untuk POS' : 'Dinonaktifkan sementara di POS',
      });
      setSuccess(`Status POS "${p.name}" diubah menjadi ${!p.isAvailable ? 'Tersedia' : 'Tidak Tersedia'}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status ketersediaan POS.');
    }
  }

  async function handleConfirmArchive() {
    if (!archiveTarget) return;
    setArchiveBusy(true);
    setError(null);
    try {
      const nextArchived = !archiveTarget.isArchived;
      await api.updateProduct(archiveTarget.id, {
        isArchived: nextArchived,
        isAvailable: nextArchived ? false : true,
        changeReason: nextArchived ? 'Produk diarsipkan dari menu aktif' : 'Produk diaktifkan kembali dari arsip',
      });
      setSuccess(
        `Produk "${archiveTarget.name}" ${nextArchived ? 'berhasil diarsipkan' : 'berhasil diaktifkan kembali'}.`,
      );
      setArchiveTarget(null);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status arsip produk.');
    } finally {
      setArchiveBusy(false);
    }
  }

  if (loading) {
    return (
      <GlassPanel className="p-6">
        <SkeletonRows rows={6} />
      </GlassPanel>
    );
  }

  const activeCategories = categories.filter((c) => c.isActive);
  const activeModifiers = modifiers.filter((m) => !m.isArchived);

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs font-medium text-teal-800">Master Data · PRD 5.5</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Produk, Kategori &amp; Modifier</h1>
            <p className="mt-1 text-sm text-slate-600">
              Kelola katalog menu jual, varian ukuran/suhu, modifier tambahan, status ketersediaan POS, dan histori harga.
            </p>
          </div>

          {canManage && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {tab === 'categories' ? (
                <button
                  type="button"
                  onClick={openCreateCategory}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah Kategori</span>
                </button>
              ) : tab === 'modifiers' ? (
                <button
                  type="button"
                  onClick={openCreateModifier}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah Modifier</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={openCreateProduct}
                  disabled={activeCategories.length === 0}
                  title={activeCategories.length === 0 ? 'Buat minimal 1 kategori aktif terlebih dahulu' : undefined}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Tambah Produk</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-1 rounded-xl bg-slate-100/90 p-1">
          {(
            [
              ['products', `Produk & Varian (${products.filter((p) => !p.isArchived).length})`],
              ['categories', `Kategori (${categories.length})`],
              ['modifiers', `Modifier (${modifiers.length})`],
              ['history', `Histori Harga & Status (${histories.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                tab === id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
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

      {tab === 'products' && (
        <GlassPanel className="p-6">
          {activeCategories.length === 0 && canManage && (
            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-sm text-amber-900">
              Belum ada kategori produk aktif.{' '}
              <button
                type="button"
                onClick={() => {
                  setTab('categories');
                  openCreateCategory();
                }}
                className="font-semibold underline hover:text-amber-950"
              >
                Buat kategori pertama
              </button>{' '}
              sebelum menambahkan produk.
            </div>
          )}

          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari nama produk, SKU, atau varian..."
                aria-label="Cari produk"
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter kategori produk"
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
              >
                <option value="all">Semua Kategori</option>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                value={archiveFilter}
                onChange={(e) => {
                  setArchiveFilter(e.target.value as 'active' | 'archived' | 'all');
                  setPage(1);
                }}
                aria-label="Filter status arsip produk"
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
              >
                <option value="active">Produk Aktif</option>
                <option value="archived">Diarsipkan</option>
                <option value="all">Semua Status</option>
              </select>
            </div>
          </div>

          {pagedProducts.length === 0 ? (
            <div className="mt-5">
              <EmptyState
                title="Belum ada produk pada filter ini"
                description="Tambahkan menu F&B beserta SKU, kategori, harga jual, varian, dan modifier agar siap dihubungkan ke resep."
                action={
                  canManage && activeCategories.length > 0 ? (
                    <button
                      type="button"
                      onClick={openCreateProduct}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>Tambah Produk Pertama</span>
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[780px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                      <th className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('name')}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Produk &amp; SKU</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => toggleSort('category')}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Kategori</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('price')}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Harga Jual</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">Varian &amp; Modifier</th>
                      <th className="py-3 pr-4">Status POS</th>
                      {canManage && <th className="py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedProducts.map((p) => {
                      const activeVariants = p.variants.filter((v) => !v.isArchived);
                      return (
                        <tr key={p.id} className="hover:bg-white/60">
                          <td className="py-3.5 pr-4 align-top">
                            <p className="font-semibold text-slate-900">{p.name}</p>
                            <p className="mt-0.5 font-mono text-xs text-slate-500">
                              {p.sku}
                              <span aria-hidden="true"> · </span>
                              {p.recipeCount > 0 ? `${p.recipeCount} resep terhubung` : 'Belum ada resep'}
                            </p>
                          </td>
                          <td className="py-3.5 pr-4 align-top text-slate-700">{p.categoryName}</td>
                          <td className="py-3.5 pr-4 align-top text-right font-mono font-medium text-slate-900 tabular-nums">
                            {formatIdr(p.sellingPriceIdr)}
                          </td>
                          <td className="py-3.5 pr-4 align-top text-xs text-slate-600">
                            {p.hasVariants && activeVariants.length > 0 ? (
                              <div className="space-y-0.5">
                                {activeVariants.map((v) => (
                                  <div key={v.id} className="tabular-nums">
                                    <span className="font-medium text-slate-800">{v.name}</span>
                                    <span aria-hidden="true"> · </span>
                                    <span className="font-mono">{formatIdr(v.priceIdr)}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span>Tunggal</span>
                            )}
                            {p.modifierIds.length > 0 && (
                              <p className="mt-1 text-slate-500">{p.modifierIds.length} modifier aktif</p>
                            )}
                          </td>
                          <td className="py-3.5 pr-4 align-top">
                            {p.isArchived ? (
                              <span className="text-xs font-medium text-slate-500">Diarsipkan</span>
                            ) : canManage ? (
                              <button
                                type="button"
                                onClick={() => void handleQuickToggleAvailable(p)}
                                className={`text-xs font-semibold underline-offset-2 hover:underline ${
                                  p.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {p.isAvailable ? 'Tersedia di POS' : 'Habis / Nonaktif'}
                              </button>
                            ) : (
                              <span
                                className={`text-xs font-semibold ${
                                  p.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {p.isAvailable ? 'Tersedia di POS' : 'Habis / Nonaktif'}
                              </span>
                            )}
                          </td>
                          {canManage && (
                            <td className="py-3.5 align-top text-right">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openEditProduct(p)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                                >
                                  <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Ubah</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setArchiveTarget(p)}
                                  className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 ${
                                    p.isArchived
                                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                      : 'border-slate-200 bg-white text-slate-600 hover:text-amber-800'
                                  }`}
                                >
                                  {p.isArchived ? (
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
                    Halaman {currentPage} dari {totalPages} · {filteredProducts.length} produk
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

      {tab === 'categories' && (
        <GlassPanel className="p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={catSearch}
                onChange={(e) => {
                  setCatSearch(e.target.value);
                  setCatPage(1);
                }}
                placeholder="Cari nama, slug, atau deskripsi kategori..."
                aria-label="Cari kategori"
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>

            <select
              value={catStatusFilter}
              onChange={(e) => {
                setCatStatusFilter(e.target.value as 'all' | 'active' | 'inactive');
                setCatPage(1);
              }}
              aria-label="Filter status kategori"
              className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
            >
              <option value="all">Semua Status</option>
              <option value="active">Aktif</option>
              <option value="inactive">Nonaktif</option>
            </select>
          </div>

          {pagedCategories.length === 0 ? (
            <div className="mt-5">
              <EmptyState
                title="Belum ada kategori produk"
                description="Buat kategori seperti Kopi, Non-Kopi, Makanan Berat, atau Pastry untuk mengelompokkan menu POS."
                action={
                  canManage && categories.length === 0 ? (
                    <button
                      type="button"
                      onClick={openCreateCategory}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                    >
                      <Tag className="h-4 w-4" aria-hidden="true" />
                      <span>Buat Kategori Pertama</span>
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                      <th className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => {
                            if (catSortBy === 'sortOrder') setCatSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setCatSortBy('sortOrder');
                              setCatSortDir('asc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Urutan</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">
                        <button
                          type="button"
                          onClick={() => {
                            if (catSortBy === 'name') setCatSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setCatSortBy('name');
                              setCatSortDir('asc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Nama Kategori</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">Deskripsi</th>
                      <th className="py-3 pr-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (catSortBy === 'productCount') setCatSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                            else {
                              setCatSortBy('productCount');
                              setCatSortDir('desc');
                            }
                          }}
                          className="inline-flex items-center gap-1 hover:text-slate-900"
                        >
                          <span>Produk Aktif</span>
                          <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </th>
                      <th className="py-3 pr-4">Status</th>
                      {canManage && <th className="py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedCategories.map((c) => (
                      <tr key={c.id} className="hover:bg-white/60">
                        <td className="py-3.5 pr-4 font-mono text-slate-600 tabular-nums">{c.sortOrder}</td>
                        <td className="py-3.5 pr-4 font-semibold text-slate-900">
                          {c.name}
                          <span className="ml-2 font-mono text-xs font-normal text-slate-400">/{c.slug}</span>
                        </td>
                        <td className="py-3.5 pr-4 text-slate-600">{c.description || '-'}</td>
                        <td className="py-3.5 pr-4 text-right font-mono tabular-nums text-slate-900">
                          {c.productCount}
                        </td>
                        <td className="py-3.5 pr-4">
                          <span
                            className={`text-xs font-semibold ${
                              c.isActive ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {c.isActive ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        {canManage && (
                          <td className="py-3.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditCategory(c)}
                                className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Ubah
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleCategoryActive(c)}
                                className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                {c.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {catTotalPages > 1 && (
                <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Halaman {catCurrentPage} dari {catTotalPages} · {filteredCategories.length} kategori
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={catCurrentPage <= 1}
                      onClick={() => setCatPage((p) => Math.max(1, p - 1))}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sebelumnya</span>
                    </button>
                    <button
                      type="button"
                      disabled={catCurrentPage >= catTotalPages}
                      onClick={() => setCatPage((p) => Math.min(catTotalPages, p + 1))}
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

      {tab === 'modifiers' && (
        <GlassPanel className="p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={modSearch}
                onChange={(e) => {
                  setModSearch(e.target.value);
                  setModPage(1);
                }}
                placeholder="Cari grup atau nama modifier..."
                aria-label="Cari modifier"
                className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>

            <select
              value={modArchiveFilter}
              onChange={(e) => {
                setModArchiveFilter(e.target.value as 'active' | 'archived' | 'all');
                setModPage(1);
              }}
              aria-label="Filter status arsip modifier"
              className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
            >
              <option value="active">Modifier Aktif</option>
              <option value="archived">Diarsipkan</option>
              <option value="all">Semua Modifier</option>
            </select>
          </div>

          {pagedModifiers.length === 0 ? (
            <div className="mt-5">
              <EmptyState
                title="Belum ada modifier"
                description="Modifier dipakai untuk pilihan tambahan POS seperti Extra Shot Espresso, Oat Milk, Level Gula, atau Topping."
                action={
                  canManage && modifiers.length === 0 ? (
                    <button
                      type="button"
                      onClick={openCreateModifier}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                    >
                      <Plus className="h-4 w-4" aria-hidden="true" />
                      <span>Tambah Modifier Pertama</span>
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="mt-5 overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                      <th className="py-3 pr-4">Grup Modifier</th>
                      <th className="py-3 pr-4">Nama Pilihan</th>
                      <th className="py-3 pr-4 text-right">Tambahan Harga</th>
                      <th className="py-3 pr-4">Status POS</th>
                      {canManage && <th className="py-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedModifiers.map((m) => (
                      <tr key={m.id} className="hover:bg-white/60">
                        <td className="py-3.5 pr-4 font-medium text-slate-600">{m.groupName}</td>
                        <td className="py-3.5 pr-4 font-semibold text-slate-900">
                          {m.name}
                          {m.isArchived && (
                            <span className="ml-2 text-xs font-normal text-slate-500">(Diarsipkan)</span>
                          )}
                        </td>
                        <td className="py-3.5 pr-4 text-right font-mono tabular-nums text-slate-900">
                          +{formatIdr(m.priceDeltaIdr)}
                        </td>
                        <td className="py-3.5 pr-4">
                          {m.isArchived ? (
                            <span className="text-xs font-medium text-slate-500">Diarsipkan</span>
                          ) : (
                            <span
                              className={`text-xs font-semibold ${
                                m.isAvailable ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {m.isAvailable ? 'Tersedia' : 'Nonaktif'}
                            </span>
                          )}
                        </td>
                        {canManage && (
                          <td className="py-3.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => openEditModifier(m)}
                                className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                Ubah
                              </button>
                              {!m.isArchived && (
                                <button
                                  type="button"
                                  onClick={() => void handleToggleModifierAvailable(m)}
                                  className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                  {m.isAvailable ? 'Nonaktifkan' : 'Aktifkan'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setModArchiveTarget(m)}
                                className={`inline-flex min-h-[34px] items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${
                                  m.isArchived
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'border-slate-200 bg-white text-slate-600 hover:text-amber-800'
                                }`}
                              >
                                {m.isArchived ? 'Pulihkan' : 'Arsipkan'}
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {modTotalPages > 1 && (
                <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Halaman {modCurrentPage} dari {modTotalPages} · {filteredModifiers.length} modifier
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={modCurrentPage <= 1}
                      onClick={() => setModPage((p) => Math.max(1, p - 1))}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sebelumnya</span>
                    </button>
                    <button
                      type="button"
                      disabled={modCurrentPage >= modTotalPages}
                      onClick={() => setModPage((p) => Math.min(modTotalPages, p + 1))}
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

      {tab === 'history' && (
        <GlassPanel className="p-6">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <History className="h-4 w-4 text-teal-700" aria-hidden="true" />
              <span>Histori Perubahan Harga &amp; Status Produk</span>
            </div>
            <div className="relative flex-1 max-w-sm">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={histSearch}
                onChange={(e) => {
                  setHistSearch(e.target.value);
                  setHistPage(1);
                }}
                placeholder="Cari produk, SKU, alasan, atau pelaku..."
                aria-label="Cari histori harga produk"
                className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          {pagedHistories.length === 0 ? (
            <EmptyState
              title="Belum ada histori perubahan produk"
              description="Setiap penambahan produk atau perubahan harga/ketersediaan akan terekam otomatis di sini."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                      <th className="py-3 pr-4">Waktu</th>
                      <th className="py-3 pr-4">Produk / Varian</th>
                      <th className="py-3 pr-4 text-right">Harga Lama → Baru</th>
                      <th className="py-3 pr-4">Status POS</th>
                      <th className="py-3 pr-4">Alasan</th>
                      <th className="py-3">Diubah Oleh</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedHistories.map((h) => (
                      <tr key={h.id} className="hover:bg-white/60">
                        <td className="py-3 pr-4 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                          {new Date(h.createdAt).toLocaleString('id-ID')}
                        </td>
                        <td className="py-3 pr-4">
                          <p className="font-semibold text-slate-900">
                            {h.productName}
                            {h.variantName ? ` (${h.variantName})` : ''}
                          </p>
                          <p className="font-mono text-xs text-slate-500">{h.productSku}</p>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono text-xs tabular-nums">
                          {h.oldPriceIdr !== null ? (
                            <span>
                              <span className="text-slate-400">{formatIdr(h.oldPriceIdr)}</span>
                              <span aria-hidden="true"> → </span>
                              <span className="font-semibold text-slate-900">{formatIdr(h.newPriceIdr)}</span>
                            </span>
                          ) : (
                            <span className="font-semibold text-slate-900">{formatIdr(h.newPriceIdr)}</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs">
                          {h.newArchived ? (
                            <span className="font-medium text-slate-500">Diarsipkan</span>
                          ) : h.newAvailable ? (
                            <span className="font-medium text-emerald-700">Tersedia</span>
                          ) : (
                            <span className="font-medium text-amber-700">Nonaktif</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-slate-600">{h.reason || '-'}</td>
                        <td className="py-3 text-xs font-medium text-slate-700">{h.changedByName}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {histTotalPages > 1 && (
                <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                  <span className="tabular-nums">
                    Halaman {histCurrentPage} dari {histTotalPages} · {filteredHistories.length} catatan
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={histCurrentPage <= 1}
                      onClick={() => setHistPage((p) => Math.max(1, p - 1))}
                      className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium text-slate-700 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Sebelumnya</span>
                    </button>
                    <button
                      type="button"
                      disabled={histCurrentPage >= histTotalPages}
                      onClick={() => setHistPage((p) => Math.min(histTotalPages, p + 1))}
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

      {/* Modal Tambah / Edit Kategori */}
      {catModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cat-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="cat-modal-title" className="text-lg font-semibold text-slate-900">
                {editingCategory ? 'Ubah Kategori' : 'Tambah Kategori'}
              </h2>
              <button
                type="button"
                onClick={() => setCatModalOpen(false)}
                aria-label="Tutup modal kategori"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveCategory} className="mt-4 space-y-4">
              {catModalError && <ErrorBanner message={catModalError} onDismiss={() => setCatModalError(null)} />}
              <div>
                <label htmlFor="cat-name" className="block text-sm font-medium text-slate-700">
                  Nama Kategori
                </label>
                <input
                  id="cat-name"
                  type="text"
                  required
                  maxLength={60}
                  value={catName}
                  onChange={(e) => setCatName(e.target.value)}
                  placeholder="Misal: Signature Coffee"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="cat-desc" className="block text-sm font-medium text-slate-700">
                  Deskripsi (Opsional)
                </label>
                <input
                  id="cat-desc"
                  type="text"
                  maxLength={300}
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="Keterangan singkat kategori menu"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="cat-order" className="block text-sm font-medium text-slate-700">
                  Urutan Tampil
                </label>
                <input
                  id="cat-order"
                  type="number"
                  min={0}
                  value={catSortOrder}
                  onChange={(e) => setCatSortOrder(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCatModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={catSaving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {catSaving ? 'Menyimpan...' : 'Simpan Kategori'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Tambah / Edit Modifier */}
      {modModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mod-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="mod-modal-title" className="text-lg font-semibold text-slate-900">
                {editingModifier ? 'Ubah Modifier' : 'Tambah Modifier'}
              </h2>
              <button
                type="button"
                onClick={() => setModModalOpen(false)}
                aria-label="Tutup modal modifier"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveModifier} className="mt-4 space-y-4">
              {modModalError && <ErrorBanner message={modModalError} onDismiss={() => setModModalError(null)} />}
              <div>
                <label htmlFor="mod-group" className="block text-sm font-medium text-slate-700">
                  Grup Modifier
                </label>
                <input
                  id="mod-group"
                  type="text"
                  required
                  maxLength={40}
                  value={modGroup}
                  onChange={(e) => setModGroup(e.target.value)}
                  placeholder="Misal: Topping, Level Gula, Susu"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="mod-name" className="block text-sm font-medium text-slate-700">
                  Nama Pilihan
                </label>
                <input
                  id="mod-name"
                  type="text"
                  required
                  maxLength={60}
                  value={modName}
                  onChange={(e) => setModName(e.target.value)}
                  placeholder="Misal: Extra Espresso Shot"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="mod-price" className="block text-sm font-medium text-slate-700">
                  Tambahan Harga (Rp)
                </label>
                <input
                  id="mod-price"
                  type="number"
                  min={0}
                  step={500}
                  required
                  value={modPrice}
                  onChange={(e) => setModPrice(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={modSaving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {modSaving ? 'Menyimpan...' : 'Simpan Modifier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Tambah / Edit Produk */}
      {prodModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="prod-modal-title"
        >
          <div className="glass-panel-solid max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="prod-modal-title" className="text-lg font-semibold text-slate-900">
                {editingProduct ? `Ubah Produk: ${editingProduct.name}` : 'Tambah Produk Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setProdModalOpen(false)}
                aria-label="Tutup modal produk"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProduct} className="mt-4 space-y-4">
              {prodModalError && <ErrorBanner message={prodModalError} onDismiss={() => setProdModalError(null)} />}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="prod-cat" className="block text-sm font-medium text-slate-700">
                    Kategori
                  </label>
                  <select
                    id="prod-cat"
                    required
                    value={prodCatId}
                    onChange={(e) => setProdCatId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    <option value="" disabled>
                      Pilih kategori
                    </option>
                    {categories.map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name} {!c.isActive ? '(Nonaktif)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="prod-sku" className="block text-sm font-medium text-slate-700">
                    SKU / Kode Produk
                  </label>
                  <input
                    id="prod-sku"
                    type="text"
                    required
                    value={prodSku}
                    onChange={(e) => setProdSku(e.target.value)}
                    placeholder="Misal: KOP-AREN-01"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm uppercase text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="prod-name" className="block text-sm font-medium text-slate-700">
                    Nama Produk
                  </label>
                  <input
                    id="prod-name"
                    type="text"
                    required
                    value={prodName}
                    onChange={(e) => setProdName(e.target.value)}
                    placeholder="Misal: Es Kopi Susu Gula Aren"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="prod-price" className="block text-sm font-medium text-slate-700">
                    Harga Jual Dasar (Rp)
                  </label>
                  <input
                    id="prod-price"
                    type="number"
                    min={0}
                    step={500}
                    required
                    value={prodPrice}
                    onChange={(e) => setProdPrice(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="prod-desc" className="block text-sm font-medium text-slate-700">
                  Deskripsi Menu (Opsional)
                </label>
                <input
                  id="prod-desc"
                  type="text"
                  value={prodDesc}
                  onChange={(e) => setProdDesc(e.target.value)}
                  placeholder="Catatan menu singkat untuk kasir"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-6 border-t border-slate-200/80 pt-3">
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    checked={prodAvailable}
                    onChange={(e) => setProdAvailable(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>Tersedia untuk dijual di POS</span>
                </label>

                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input
                    type="checkbox"
                    checked={prodHasVariants}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setProdHasVariants(next);
                      if (next && prodVariants.length === 0) {
                        addVariantRow();
                      }
                    }}
                    className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>Memiliki varian ukuran / penyajian</span>
                </label>
              </div>

              {prodHasVariants && (
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">Daftar Varian Produk</span>
                    <button
                      type="button"
                      onClick={addVariantRow}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 hover:bg-slate-50"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Tambah Varian</span>
                    </button>
                  </div>

                  {prodVariants.map((v, idx) => (
                    <div key={idx} className="grid gap-2 sm:grid-cols-12 sm:items-center">
                      <input
                        type="text"
                        required
                        value={v.name}
                        onChange={(e) =>
                          setProdVariants((rows) =>
                            rows.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                          )
                        }
                        placeholder="Nama (Regular/Large)"
                        aria-label={`Nama varian ${idx + 1}`}
                        className="sm:col-span-4 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900"
                      />
                      <input
                        type="text"
                        required
                        value={v.sku}
                        onChange={(e) =>
                          setProdVariants((rows) =>
                            rows.map((row, i) => (i === idx ? { ...row, sku: e.target.value } : row)),
                          )
                        }
                        placeholder="SKU Varian"
                        aria-label={`SKU varian ${idx + 1}`}
                        className="sm:col-span-4 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs uppercase text-slate-900"
                      />
                      <input
                        type="number"
                        required
                        min={0}
                        step={500}
                        value={v.priceIdr}
                        onChange={(e) =>
                          setProdVariants((rows) =>
                            rows.map((row, i) => (i === idx ? { ...row, priceIdr: e.target.value } : row)),
                          )
                        }
                        placeholder="Harga Rp"
                        aria-label={`Harga varian ${idx + 1}`}
                        className="sm:col-span-3 min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm tabular-nums text-slate-900"
                      />
                      <button
                        type="button"
                        disabled={prodVariants.length <= 1}
                        onClick={() => setProdVariants((rows) => rows.filter((_, i) => i !== idx))}
                        aria-label={`Hapus varian ${idx + 1}`}
                        className="sm:col-span-1 flex min-h-[38px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-red-700 disabled:opacity-40"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {activeModifiers.length > 0 && (
                <div className="border-t border-slate-200/80 pt-3">
                  <p className="text-xs font-semibold text-slate-700">Modifier yang Berlaku untuk Produk Ini</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {activeModifiers.map((m) => {
                      const checked = prodModifierIds.includes(m.id);
                      return (
                        <label
                          key={m.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-2 text-xs text-slate-800"
                        >
                          <span className="flex items-center gap-2 truncate">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setProdModifierIds((prev) => [...prev, m.id]);
                                } else {
                                  setProdModifierIds((prev) => prev.filter((id) => id !== m.id));
                                }
                              }}
                              className="h-4 w-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                            />
                            <span className="truncate">
                              {m.groupName}: <strong className="font-semibold">{m.name}</strong>
                            </span>
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums shrink-0">
                            +{formatIdr(m.priceDeltaIdr)}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {editingProduct && (
                <div>
                  <label htmlFor="prod-reason" className="block text-sm font-medium text-slate-700">
                    Alasan Perubahan (Tercatat pada Histori Harga/Status)
                  </label>
                  <input
                    id="prod-reason"
                    type="text"
                    value={prodReason}
                    onChange={(e) => setProdReason(e.target.value)}
                    placeholder="Misal: Penyesuaian harga bahan baku susu"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setProdModalOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={prodSaving}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {prodSaving ? 'Menyimpan...' : editingProduct ? 'Simpan Perubahan' : 'Simpan Produk'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={archiveTarget !== null}
        title={archiveTarget?.isArchived ? 'Pulihkan Produk dari Arsip?' : 'Arsipkan Produk Ini?'}
        description={
          archiveTarget?.isArchived
            ? `Produk "${archiveTarget?.name}" akan dikembalikan ke daftar aktif sehingga bisa dijual kembali di POS.`
            : `Sesuai aturan integritas data historis, "${archiveTarget?.name}" tidak dihapus permanen melainkan diarsipkan agar riwayat transaksi dan resep lama tetap utuh.`
        }
        confirmLabel={archiveTarget?.isArchived ? 'Ya, Pulihkan' : 'Ya, Arsipkan'}
        danger={!archiveTarget?.isArchived}
        busy={archiveBusy}
        onConfirm={() => void handleConfirmArchive()}
        onCancel={() => setArchiveTarget(null)}
      />

      <ConfirmModal
        open={modArchiveTarget !== null}
        title={modArchiveTarget?.isArchived ? 'Pulihkan Modifier?' : 'Arsipkan Modifier?'}
        description={
          modArchiveTarget?.isArchived
            ? `Modifier "${modArchiveTarget?.name}" akan dipulihkan agar dapat dipilih kembali pada produk baru maupun POS.`
            : `Modifier "${modArchiveTarget?.name}" akan diarsipkan dan dinonaktifkan dari pilihan POS baru, tanpa merusak catatan produk terdahulu.`
        }
        confirmLabel={modArchiveTarget?.isArchived ? 'Ya, Pulihkan' : 'Ya, Arsipkan'}
        danger={!modArchiveTarget?.isArchived}
        busy={modArchiveBusy}
        onConfirm={() => void handleConfirmModifierArchive()}
        onCancel={() => setModArchiveTarget(null)}
      />
    </div>
  );
}
