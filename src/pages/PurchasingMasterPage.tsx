import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  Search,
  Truck,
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
import { CostHistoryTab } from '../components/purchasing/CostHistoryTab.tsx';
import { GoodsReceiptsTab } from '../components/purchasing/GoodsReceiptsTab.tsx';
import { PurchaseOrdersTab } from '../components/purchasing/PurchaseOrdersTab.tsx';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type { IngredientItem, SupplierItem, UnitItem } from '../types/masterData.ts';

type PurchasingTab = 'orders' | 'receipts' | 'costs' | 'suppliers';

const PAGE_SIZE = 10;
const PAYMENT_TERMS = ['Cash', 'COD', 'Net 7', 'Net 14', 'Net 30'];

export function PurchasingMasterPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'purchasing.manage');

  const [tab, setTab] = useState<PurchasingTab>('orders');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [suppliers, setSuppliers] = useState<SupplierItem[]>([]);
  const [ingredients, setIngredients] = useState<IngredientItem[]>([]);
  const [units, setUnits] = useState<UnitItem[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierItem | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('Cash');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [toggleTarget, setToggleTarget] = useState<SupplierItem | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [supRes, ingRes, unitRes] = await Promise.all([
        api.getSuppliers(),
        api.getIngredients(),
        api.getUnits(),
      ]);
      setSuppliers(supRes.suppliers);
      setIngredients(ingRes.ingredients);
      setUnits(unitRes.units);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data purchasing & supplier.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = suppliers.filter((s) => {
      if (statusFilter === 'active' && !s.isActive) return false;
      if (statusFilter === 'inactive' && s.isActive) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.contactPerson.toLowerCase().includes(q) ||
        s.phone.toLowerCase().includes(q)
      );
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => a.name.localeCompare(b.name) * dir);
  }, [suppliers, search, statusFilter, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = useMemo(
    () => filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [filtered, currentPage],
  );

  function openCreate() {
    setEditing(null);
    setCode('');
    setName('');
    setContactPerson('');
    setPhone('');
    setEmail('');
    setAddress('');
    setPaymentTerms('Cash');
    setNotes('');
    setModalError(null);
    setModalOpen(true);
  }

  function openEdit(s: SupplierItem) {
    setEditing(s);
    setCode(s.code);
    setName(s.name);
    setContactPerson(s.contactPerson);
    setPhone(s.phone);
    setEmail(s.email);
    setAddress(s.address);
    setPaymentTerms(s.paymentTerms || 'Cash');
    setNotes(s.notes);
    setModalError(null);
    setModalOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setModalError(null);
    try {
      const payload = {
        code,
        name,
        contactPerson,
        phone,
        email,
        address,
        paymentTerms,
        notes,
      };
      if (editing) {
        await api.updateSupplier(editing.id, payload);
        setSuccess(`Supplier "${name}" berhasil diperbarui.`);
      } else {
        await api.createSupplier(payload);
        setSuccess(`Supplier "${name}" berhasil ditambahkan.`);
      }
      setModalOpen(false);
      await loadSuppliers();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Gagal menyimpan supplier.');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmToggle() {
    if (!toggleTarget) return;
    setToggleBusy(true);
    setError(null);
    try {
      const nextActive = !toggleTarget.isActive;
      await api.updateSupplier(toggleTarget.id, { isActive: nextActive });
      setSuccess(`Supplier "${toggleTarget.name}" ${nextActive ? 'diaktifkan' : 'dinonaktifkan'}.`);
      setToggleTarget(null);
      await loadSuppliers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status supplier.');
    } finally {
      setToggleBusy(false);
    }
  }

  if (loading) {
    return (
      <GlassPanel className="p-6">
        <SkeletonRows rows={5} />
      </GlassPanel>
    );
  }

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="text-xs font-medium text-teal-800">Purchasing &amp; Supplier · PRD 5.8</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-900">Purchase Order, Penerimaan &amp; Supplier</h1>
            <p className="mt-1 text-sm text-slate-600">
              Buat Purchase Order, konfirmasi penerimaan barang untuk memperbarui stok &amp; biaya rata-rata, pantau saldo hutang supplier, dan kelola master vendor.
            </p>
          </div>
          {canManage && tab === 'suppliers' && (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Supplier</span>
            </button>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-1 rounded-xl bg-slate-100/90 p-1">
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'orders' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Purchase Order
          </button>
          <button
            type="button"
            onClick={() => setTab('receipts')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'receipts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Penerimaan Barang
          </button>
          <button
            type="button"
            onClick={() => setTab('costs')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'costs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Histori Harga Beli
          </button>
          <button
            type="button"
            onClick={() => setTab('suppliers')}
            className={`min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              tab === 'suppliers' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Master Supplier ({suppliers.filter((s) => s.isActive).length})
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

      {tab === 'orders' && (
        <PurchaseOrdersTab
          suppliers={suppliers}
          ingredients={ingredients}
          units={units}
          canManage={canManage}
          onChanged={(msg) => {
            setSuccess(msg);
            void loadSuppliers();
          }}
        />
      )}

      {tab === 'receipts' && <GoodsReceiptsTab />}

      {tab === 'costs' && <CostHistoryTab />}

      {tab === 'suppliers' && (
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
              placeholder="Cari nama supplier, kode, PIC, atau telepon..."
              aria-label="Cari supplier"
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'active' | 'inactive' | 'all');
              setPage(1);
            }}
            aria-label="Filter status supplier"
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-teal-600 focus:outline-none"
          >
            <option value="active">Supplier Aktif</option>
            <option value="inactive">Nonaktif</option>
            <option value="all">Semua Supplier</option>
          </select>
        </div>

        {paged.length === 0 ? (
          <div className="mt-5">
            <EmptyState
              title="Belum ada supplier terdaftar"
              description="Tambahkan daftar pemasok biji kopi, susu, sirup, dan kemasan untuk digunakan dalam proses Purchase Order dan penerimaan barang."
              action={
                canManage ? (
                  <button
                    type="button"
                    onClick={openCreate}
                    className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
                  >
                    <Truck className="h-4 w-4" aria-hidden="true" />
                    <span>Tambah Supplier Pertama</span>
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
                        onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Supplier &amp; Kode</span>
                        <ArrowDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </th>
                    <th className="py-3 pr-4">Kontak / PIC</th>
                    <th className="py-3 pr-4">Telepon &amp; Email</th>
                    <th className="py-3 pr-4">Termin</th>
                    <th className="py-3 pr-4">Status</th>
                    {canManage && <th className="py-3 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {paged.map((s) => (
                    <tr key={s.id} className="hover:bg-white/60">
                      <td className="py-3.5 pr-4 align-top">
                        <p className="font-semibold text-slate-900">{s.name}</p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500">{s.code}</p>
                      </td>
                      <td className="py-3.5 pr-4 align-top text-slate-700">
                        <p>{s.contactPerson || '-'}</p>
                        {s.address && <p className="mt-0.5 max-w-xs truncate text-xs text-slate-500">{s.address}</p>}
                      </td>
                      <td className="py-3.5 pr-4 align-top text-xs text-slate-700">
                        <p className="font-mono">{s.phone || '-'}</p>
                        {s.email && <p className="mt-0.5 text-slate-500">{s.email}</p>}
                      </td>
                      <td className="py-3.5 pr-4 align-top text-xs font-medium text-slate-800">{s.paymentTerms}</td>
                      <td className="py-3.5 pr-4 align-top">
                        <span
                          className={`text-xs font-semibold ${
                            s.isActive ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {s.isActive ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      {canManage && (
                        <td className="py-3.5 align-top text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openEdit(s)}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Ubah</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setToggleTarget(s)}
                              className="min-h-[34px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {s.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="mt-4 flex items-center justify-between border-t border-slate-200/80 pt-4 text-xs text-slate-600">
                <span className="tabular-nums">
                  Halaman {currentPage} dari {totalPages} · {filtered.length} supplier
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

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="sup-modal-title"
        >
          <div className="glass-panel-solid max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h2 id="sup-modal-title" className="text-lg font-semibold text-slate-900">
                {editing ? `Ubah Supplier: ${editing.name}` : 'Tambah Supplier Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Tutup modal supplier"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="mt-4 space-y-4">
              {modalError && <ErrorBanner message={modalError} onDismiss={() => setModalError(null)} />}
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="sup-code" className="block text-sm font-medium text-slate-700">
                    Kode Supplier
                  </label>
                  <input
                    id="sup-code"
                    type="text"
                    required
                    maxLength={40}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Misal: SUP-KOPI-01"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm uppercase text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="sup-terms" className="block text-sm font-medium text-slate-700">
                    Termin Pembayaran
                  </label>
                  <select
                    id="sup-terms"
                    value={paymentTerms}
                    onChange={(e) => setPaymentTerms(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  >
                    {PAYMENT_TERMS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="sup-name" className="block text-sm font-medium text-slate-700">
                  Nama Supplier / Vendor
                </label>
                <input
                  id="sup-name"
                  type="text"
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Misal: PT Roastery Nusantara"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="sup-pic" className="block text-sm font-medium text-slate-700">
                    Nama Kontak / PIC
                  </label>
                  <input
                    id="sup-pic"
                    type="text"
                    maxLength={80}
                    value={contactPerson}
                    onChange={(e) => setContactPerson(e.target.value)}
                    placeholder="Nama sales/PIC"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="sup-phone" className="block text-sm font-medium text-slate-700">
                    Nomor Telepon / WA
                  </label>
                  <input
                    id="sup-phone"
                    type="text"
                    maxLength={25}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="08xxxxxxxxxx / +62..."
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="sup-email" className="block text-sm font-medium text-slate-700">
                  Email (Opsional)
                </label>
                <input
                  id="sup-email"
                  type="email"
                  maxLength={120}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="sales@vendor.id"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="sup-address" className="block text-sm font-medium text-slate-700">
                  Alamat (Opsional)
                </label>
                <input
                  id="sup-address"
                  type="text"
                  maxLength={300}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Alamat gudang / kantor supplier"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="sup-notes" className="block text-sm font-medium text-slate-700">
                  Catatan (Opsional)
                </label>
                <input
                  id="sup-notes"
                  type="text"
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Jadwal pengiriman, rekening bank, dll."
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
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
                  {saving ? 'Menyimpan...' : 'Simpan Supplier'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmModal
        open={toggleTarget !== null}
        title={toggleTarget?.isActive ? 'Nonaktifkan Supplier?' : 'Aktifkan Supplier?'}
        description={
          toggleTarget?.isActive
            ? `Supplier "${toggleTarget?.name}" tidak akan muncul pada form Purchase Order baru, namun riwayat pembelian lama tetap tersimpan.`
            : `Supplier "${toggleTarget?.name}" akan diaktifkan kembali untuk transaksi pembelian.`
        }
        confirmLabel={toggleTarget?.isActive ? 'Ya, Nonaktifkan' : 'Ya, Aktifkan'}
        danger={toggleTarget?.isActive}
        busy={toggleBusy}
        onConfirm={() => void handleConfirmToggle()}
        onCancel={() => setToggleTarget(null)}
      />
    </div>
  );
}
