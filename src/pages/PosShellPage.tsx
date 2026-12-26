import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bluetooth,
  BluetoothConnected,
  Clock,
  History,
  KeyRound,
  Minus,
  Plus,
  Search,
  ShoppingCart,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client.ts';
import { ErrorBanner, SolidPanel, SuccessBanner } from '../components/LiquidGlass.tsx';
import { ReceiptModal } from '../components/pos/ReceiptModal.tsx';
import { SaleHistoryModal } from '../components/pos/SaleHistoryModal.tsx';
import { ShiftModal } from '../components/pos/ShiftModal.tsx';
import {
  getPaymentMethodCoaCode,
  getPreferredCashAccountType,
  isCashAccountTypeAllowedForMethod,
} from '../lib/accounting.ts';
import { calculatePosTotals } from '../lib/coreOps.ts';
import { formatIdr } from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import { useBluetoothPrinter } from '../lib/useBluetoothPrinter.ts';
import type {
  CashSessionItem,
  PaymentMethod,
  PosCashAccountOption,
  PosCatalogCategory,
  PosCatalogModifier,
  PosCatalogProduct,
  PosSettingsConfig,
  SaleTransactionItem,
} from '../types/coreOps.ts';
import type { AuthUser } from '../types/foundation.ts';

interface CartLine {
  lineKey: string;
  productId: number;
  productName: string;
  productSku: string;
  variantId: number | null;
  variantName: string | null;
  unitPriceIdr: number;
  modifiers: PosCatalogModifier[];
  modifierTotalIdr: number;
  quantity: number;
  notes: string;
}

const PAYMENT_METHOD_OPTIONS: Array<{ id: PaymentMethod; label: string }> = [
  { id: 'cash', label: 'Tunai' },
  { id: 'qris', label: 'QRIS' },
  { id: 'transfer', label: 'Transfer' },
  { id: 'card', label: 'Kartu' },
  { id: 'other', label: 'Lainnya' },
];

function createClientRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `pos-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function PosShellPage({
  user,
  outletName,
  onExitPos,
  onOpenChangePassword,
}: {
  user: AuthUser;
  outletName: string;
  onExitPos: () => void;
  onOpenChangePassword: () => void;
}) {
  const canManageShift = hasPermission(user.permissions, 'pos.shift');
  const canRefund = hasPermission(user.permissions, 'pos.refund');
  const printer = useBluetoothPrinter();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [settings, setSettings] = useState<PosSettingsConfig>({
    outletName,
    allowNegativeStock: false,
    taxEnabled: false,
    taxRatePercent: 0,
    serviceChargeEnabled: false,
    serviceChargePercent: 0,
  });
  const [categories, setCategories] = useState<PosCatalogCategory[]>([]);
  const [products, setProducts] = useState<PosCatalogProduct[]>([]);
  const [cashAccounts, setCashAccounts] = useState<PosCashAccountOption[]>([]);

  const [currentShift, setCurrentShift] = useState<CashSessionItem | null>(null);
  const [shiftsHistory, setShiftsHistory] = useState<CashSessionItem[]>([]);

  // Catalog filter
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'all'>('all');
  const [search, setSearch] = useState('');

  // Cart & Checkout
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discountInput, setDiscountInput] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [selectedCashAccountId, setSelectedCashAccountId] = useState<number | null>(null);
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [referenceCode, setReferenceCode] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [submittingSale, setSubmittingSale] = useState(false);
  const [pendingRequestId, setPendingRequestId] = useState<string>(() => createClientRequestId());

  // Product Variant / Modifier Modal
  const [pickingProduct, setPickingProduct] = useState<PosCatalogProduct | null>(null);
  const [pickedVariantId, setPickedVariantId] = useState<number | null>(null);
  const [pickedModifierIds, setPickedModifierIds] = useState<number[]>([]);
  const [pickedQty, setPickedQty] = useState(1);
  const [pickedNotes, setPickedNotes] = useState('');

  // Auxiliary modals
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [receiptSale, setReceiptSale] = useState<SaleTransactionItem | null>(null);

  const loadPosData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, shiftRes, shiftsRes] = await Promise.all([
        api.getPosCatalog(),
        api.getCurrentShift(),
        canManageShift ? api.getShifts() : Promise.resolve({ shifts: [] as CashSessionItem[] }),
      ]);
      setSettings(catRes.settings);
      setCashAccounts(catRes.cashAccounts ?? []);
      setCategories(catRes.categories);
      setProducts(catRes.products);
      setCurrentShift(shiftRes.shift);
      setShiftsHistory(shiftsRes.shifts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat terminal POS.');
    } finally {
      setLoading(false);
    }
  }, [canManageShift]);

  useEffect(() => {
    void loadPosData();
  }, [loadPosData]);

  const compatibleCashAccounts = useMemo(
    () => cashAccounts.filter((c) => isCashAccountTypeAllowedForMethod(paymentMethod, c.accountType)),
    [cashAccounts, paymentMethod],
  );

  useEffect(() => {
    if (compatibleCashAccounts.length === 0) {
      setSelectedCashAccountId(null);
      return;
    }
    const preferredType = getPreferredCashAccountType(paymentMethod);
    const preferredCoa = getPaymentMethodCoaCode(paymentMethod);
    const defaultAcc =
      compatibleCashAccounts.find((c) => c.coaCode === preferredCoa) ??
      compatibleCashAccounts.find((c) => c.accountType === preferredType) ??
      compatibleCashAccounts.find((c) => c.isDefault) ??
      compatibleCashAccounts[0];
    setSelectedCashAccountId(defaultAcc.id);
  }, [paymentMethod, compatibleCashAccounts]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategoryId !== 'all' && p.categoryId !== selectedCategoryId) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.categoryName.toLowerCase().includes(q)
      );
    });
  }, [products, selectedCategoryId, search]);

  const parsedDiscount = Math.max(0, Math.round(Number(discountInput || 0) || 0));
  const parsedCashReceived =
    cashReceivedInput.trim() === ''
      ? undefined
      : Math.max(0, Math.round(Number(cashReceivedInput) || 0));

  const totals = useMemo(
    () =>
      calculatePosTotals({
        items: cart,
        discountIdr: parsedDiscount,
        taxEnabled: settings.taxEnabled,
        taxRatePercent: settings.taxRatePercent,
        serviceChargeEnabled: settings.serviceChargeEnabled,
        serviceChargePercent: settings.serviceChargePercent,
        cashReceivedIdr: paymentMethod === 'cash' ? parsedCashReceived : undefined,
      }),
    [cart, parsedDiscount, settings, paymentMethod, parsedCashReceived],
  );

  function addLineToCart(
    product: PosCatalogProduct,
    variantId: number | null,
    modifierIds: number[],
    quantity: number,
    notes: string,
  ) {
    const variant = variantId ? product.variants.find((v) => v.id === variantId) ?? null : null;
    const unitPriceIdr = variant ? variant.priceIdr : product.sellingPriceIdr;
    const effectiveSku = variant ? variant.sku : product.sku;
    const selectedModifiers = product.modifiers.filter((m) => modifierIds.includes(m.id));
    const modifierTotalIdr = selectedModifiers.reduce((acc, m) => acc + m.priceDeltaIdr, 0);
    const sortedModKey = selectedModifiers.map((m) => m.id).sort((a, b) => a - b).join(',');
    const cleanNotes = notes.trim();
    const lineKey = `${product.id}:${variant ? variant.id : 0}:${sortedModKey}:${cleanNotes}`;

    setCart((prev) => {
      const idx = prev.findIndex((l) => l.lineKey === lineKey);
      if (idx >= 0) {
        return prev.map((l, i) => (i === idx ? { ...l, quantity: l.quantity + quantity } : l));
      }
      return [
        ...prev,
        {
          lineKey,
          productId: product.id,
          productName: product.name,
          productSku: effectiveSku,
          variantId: variant ? variant.id : null,
          variantName: variant ? variant.name : null,
          unitPriceIdr,
          modifiers: selectedModifiers,
          modifierTotalIdr,
          quantity,
          notes: cleanNotes,
        },
      ];
    });
    setPendingRequestId(createClientRequestId());
  }

  function handleProductTap(product: PosCatalogProduct) {
    setError(null);
    if (!product.hasVariants && product.modifiers.length === 0) {
      addLineToCart(product, null, [], 1, '');
      return;
    }
    setPickingProduct(product);
    setPickedVariantId(product.hasVariants && product.variants.length > 0 ? product.variants[0].id : null);
    setPickedModifierIds([]);
    setPickedQty(1);
    setPickedNotes('');
  }

  function handleConfirmPicker() {
    if (!pickingProduct) return;
    if (pickingProduct.hasVariants && !pickedVariantId) return;
    addLineToCart(pickingProduct, pickedVariantId, pickedModifierIds, pickedQty, pickedNotes);
    setPickingProduct(null);
  }

  function updateCartQty(lineKey: string, delta: number) {
    setCart((prev) =>
      prev
        .map((l) => (l.lineKey === lineKey ? { ...l, quantity: l.quantity + delta } : l))
        .filter((l) => l.quantity > 0),
    );
    setPendingRequestId(createClientRequestId());
  }

  function removeCartLine(lineKey: string) {
    setCart((prev) => prev.filter((l) => l.lineKey !== lineKey));
    setPendingRequestId(createClientRequestId());
  }

  function clearCart() {
    setCart([]);
    setDiscountInput('0');
    setCashReceivedInput('');
    setReferenceCode('');
    setCustomerName('');
    setOrderNotes('');
    setPendingRequestId(createClientRequestId());
  }

  async function handleCheckout() {
    if (submittingSale || cart.length === 0) return;
    setError(null);
    setSuccess(null);

    if (!currentShift) {
      setError('Buka shift kasir terlebih dahulu sebelum menyelesaikan pembayaran.');
      setShiftModalOpen(true);
      return;
    }

    if (paymentMethod === 'cash' && parsedCashReceived !== undefined && parsedCashReceived < totals.totalIdr) {
      setError(
        `Nominal tunai diterima (${formatIdr(parsedCashReceived)}) kurang dari total tagihan (${formatIdr(totals.totalIdr)}).`,
      );
      return;
    }

    setSubmittingSale(true);
    try {
      const res = await api.createSale({
        clientRequestId: pendingRequestId,
        cashSessionId: currentShift.id,
        items: cart.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          modifierIds: l.modifiers.map((m) => m.id),
          quantity: l.quantity,
          notes: l.notes,
        })),
        discountIdr: parsedDiscount,
        paymentMethod,
        cashAccountId: selectedCashAccountId ?? undefined,
        cashReceivedIdr: paymentMethod === 'cash' ? parsedCashReceived ?? totals.totalIdr : undefined,
        referenceCode: referenceCode.trim(),
        customerName: customerName.trim(),
        notes: orderNotes.trim(),
      });

      setSuccess(res.message);
      setReceiptSale(res.sale);
      clearCart();
      // Refresh shift summary after sale completes
      const [shiftRes, shiftsRes] = await Promise.all([
        api.getCurrentShift(),
        canManageShift ? api.getShifts() : Promise.resolve({ shifts: [] as CashSessionItem[] }),
      ]);
      setCurrentShift(shiftRes.shift);
      setShiftsHistory(shiftsRes.shifts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyelesaikan transaksi POS.');
    } finally {
      setSubmittingSale(false);
    }
  }

  const totalItemsCount = cart.reduce((acc, l) => acc + l.quantity, 0);
  const cashInsufficient =
    paymentMethod === 'cash' && parsedCashReceived !== undefined && parsedCashReceived < totals.totalIdr;

  return (
    <div className="glass-canvas min-h-screen text-slate-900 p-3 sm:p-4">
      <header className="glass-chrome mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 rounded-[22px] px-4 py-3 sm:px-5 md:sticky md:top-3 md:z-20">
        <div className="flex flex-col items-start gap-2.5 sm:flex-row sm:items-center sm:gap-3">
          <button
            type="button"
            onClick={onExitPos}
            className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-2 rounded-[14px] px-3.5 py-2 text-sm font-medium whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Kembali ke Backoffice</span>
          </button>
          <div>
            <h1 className="font-display text-base font-bold text-slate-900">
              {settings.outletName} · ARDET POS
            </h1>
            <p className="text-xs text-slate-500">
              Kasir bertugas: {user.fullName} ({user.roleName})
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShiftModalOpen(true)}
            className={`inline-flex min-h-[40px] items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 ${
              currentShift
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
            }`}
          >
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {currentShift
                ? `Shift ${currentShift.sessionCode} · Aktif`
                : 'Shift Belum Dibuka'}
            </span>
          </button>

          <button
            type="button"
            disabled={!printer.supported || printer.status === 'connecting'}
            onClick={() => {
              if (printer.status === 'connected') {
                printer.disconnect();
                setSuccess('Koneksi printer Bluetooth diputuskan.');
              } else {
                void printer.connect().then((ok) => {
                  if (ok) {
                    setSuccess('Printer Bluetooth siap digunakan untuk mencetak struk POS.');
                  }
                });
              }
            }}
            title={
              !printer.supported
                ? 'Browser belum mendukung Web Bluetooth — gunakan Cetak Browser'
                : printer.status === 'connected'
                  ? `Terhubung ke ${printer.deviceName}. Klik untuk memutuskan.`
                  : 'Klik untuk menghubungkan printer thermal Bluetooth'
            }
            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-[14px] border px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors disabled:opacity-55 ${
              printer.status === 'connected' || printer.status === 'printing'
                ? 'border-emerald-300/90 bg-emerald-50/90 text-emerald-900 hover:bg-emerald-100'
                : 'glass-btn-secondary'
            }`}
          >
            {printer.status === 'connected' || printer.status === 'printing' ? (
              <BluetoothConnected className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Bluetooth className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {printer.status === 'connected'
                ? printer.deviceName || 'BT Terhubung'
                : printer.status === 'connecting'
                  ? 'Menghubungkan...'
                  : 'Printer BT'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setHistoryModalOpen(true)}
            className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-[14px] px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0"
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Riwayat Transaksi</span>
          </button>

          <button
            type="button"
            onClick={onOpenChangePassword}
            className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 rounded-[14px] px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0"
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Ubah Kata Sandi</span>
          </button>
        </div>
      </header>

      <main className="mx-auto mt-4 grid max-w-[1440px] gap-5 pb-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          {!currentShift && !loading && (
            <div className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-bold text-amber-950">Shift kasir belum dibuka</p>
                <p className="text-xs text-amber-900">
                  Buka shift dengan modal kas awal terlebih dahulu agar setiap transaksi POS tercatat ke sesi kasir Anda.
                </p>
              </div>
              {canManageShift && (
                <button
                  type="button"
                  onClick={() => setShiftModalOpen(true)}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
                >
                  Buka Shift Sekarang
                </button>
              )}
            </div>
          )}

          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
          {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}

          <SolidPanel className="p-4 space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari menu, SKU, atau kategori..."
                aria-label="Cari produk POS"
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-9 pr-4 text-sm text-slate-900 focus:border-teal-700 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter kategori menu">
              <button
                type="button"
                onClick={() => setSelectedCategoryId('all')}
                className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  selectedCategoryId === 'all'
                    ? 'bg-teal-700 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Semua Menu ({products.length})
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    selectedCategoryId === cat.id
                      ? 'bg-teal-700 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          </SolidPanel>

          {loading ? (
            <SolidPanel className="p-8 text-center text-sm text-slate-500">
              Memuat katalog produk POS...
            </SolidPanel>
          ) : filteredProducts.length === 0 ? (
            <SolidPanel className="p-8 text-center">
              <p className="text-base font-bold text-slate-900">Tidak ada produk tersedia</p>
              <p className="mt-1 text-sm text-slate-500">
                Pastikan produk aktif dan berstatus tersedia di modul Produk &amp; Kategori, atau ubah kata kunci pencarian.
              </p>
            </SolidPanel>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => {
                const minVariantPrice =
                  product.hasVariants && product.variants.length > 0
                    ? Math.min(...product.variants.map((v) => v.priceIdr))
                    : product.sellingPriceIdr;
                return (
                  <button
                    key={product.id}
                    type="button"
                    onClick={() => handleProductTap(product)}
                    className="flex min-h-[124px] flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-teal-600 hover:bg-teal-50/30 active:bg-teal-50"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] font-medium text-teal-800">{product.categoryName}</span>
                        <span className="font-mono text-[11px] text-slate-400">{product.sku}</span>
                      </div>
                      <p className="mt-1.5 text-base font-bold text-slate-900 leading-snug">{product.name}</p>
                      {(product.hasVariants || product.modifiers.length > 0) && (
                        <p className="mt-1 text-xs text-slate-500">
                          {product.hasVariants ? `${product.variants.length} varian` : ''}
                          {product.hasVariants && product.modifiers.length > 0 ? ' · ' : ''}
                          {product.modifiers.length > 0 ? `${product.modifiers.length} modifier` : ''}
                        </p>
                      )}
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5">
                      <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                        {product.hasVariants ? `Mulai ${formatIdr(minVariantPrice)}` : formatIdr(product.sellingPriceIdr)}
                      </span>
                      <span className="text-xs font-semibold text-teal-700">+ Tambah</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <aside className="lg:col-span-4">
          <SolidPanel className="md:sticky md:top-24 flex flex-col justify-between p-5">
            <div>
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div className="flex items-center gap-2">
                  <ShoppingCart className="h-4 w-4 text-teal-700" aria-hidden="true" />
                  <h2 className="text-base font-bold text-slate-900">Keranjang Pesanan</h2>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs text-slate-600 tabular-nums">{totalItemsCount} item</span>
                  {cart.length > 0 && (
                    <button
                      type="button"
                      onClick={clearCart}
                      className="text-xs font-medium text-red-700 hover:text-red-900"
                    >
                      Kosongkan
                    </button>
                  )}
                </div>
              </div>

              {cart.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">
                  Keranjang masih kosong. Pilih menu di sebelah kiri untuk memulai transaksi.
                </div>
              ) : (
                <div className="mt-3 max-h-[320px] space-y-2.5 overflow-y-auto pr-1">
                  {cart.map((line) => {
                    const unitEffective = line.unitPriceIdr + line.modifierTotalIdr;
                    return (
                      <div key={line.lineKey} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 leading-snug">
                              {line.productName}
                              {line.variantName ? ` (${line.variantName})` : ''}
                            </p>
                            {line.modifiers.length > 0 && (
                              <p className="mt-0.5 text-xs text-slate-600">
                                + {line.modifiers.map((m) => m.name).join(', ')}
                              </p>
                            )}
                            {line.notes && (
                              <p className="mt-0.5 text-xs text-slate-500">Catatan: {line.notes}</p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => removeCartLine(line.lineKey)}
                            aria-label={`Hapus ${line.productName} dari keranjang`}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-white hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        <div className="mt-2.5 flex items-center justify-between">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => updateCartQty(line.lineKey, -1)}
                              aria-label={`Kurangi jumlah ${line.productName}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="w-7 text-center font-mono text-sm font-semibold tabular-nums text-slate-900">
                              {line.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateCartQty(line.lineKey, 1)}
                              aria-label={`Tambah jumlah ${line.productName}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <span className="font-mono text-sm font-bold tabular-nums text-slate-900">
                            {formatIdr(unitEffective * line.quantity)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="mt-4 border-t border-slate-200 pt-4 space-y-3 text-sm">
              <div>
                <label htmlFor="pos-customer-name" className="block text-xs font-medium text-slate-700">
                  Nama Customer <span className="font-normal text-slate-400">(Pembelian atas nama)</span>
                </label>
                <input
                  id="pos-customer-name"
                  type="text"
                  maxLength={100}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Misal: Budi Santoso / Ibu Rina"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="pos-discount" className="block text-xs font-medium text-slate-600">
                    Diskon Order (Rp)
                  </label>
                  <input
                    id="pos-discount"
                    type="number"
                    min={0}
                    step={500}
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-2.5 font-mono text-xs tabular-nums text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="pos-order-notes" className="block text-xs font-medium text-slate-600">
                    Catatan Pesanan
                  </label>
                  <input
                    id="pos-order-notes"
                    type="text"
                    maxLength={200}
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="Meja / Takeaway"
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                  />
                </div>
              </div>

              <div className="space-y-1.5 border-t border-slate-200 pt-3 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-mono tabular-nums">{formatIdr(totals.subtotalIdr)}</span>
                </div>
                {totals.discountIdr > 0 && (
                  <div className="flex justify-between text-red-700">
                    <span>Diskon</span>
                    <span className="font-mono tabular-nums">-{formatIdr(totals.discountIdr)}</span>
                  </div>
                )}
                {settings.serviceChargeEnabled && (
                  <div className="flex justify-between text-slate-600">
                    <span>Service Charge ({settings.serviceChargePercent}%)</span>
                    <span className="font-mono tabular-nums">{formatIdr(totals.serviceChargeIdr)}</span>
                  </div>
                )}
                {settings.taxEnabled && (
                  <div className="flex justify-between text-slate-600">
                    <span>Pajak ({settings.taxRatePercent}%)</span>
                    <span className="font-mono tabular-nums">{formatIdr(totals.taxIdr)}</span>
                  </div>
                )}
                <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold text-slate-900">
                  <span>Total Bayar</span>
                  <span className="font-mono tabular-nums text-teal-800">{formatIdr(totals.totalIdr)}</span>
                </div>
              </div>

              <div>
                <p className="text-xs font-medium text-slate-600">Metode Pembayaran</p>
                <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                  {PAYMENT_METHOD_OPTIONS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setPaymentMethod(m.id)}
                      className={`min-h-[38px] rounded-xl px-2 py-1.5 text-xs font-semibold transition-colors ${
                        paymentMethod === m.id
                          ? 'bg-teal-700 text-white'
                          : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {compatibleCashAccounts.length > 1 && (
                <div>
                  <label htmlFor="pos-cash-account" className="block text-xs font-medium text-slate-600">
                    Akun Penerimaan
                  </label>
                  <select
                    id="pos-cash-account"
                    value={selectedCashAccountId ?? ''}
                    onChange={(e) => setSelectedCashAccountId(e.target.value ? Number(e.target.value) : null)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                  >
                    {compatibleCashAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.coaCode})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {paymentMethod === 'cash' ? (
                <div className="space-y-2">
                  <div>
                    <label htmlFor="pos-cash-received" className="block text-xs font-medium text-slate-600">
                      Tunai Diterima (Kosongkan = Uang Pas)
                    </label>
                    <input
                      id="pos-cash-received"
                      type="number"
                      min={0}
                      step={500}
                      value={cashReceivedInput}
                      onChange={(e) => setCashReceivedInput(e.target.value)}
                      placeholder={String(totals.totalIdr)}
                      className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm tabular-nums text-slate-900"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { label: 'Uang Pas', val: totals.totalIdr },
                      { label: 'Rp20.000', val: 20000 },
                      { label: 'Rp50.000', val: 50000 },
                      { label: 'Rp100.000', val: 100000 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => setCashReceivedInput(String(preset.val))}
                        className="min-h-[30px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex justify-between text-xs font-semibold">
                    <span className={cashInsufficient ? 'text-red-700' : 'text-slate-600'}>
                      {cashInsufficient ? 'Uang Tunai Kurang' : 'Kembalian'}
                    </span>
                    <span className={`font-mono tabular-nums ${cashInsufficient ? 'text-red-700' : 'text-slate-900'}`}>
                      {cashInsufficient
                        ? `-${formatIdr(totals.totalIdr - (parsedCashReceived ?? 0))}`
                        : formatIdr(totals.changeIdr)}
                    </span>
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="pos-ref-code" className="block text-xs font-medium text-slate-600">
                    Kode Referensi / Approval (Opsional)
                  </label>
                  <input
                    id="pos-ref-code"
                    type="text"
                    maxLength={80}
                    value={referenceCode}
                    onChange={(e) => setReferenceCode(e.target.value)}
                    placeholder="Nomor referensi QRIS / EDC / transfer"
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-xs text-slate-900"
                  />
                </div>
              )}

              <button
                type="button"
                disabled={submittingSale || cart.length === 0 || cashInsufficient}
                onClick={() => void handleCheckout()}
                className="min-h-[48px] w-full rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-teal-800 disabled:bg-slate-300 disabled:text-slate-500"
              >
                {submittingSale
                  ? 'Memproses Transaksi...'
                  : `Bayar & Cetak Struk (${formatIdr(totals.totalIdr)})`}
              </button>
            </div>
          </SolidPanel>
        </aside>
      </main>

      {/* Variant & Modifier Picker Modal */}
      {pickingProduct && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="picker-modal-title"
        >
          <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 id="picker-modal-title" className="text-lg font-bold text-slate-900">
                  {pickingProduct.name}
                </h2>
                <p className="text-xs text-slate-500">Pilih varian dan tambahan menu sebelum masuk keranjang.</p>
              </div>
              <button
                type="button"
                onClick={() => setPickingProduct(null)}
                aria-label="Tutup pilihan produk"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {pickingProduct.hasVariants && pickingProduct.variants.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-slate-700">Pilih Varian</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {pickingProduct.variants.map((v) => {
                    const selected = pickedVariantId === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setPickedVariantId(v.id)}
                        className={`flex min-h-[44px] items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                          selected
                            ? 'border-teal-700 bg-teal-50 text-teal-900'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{v.name}</span>
                        <span className="font-mono tabular-nums">{formatIdr(v.priceIdr)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {pickingProduct.modifiers.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-slate-700">Modifier / Tambahan (Opsional)</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {pickingProduct.modifiers.map((m) => {
                    const checked = pickedModifierIds.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className={`flex min-h-[42px] cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                          checked
                            ? 'border-teal-700 bg-teal-50 text-teal-950'
                            : 'border-slate-200 bg-white text-slate-700'
                        }`}
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setPickedModifierIds((prev) => [...prev, m.id]);
                              else setPickedModifierIds((prev) => prev.filter((id) => id !== m.id));
                            }}
                            className="h-4 w-4 rounded border-slate-300 text-teal-700"
                          />
                          <span>{m.name}</span>
                        </span>
                        <span className="font-mono tabular-nums text-slate-600">
                          {m.priceDeltaIdr > 0 ? `+${formatIdr(m.priceDeltaIdr)}` : 'Gratis'}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="picker-qty" className="block text-xs font-semibold text-slate-700">
                  Jumlah
                </label>
                <div className="mt-1 inline-flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setPickedQty((q) => Math.max(1, q - 1))}
                    aria-label="Kurangi jumlah item"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    id="picker-qty"
                    type="number"
                    min={1}
                    max={1000}
                    value={pickedQty}
                    onChange={(e) => setPickedQty(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                    className="h-10 w-16 rounded-xl border border-slate-300 bg-white text-center font-mono text-sm font-bold tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setPickedQty((q) => q + 1)}
                    aria-label="Tambah jumlah item"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="picker-notes" className="block text-xs font-semibold text-slate-700">
                  Catatan Item (Opsional)
                </label>
                <input
                  id="picker-notes"
                  type="text"
                  maxLength={200}
                  value={pickedNotes}
                  onChange={(e) => setPickedNotes(e.target.value)}
                  placeholder="Misal: Less ice / Less sugar"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={() => setPickingProduct(null)}
                className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmPicker}
                className="min-h-[42px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800"
              >
                Tambahkan ke Keranjang
              </button>
            </div>
          </div>
        </div>
      )}

      <ShiftModal
        open={shiftModalOpen}
        currentShift={currentShift}
        shiftsHistory={shiftsHistory}
        canManageShift={canManageShift}
        onClose={() => setShiftModalOpen(false)}
        onShiftUpdated={(nextShift, msg) => {
          setCurrentShift(nextShift);
          setSuccess(msg);
          void loadPosData();
        }}
      />

      <SaleHistoryModal
        open={historyModalOpen}
        canRefund={canRefund}
        hasActiveOpenShift={Boolean(currentShift)}
        cashAccounts={cashAccounts}
        onClose={() => setHistoryModalOpen(false)}
        onViewReceipt={(sale) => setReceiptSale(sale)}
        onSaleMutated={(msg) => {
          setSuccess(msg);
          void loadPosData();
        }}
      />

      <ReceiptModal
        sale={receiptSale}
        outletName={settings.outletName}
        receiptTemplate={settings.receiptTemplate}
        onClose={() => setReceiptSale(null)}
      />
    </div>
  );
}
