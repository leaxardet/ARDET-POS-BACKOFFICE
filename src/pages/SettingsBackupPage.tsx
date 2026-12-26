import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Database, Download, Printer, ShieldAlert, Upload } from 'lucide-react';
import { api } from '../api/client.ts';
import {
  ConfirmModal,
  ErrorBanner,
  GlassPanel,
  SkeletonRows,
  SuccessBanner,
} from '../components/LiquidGlass.tsx';
import { ReceiptSettingsTab } from '../components/settings/ReceiptSettingsTab.tsx';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  parseReceiptTemplate,
  type ReceiptTemplateConfig,
} from '../lib/receipt.ts';

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function SettingsBackupPage({
  onOutletUpdated,
  onDatabaseRestored,
}: {
  onOutletUpdated: () => void;
  onDatabaseRestored: (sessionStillValid: boolean) => void;
}) {
  const [activeTab, setActiveTab] = useState<'outlet' | 'receipt'>('outlet');
  const [outletName, setOutletName] = useState('Gavii');
  const [taxEnabled, setTaxEnabled] = useState(false);
  const [taxRate, setTaxRate] = useState('0');
  const [serviceEnabled, setServiceEnabled] = useState(false);
  const [serviceRate, setServiceRate] = useState('0');
  const [allowNegativeStock, setAllowNegativeStock] = useState(false);
  const [receiptTemplate, setReceiptTemplate] = useState<ReceiptTemplateConfig>(DEFAULT_RECEIPT_TEMPLATE);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{
    ok: boolean;
    details: string;
    checkedAt: string;
    stats: {
      users: number;
      roles: number;
      auditLogs: number;
      products?: number;
      ingredients?: number;
      sales?: number;
      purchases?: number;
      accounts?: number;
      cashAccounts?: number;
      journalEntries?: number;
      hppSnapshots?: number;
      doubleEntryOk?: boolean;
      doubleEntryDetails?: string;
    };
  } | null>(null);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getSettings();
      const s = res.settings;
      setOutletName(s['outlet_name'] ?? 'Gavii');
      setTaxEnabled(s['tax_enabled'] === 'true');
      setTaxRate(s['tax_rate_percent'] ?? '0');
      setServiceEnabled(s['service_charge_enabled'] === 'true');
      setServiceRate(s['service_charge_percent'] ?? '0');
      setAllowNegativeStock(s['allow_negative_stock'] === 'true');
      setReceiptTemplate(parseReceiptTemplate(s));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat pengaturan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await api.updateSettings({
        outlet_name: outletName,
        tax_enabled: taxEnabled ? 'true' : 'false',
        tax_rate_percent: taxRate,
        service_charge_enabled: serviceEnabled ? 'true' : 'false',
        service_charge_percent: serviceRate,
        allow_negative_stock: allowNegativeStock ? 'true' : 'false',
      });
      setSuccess('Pengaturan outlet berhasil disimpan dan dicatat ke audit log.');
      onOutletUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan.');
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifyDb() {
    setVerifying(true);
    setError(null);
    try {
      const res = await api.verifyDatabaseBackup();
      setVerifyResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memverifikasi integritas database.');
    } finally {
      setVerifying(false);
    }
  }

  async function handleDownloadBackup() {
    setDownloading(true);
    setError(null);
    setSuccess(null);
    try {
      const { blob, filename } = await api.downloadBackupBlob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setSuccess(`File backup ${filename} berhasil dibuat dan diunduh.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengunduh backup database.');
    } finally {
      setDownloading(false);
    }
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    setError(null);
  }

  async function handleConfirmRestore() {
    if (!selectedFile) return;
    setRestoring(true);
    setError(null);
    setSuccess(null);
    try {
      const buffer = await selectedFile.arrayBuffer();
      const fileBase64 = arrayBufferToBase64(buffer);
      const res = await api.restoreDatabaseBackup({
        fileBase64,
        fileName: selectedFile.name,
      });
      setConfirmRestoreOpen(false);
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setSuccess(
        `${res.message} (${res.restoredUsers} pengguna, ${res.restoredProducts ?? 0} produk, ${
          res.restoredIngredients ?? 0
        } bahan, ${res.restoredSales ?? 0} penjualan, ${res.restoredPurchases ?? 0} PO, ${
          res.restoredJournalEntries ?? 0
        } jurnal, ${res.restoredHppSnapshots ?? 0} snapshot HPP, ${res.restoredAuditLogs} log${
          res.doubleEntryOk === false ? ' · PERINGATAN: jurnal tidak seimbang terdeteksi!' : ''
        }${res.preRestoreBackupFile ? ` · snapshot pengaman: ${res.preRestoreBackupFile}` : ''}).`,
      );
      onDatabaseRestored(res.sessionStillValid);
      if (res.sessionStillValid) {
        await fetchSettings();
      }
    } catch (err) {
      setConfirmRestoreOpen(false);
      setError(err instanceof Error ? err.message : 'Gagal memulihkan database.');
    } finally {
      setRestoring(false);
    }
  }

  if (loading) {
    return (
      <GlassPanel className="p-6">
        <SkeletonRows rows={5} />
      </GlassPanel>
    );
  }

  const taxZeroWarning = taxEnabled && (!Number.isFinite(Number(taxRate)) || Number(taxRate) <= 0);
  const serviceZeroWarning =
    serviceEnabled && (!Number.isFinite(Number(serviceRate)) || Number(serviceRate) <= 0);

  return (
    <div className="space-y-6">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Pengaturan Outlet, Struk &amp; Backup</h1>
            <p className="mt-1 text-sm text-slate-600">
              Konfigurasi aturan transaksi outlet, desain cetak struk &amp; printer Bluetooth, serta backup database lokal.
            </p>
          </div>
          <div
            className="glass-segmented inline-flex shrink-0 self-start sm:self-center"
            role="tablist"
            aria-label="Bagian pengaturan"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'outlet'}
              data-active={activeTab === 'outlet' ? 'true' : 'false'}
              onClick={() => setActiveTab('outlet')}
              className="glass-segmented-item inline-flex min-h-[38px] items-center gap-1.5 px-3.5 text-xs font-semibold whitespace-nowrap"
            >
              <Database className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Outlet &amp; Backup</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'receipt'}
              data-active={activeTab === 'receipt' ? 'true' : 'false'}
              onClick={() => setActiveTab('receipt')}
              className="glass-segmented-item inline-flex min-h-[38px] items-center gap-1.5 px-3.5 text-xs font-semibold whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Cetak Struk &amp; Bluetooth</span>
            </button>
          </div>
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}

      {activeTab === 'receipt' ? (
        <ReceiptSettingsTab
          outletName={outletName}
          initialTemplate={receiptTemplate}
          onSaved={(next) => {
            setReceiptTemplate(next);
            onOutletUpdated();
          }}
        />
      ) : (
      <div className="grid gap-6 lg:grid-cols-12">
        <GlassPanel className="p-6 lg:col-span-7">
          <h2 className="text-base font-semibold text-slate-900">Konfigurasi Operasional Outlet</h2>
          <form onSubmit={handleSaveSettings} className="mt-4 space-y-4">
            <div>
              <label htmlFor="setting-outlet" className="block text-sm font-medium text-slate-800">
                Nama Outlet
              </label>
              <input
                id="setting-outlet"
                type="text"
                required
                value={outletName}
                onChange={(e) => setOutletName(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm"
              />
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200/80 bg-white/80 p-4">
                <div className="flex items-center justify-between">
                  <label htmlFor="setting-tax-toggle" className="text-sm font-medium text-slate-800">
                    Aktifkan Pajak (PB1/PPN)
                  </label>
                  <input
                    id="setting-tax-toggle"
                    type="checkbox"
                    checked={taxEnabled}
                    onChange={(e) => setTaxEnabled(e.target.checked)}
                    className="h-4 w-4 accent-teal-700"
                  />
                </div>
                <label htmlFor="setting-tax-rate" className="mt-3 block text-xs text-slate-500">
                  Tarif Pajak (%)
                </label>
                <input
                  id="setting-tax-rate"
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  value={taxRate}
                  onChange={(e) => setTaxRate(e.target.value)}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                />
                {taxZeroWarning && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Pajak diaktifkan tetapi tarif masih 0%. Isi persentase pajak bila berlaku.</span>
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-white/80 p-4">
                <div className="flex items-center justify-between">
                  <label htmlFor="setting-svc-toggle" className="text-sm font-medium text-slate-800">
                    Aktifkan Service Charge
                  </label>
                  <input
                    id="setting-svc-toggle"
                    type="checkbox"
                    checked={serviceEnabled}
                    onChange={(e) => setServiceEnabled(e.target.checked)}
                    className="h-4 w-4 accent-teal-700"
                  />
                </div>
                <label htmlFor="setting-svc-rate" className="mt-3 block text-xs text-slate-500">
                  Tarif Service Charge (%)
                </label>
                <input
                  id="setting-svc-rate"
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  value={serviceRate}
                  onChange={(e) => setServiceRate(e.target.value)}
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-200 px-3 font-mono text-sm tabular-nums"
                />
                {serviceZeroWarning && (
                  <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Service charge aktif dengan tarif 0%. Isi tarif bila ingin memungut biaya ini.</span>
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-white/80 p-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <label htmlFor="setting-allow-negative-stock" className="text-sm font-medium text-slate-800">
                    Izinkan Stok Negatif di POS (Mode Darurat / Peringatan)
                  </label>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Standar PRD memblokir checkout jika stok bahan baku tidak mencukupi. Aktifkan opsi ini hanya
                    saat kondisi darurat agar transaksi tetap berjalan sambil mencatat stok negatif untuk
                    rekonsiliasi opname.
                  </p>
                </div>
                <input
                  id="setting-allow-negative-stock"
                  type="checkbox"
                  checked={allowNegativeStock}
                  onChange={(e) => setAllowNegativeStock(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-teal-700"
                />
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 bg-slate-50/90 p-4 text-xs text-slate-600 space-y-1.5">
              <p className="font-semibold text-slate-800">Aturan Bisnis Terkunci (Baseline PRD)</p>
              <p>Metode Penilaian Persediaan &amp; HPP: Weighted Average (Rata-rata Tertimbang)</p>
            </div>

            <div className="pt-1">
              <button
                type="submit"
                disabled={saving}
                className="min-h-[42px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {saving ? 'Menyimpan...' : 'Simpan Pengaturan'}
              </button>
            </div>
          </form>
        </GlassPanel>

        <GlassPanel className="p-6 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-teal-700" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">Backup, Restore &amp; Integritas</h2>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
            Unduh salinan konsisten database relasional SQLite, uji integritas struktural (
            <code className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[11px] text-slate-800">
              PRAGMA integrity_check
            </code>
            ), atau pulihkan database dari file cadangan yang terverifikasi.
          </p>

          <div className="mt-5 space-y-3">
            <button
              type="button"
              onClick={handleDownloadBackup}
              disabled={downloading}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              <span>{downloading ? 'Menyiapkan Backup...' : 'Unduh File Backup (.db)'}</span>
            </button>

            <button
              type="button"
              onClick={handleVerifyDb}
              disabled={verifying}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <span>{verifying ? 'Memeriksa...' : 'Uji Integritas Database'}</span>
            </button>
          </div>

          <div className="mt-5 border-t border-slate-200/80 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">Pulihkan Database (Restore)</h3>
            <p className="mt-1 text-xs text-slate-600">
              Sistem memvalidasi header SQLite, integritas tabel, dan keberadaan Owner aktif sebelum memulihkan.
              Snapshot pengaman otomatis disimpan ke folder backup.
            </p>

            <div className="mt-3 space-y-2.5">
              <label htmlFor="restore-db-file" className="block text-xs font-medium text-slate-700">
                Pilih File Backup (.db)
              </label>
              <input
                ref={fileInputRef}
                id="restore-db-file"
                type="file"
                accept=".db,.sqlite,.sqlite3"
                onChange={handleFileChange}
                className="block w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-700 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-slate-700 hover:file:bg-slate-200"
              />
              {selectedFile && (
                <p className="font-mono text-xs text-slate-600 tabular-nums">
                  Terpilih: {selectedFile.name} ({Math.ceil(selectedFile.size / 1024)} KB)
                </p>
              )}
              <button
                type="button"
                disabled={!selectedFile || restoring}
                onClick={() => setConfirmRestoreOpen(true)}
                className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-45"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>{restoring ? 'Memulihkan Database...' : 'Pulihkan dari File Backup'}</span>
              </button>
            </div>
          </div>

          {verifyResult && (
            <div className="mt-5 rounded-xl border border-slate-200 bg-white/85 p-4 text-xs">
              <div className="flex items-center gap-2 font-semibold text-slate-900">
                {verifyResult.ok ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-red-600" aria-hidden="true" />
                )}
                <span>Status Integritas: {verifyResult.ok ? 'Sehat (OK)' : verifyResult.details}</span>
              </div>
              <p className="mt-1.5 font-mono text-slate-600 tabular-nums">
                Pengguna: {verifyResult.stats.users} · Role: {verifyResult.stats.roles} · Log:{' '}
                {verifyResult.stats.auditLogs}
              </p>
              {typeof verifyResult.stats.products === 'number' && (
                <p className="mt-1 font-mono text-slate-600 tabular-nums">
                  Produk: {verifyResult.stats.products} · Bahan: {verifyResult.stats.ingredients ?? 0} ·
                  Penjualan: {verifyResult.stats.sales ?? 0} · PO: {verifyResult.stats.purchases ?? 0}
                </p>
              )}
              {typeof verifyResult.stats.journalEntries === 'number' && (
                <p className="mt-1 font-mono text-slate-600 tabular-nums">
                  CoA: {verifyResult.stats.accounts ?? 0} · Kas/Bank: {verifyResult.stats.cashAccounts ?? 0} ·
                  Jurnal: {verifyResult.stats.journalEntries} · Snapshot HPP: {verifyResult.stats.hppSnapshots ?? 0}
                </p>
              )}
              {verifyResult.stats.doubleEntryDetails && (
                <p
                  className={`mt-1 font-medium ${
                    verifyResult.stats.doubleEntryOk === false ? 'text-red-700' : 'text-emerald-700'
                  }`}
                >
                  {verifyResult.stats.doubleEntryDetails}
                </p>
              )}
              <p className="mt-1 text-slate-500">
                Diperiksa pada {new Date(verifyResult.checkedAt).toLocaleString('id-ID')}
              </p>
            </div>
          )}
        </GlassPanel>
      </div>
      )}

      <ConfirmModal
        open={confirmRestoreOpen}
        title="Pulihkan Database dari File Backup?"
        description={`Data operasional saat ini akan digantikan oleh "${
          selectedFile?.name ?? 'file backup'
        }". Sistem otomatis menyimpan snapshot pengaman sebelum memulihkan database.`}
        confirmLabel="Ya, Pulihkan Database"
        danger
        busy={restoring}
        onConfirm={handleConfirmRestore}
        onCancel={() => setConfirmRestoreOpen(false)}
      />
    </div>
  );
}
