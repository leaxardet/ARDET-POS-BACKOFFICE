import { useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  CheckCircle2,
  ImagePlus,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  Wifi,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  createSampleSaleForPreview,
  encodeReceiptEscPos,
  getReceiptColumnWidth,
  serializeReceiptTemplate,
  type ReceiptTemplateConfig,
} from '../../lib/receipt.ts';
import { processReceiptLogoFile, rasterizeLogoForThermal } from '../../lib/receiptLogo.ts';
import { useBluetoothPrinter } from '../../lib/useBluetoothPrinter.ts';
import { ErrorBanner, GlassPanel, SuccessBanner } from '../LiquidGlass.tsx';
import { ThermalReceiptView } from '../pos/ThermalReceiptView.tsx';

function ToggleRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start justify-between gap-3 rounded-[14px] border border-slate-900/[0.06] bg-white/75 px-3.5 py-2.5 transition-colors hover:bg-white/95"
    >
      <div className="min-w-0">
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {hint && <span className="mt-0.5 block text-xs text-slate-500">{hint}</span>}
      </div>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-teal-700"
      />
    </label>
  );
}

export function ReceiptSettingsTab({
  outletName,
  initialTemplate,
  onSaved,
}: {
  outletName: string;
  initialTemplate: ReceiptTemplateConfig;
  onSaved: (next: ReceiptTemplateConfig) => void;
}) {
  const [template, setTemplate] = useState<ReceiptTemplateConfig>(initialTemplate);
  const [saving, setSaving] = useState(false);
  const [processingLogo, setProcessingLogo] = useState(false);
  const [testingBt, setTestingBt] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const printer = useBluetoothPrinter();
  const sampleSale = useMemo(() => createSampleSaleForPreview(outletName), [outletName]);
  const colWidth = getReceiptColumnWidth(template.paperWidth);

  function updateField<K extends keyof ReceiptTemplateConfig>(key: K, value: ReceiptTemplateConfig[K]) {
    setTemplate((prev) => ({ ...prev, [key]: value }));
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(null);
    try {
      await api.updateSettings(serializeReceiptTemplate(template));
      setSuccess('Template cetak struk berhasil disimpan dan otomatis digunakan di POS.');
      onSaved(template);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan template cetak struk.');
    } finally {
      setSaving(false);
    }
  }

  function handleResetDefault() {
    setTemplate(DEFAULT_RECEIPT_TEMPLATE);
    setSuccess('Form dikembalikan ke template standar. Klik "Simpan Template" untuk menyimpan perubahan.');
    setError(null);
  }

  async function handleConnectPrinter() {
    setError(null);
    setSuccess(null);
    const ok = await printer.connect();
    if (ok) {
      setSuccess('Printer Bluetooth berhasil terhubung dan siap mencetak struk langsung.');
    }
  }

  async function handleLogoChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessingLogo(true);
    setError(null);
    setSuccess(null);
    try {
      const dataUrl = await processReceiptLogoFile(file);
      setTemplate((prev) => ({ ...prev, logoDataUrl: dataUrl, showLogo: true }));
      setSuccess('Logo berhasil dimuat ke pratinjau. Klik "Simpan Template Struk" untuk menyimpan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memproses file logo.');
    } finally {
      setProcessingLogo(false);
      if (logoInputRef.current) {
        logoInputRef.current.value = '';
      }
    }
  }

  function handleRemoveLogo() {
    setTemplate((prev) => ({ ...prev, logoDataUrl: '' }));
    if (logoInputRef.current) {
      logoInputRef.current.value = '';
    }
  }

  async function handleTestBluetoothPrint() {
    setTestingBt(true);
    setError(null);
    setSuccess(null);
    try {
      const logoRaster =
        template.showLogo && template.logoDataUrl
          ? await rasterizeLogoForThermal(template.logoDataUrl, template.paperWidth).catch(() => null)
          : null;
      const payload = encodeReceiptEscPos(sampleSale, outletName, template, {
        isTestPrint: true,
        copies: 1,
        logoRaster,
      });
      await printer.printBytes(payload);
      setSuccess(
        `Struk tes (${template.paperWidth}mm / ${colWidth} kolom) berhasil dikirim ke printer Bluetooth.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim tes cetak ke printer Bluetooth.');
    } finally {
      setTestingBt(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
      {printer.errorMessage && printer.status === 'error' && !error && (
        <ErrorBanner message={printer.errorMessage} onDismiss={() => printer.disconnect()} />
      )}

      {/* Bluetooth Printer Control Panel */}
      <GlassPanel className="p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-3.5">
            <div
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[16px] border ${
                printer.status === 'connected' || printer.status === 'printing'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : printer.status === 'unsupported'
                    ? 'border-amber-200 bg-amber-50 text-amber-700'
                    : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              {printer.status === 'connected' || printer.status === 'printing' ? (
                <BluetoothConnected className="h-5 w-5" aria-hidden="true" />
              ) : printer.status === 'unsupported' ? (
                <BluetoothOff className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Bluetooth className="h-5 w-5" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900">Printer Thermal Bluetooth (ESC/POS)</h2>
              <p className="mt-0.5 text-sm text-slate-600">
                {printer.status === 'connected'
                  ? `Terhubung ke "${printer.deviceName}". Struk dari POS bisa langsung dicetak tanpa dialog print.`
                  : printer.status === 'printing'
                    ? `Sedang mengirim data cetak ke "${printer.deviceName}"...`
                    : printer.status === 'connecting'
                      ? 'Menunggu Anda memilih perangkat printer Bluetooth...'
                      : printer.status === 'unsupported'
                        ? 'Browser ini belum mendukung Web Bluetooth. Gunakan Chrome / Edge / Opera melalui HTTPS atau localhost, atau gunakan tombol Cetak Browser.'
                        : printer.lastSavedDeviceName
                          ? `Terakhir digunakan: "${printer.lastSavedDeviceName}". Klik hubungkan untuk menyambungkan ulang sesi ini.`
                          : 'Hubungkan printer thermal Bluetooth 58mm atau 80mm untuk mencetak struk langsung dari aplikasi.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {printer.status === 'connected' || printer.status === 'printing' ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleTestBluetoothPrint()}
                  disabled={testingBt || printer.status === 'printing'}
                  className="glass-btn-primary inline-flex min-h-[40px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>{testingBt ? 'Mencetak Tes...' : 'Cetak Tes Bluetooth'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => printer.disconnect()}
                  className="glass-btn-secondary inline-flex min-h-[40px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-medium"
                >
                  <BluetoothOff className="h-4 w-4" aria-hidden="true" />
                  <span>Putuskan</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!printer.supported || printer.status === 'connecting'}
                  onClick={() => void handleConnectPrinter()}
                  className={`inline-flex min-h-[40px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm font-semibold disabled:opacity-55 ${
                    printer.supported ? 'glass-btn-primary' : 'glass-btn-secondary'
                  }`}
                >
                  <Bluetooth className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {printer.status === 'connecting' ? 'Menghubungkan...' : 'Hubungkan Printer Bluetooth'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className={`inline-flex min-h-[40px] items-center gap-2 rounded-[14px] px-4 py-2 text-sm ${
                    printer.supported ? 'glass-btn-secondary font-medium' : 'glass-btn-primary font-semibold'
                  }`}
                >
                  <Printer className="h-4 w-4" aria-hidden="true" />
                  <span>Tes Cetak Browser</span>
                </button>
              </>
            )}
          </div>
        </div>
      </GlassPanel>

      {/* Editor + Live Preview */}
      <div className="grid gap-6 lg:grid-cols-12 items-start">
        <GlassPanel className="p-5 sm:p-6 lg:col-span-7">
          <div className="flex items-start justify-between gap-3 border-b border-slate-900/[0.06] pb-4">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-slate-900">Editor Desain &amp; Konten Struk</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Perubahan langsung terlihat pada pratinjau di samping. Simpan agar diterapkan ke seluruh kasir POS.
              </p>
            </div>
            <button
              type="button"
              onClick={handleResetDefault}
              className="glass-btn-secondary inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-[12px] px-3 py-1.5 text-xs font-medium whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Standar</span>
            </button>
          </div>

          <form onSubmit={handleSave} className="mt-5 space-y-6">
            {/* Paper & Hardware Settings */}
            <div className="space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Ukuran Kertas &amp; Printer
              </p>
              <div className="flex flex-wrap items-center gap-4">
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-slate-700">Lebar Kertas Thermal</span>
                  <div className="glass-segmented inline-flex" role="group" aria-label="Pilih lebar kertas struk">
                    {(['58', '80'] as const).map((w) => (
                      <button
                        key={w}
                        type="button"
                        data-active={template.paperWidth === w ? 'true' : 'false'}
                        onClick={() => updateField('paperWidth', w)}
                        className="glass-segmented-item min-h-[36px] px-4 text-xs font-semibold"
                      >
                        {w} mm ({w === '80' ? '48' : '32'} kol)
                      </button>
                    ))}
                  </div>
                </div>

                <div className="w-28">
                  <label htmlFor="receipt-copies" className="mb-1.5 block text-xs font-medium text-slate-700">
                    Salinan Default
                  </label>
                  <select
                    id="receipt-copies"
                    value={template.copies}
                    onChange={(e) => updateField('copies', Number(e.target.value))}
                    className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm font-mono tabular-nums"
                  >
                    <option value={1}>1 lembar</option>
                    <option value={2}>2 lembar</option>
                    <option value={3}>3 lembar</option>
                  </select>
                </div>

                <div className="w-28">
                  <label htmlFor="receipt-feed-lines" className="mb-1.5 block text-xs font-medium text-slate-700">
                    Spasi Akhir
                  </label>
                  <select
                    id="receipt-feed-lines"
                    value={template.feedLines}
                    onChange={(e) => updateField('feedLines', Number(e.target.value))}
                    className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm font-mono tabular-nums"
                  >
                    {[0, 1, 2, 3, 4, 5, 6, 8].map((n) => (
                      <option key={n} value={n}>
                        {n} baris
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <ToggleRow
                id="receipt-auto-cut"
                label="Potong Kertas Otomatis (Auto-Cut)"
                hint="Kirim perintah potong kertas ESC/POS di akhir struk (khusus printer yang mendukung pisau pemotong)."
                checked={template.autoCut}
                onChange={(v) => updateField('autoCut', v)}
              />
            </div>

            {/* Header Content */}
            <div className="space-y-3 border-t border-slate-900/[0.06] pt-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Header &amp; Logo Struk</p>

              {/* Logo Upload Card */}
              <div className="rounded-[16px] border border-slate-900/[0.07] bg-white/80 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-14 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 p-1">
                      {template.logoDataUrl ? (
                        <img
                          src={template.logoDataUrl}
                          alt="Pratinjau logo struk"
                          className="max-h-full max-w-full object-contain grayscale contrast-125"
                        />
                      ) : (
                        <ImagePlus className="h-5 w-5 text-slate-400" aria-hidden="true" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800">Logo Atas Struk</p>
                      <p className="text-xs text-slate-500">
                        PNG / JPG / WebP. Otomatis disesuaikan hitam-putih agar tajam di printer thermal.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <input
                      ref={logoInputRef}
                      id="receipt-logo-file"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => void handleLogoChange(e)}
                      className="sr-only"
                    />
                    <label
                      htmlFor="receipt-logo-file"
                      className="glass-btn-secondary inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-[12px] px-3 py-1.5 text-xs font-semibold"
                    >
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{processingLogo ? 'Memproses...' : template.logoDataUrl ? 'Ganti Logo' : 'Unggah Logo'}</span>
                    </label>
                    {template.logoDataUrl && (
                      <button
                        type="button"
                        onClick={handleRemoveLogo}
                        aria-label="Hapus logo struk"
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-[12px] border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Hapus</span>
                      </button>
                    )}
                  </div>
                </div>
                {template.logoDataUrl && (
                  <ToggleRow
                    id="receipt-show-logo"
                    label="Tampilkan Logo di Atas Struk"
                    checked={template.showLogo}
                    onChange={(v) => updateField('showLogo', v)}
                  />
                )}
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="receipt-title" className="block text-xs font-medium text-slate-700">
                    Nama Toko di Struk
                  </label>
                  <input
                    id="receipt-title"
                    type="text"
                    maxLength={80}
                    value={template.titleText}
                    onChange={(e) => updateField('titleText', e.target.value)}
                    placeholder={`Default: ${outletName}`}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="receipt-tagline" className="block text-xs font-medium text-slate-700">
                    Tagline / Subjudul
                  </label>
                  <input
                    id="receipt-tagline"
                    type="text"
                    maxLength={120}
                    value={template.tagline}
                    onChange={(e) => updateField('tagline', e.target.value)}
                    placeholder="Contoh: Coffee & Eatery"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="receipt-address" className="block text-xs font-medium text-slate-700">
                  Alamat Outlet
                </label>
                <textarea
                  id="receipt-address"
                  rows={2}
                  maxLength={240}
                  value={template.address}
                  onChange={(e) => updateField('address', e.target.value)}
                  placeholder="Contoh: Jl. Senopati No. 12, Jakarta Selatan"
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="receipt-phone" className="block text-xs font-medium text-slate-700">
                    Telepon / WhatsApp
                  </label>
                  <input
                    id="receipt-phone"
                    type="text"
                    maxLength={48}
                    value={template.phone}
                    onChange={(e) => updateField('phone', e.target.value)}
                    placeholder="0812-3456-7890"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="receipt-header-note" className="block text-xs font-medium text-slate-700">
                    Catatan Atas (Opsional)
                  </label>
                  <input
                    id="receipt-header-note"
                    type="text"
                    maxLength={160}
                    value={template.headerNote}
                    onChange={(e) => updateField('headerNote', e.target.value)}
                    placeholder="Misal: Buka setiap hari 08.00 - 22.00"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
              </div>
            </div>

            {/* Visibility Toggles */}
            <div className="space-y-3 border-t border-slate-900/[0.06] pt-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Elemen yang Ditampilkan
              </p>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <ToggleRow
                  id="receipt-show-address"
                  label="Tampilkan Alamat"
                  checked={template.showAddress}
                  onChange={(v) => updateField('showAddress', v)}
                />
                <ToggleRow
                  id="receipt-show-phone"
                  label="Tampilkan Telepon"
                  checked={template.showPhone}
                  onChange={(v) => updateField('showPhone', v)}
                />
                <ToggleRow
                  id="receipt-show-customer"
                  label="Tampilkan Nama Customer"
                  checked={template.showCustomer}
                  onChange={(v) => updateField('showCustomer', v)}
                />
                <ToggleRow
                  id="receipt-show-cashier"
                  label="Tampilkan Nama Kasir"
                  checked={template.showCashier}
                  onChange={(v) => updateField('showCashier', v)}
                />
                <ToggleRow
                  id="receipt-show-shift"
                  label="Tampilkan Kode Shift"
                  checked={template.showShiftCode}
                  onChange={(v) => updateField('showShiftCode', v)}
                />
                <ToggleRow
                  id="receipt-show-sku"
                  label="Tampilkan SKU Produk"
                  checked={template.showSku}
                  onChange={(v) => updateField('showSku', v)}
                />
                <ToggleRow
                  id="receipt-show-item-notes"
                  label="Catatan per Item"
                  checked={template.showItemNotes}
                  onChange={(v) => updateField('showItemNotes', v)}
                />
                <ToggleRow
                  id="receipt-show-order-notes"
                  label="Catatan Pesanan"
                  checked={template.showOrderNotes}
                  onChange={(v) => updateField('showOrderNotes', v)}
                />
                <ToggleRow
                  id="receipt-show-ref"
                  label="Referensi QRIS / EDC"
                  checked={template.showPaymentRef}
                  onChange={(v) => updateField('showPaymentRef', v)}
                />
              </div>
            </div>

            {/* Footer Content */}
            <div className="space-y-3 border-t border-slate-900/[0.06] pt-5">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Footer Struk</p>
              <ToggleRow
                id="receipt-show-thanks"
                label="Tampilkan Pesan Penutup &amp; Kebijakan"
                checked={template.showThankYou}
                onChange={(v) => updateField('showThankYou', v)}
              />
              <div className="grid gap-3.5 sm:grid-cols-2">
                <div>
                  <label htmlFor="receipt-footer-title" className="block text-xs font-medium text-slate-700">
                    Pesan Terima Kasih
                  </label>
                  <input
                    id="receipt-footer-title"
                    type="text"
                    maxLength={120}
                    value={template.footerTitle}
                    onChange={(e) => updateField('footerTitle', e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="receipt-social" className="block text-xs font-medium text-slate-700">
                    Sosial Media / Website
                  </label>
                  <input
                    id="receipt-social"
                    type="text"
                    maxLength={120}
                    value={template.socialText}
                    onChange={(e) => updateField('socialText', e.target.value)}
                    placeholder="IG: @gavii.coffee"
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 px-3 text-sm"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="receipt-footer-note" className="block text-xs font-medium text-slate-700">
                  Catatan Kebijakan / Info Tambahan
                </label>
                <textarea
                  id="receipt-footer-note"
                  rows={2}
                  maxLength={240}
                  value={template.footerNote}
                  onChange={(e) => updateField('footerNote', e.target.value)}
                  className="mt-1 w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <ToggleRow
                  id="receipt-show-social"
                  label="Tampilkan Sosial Media"
                  checked={template.showSocial}
                  onChange={(v) => updateField('showSocial', v)}
                />
                <ToggleRow
                  id="receipt-show-wifi"
                  label="Tampilkan Info WiFi"
                  checked={template.showWifi}
                  onChange={(v) => updateField('showWifi', v)}
                />
              </div>

              {template.showWifi && (
                <div className="rounded-[16px] border border-teal-700/15 bg-teal-50/45 p-3.5 space-y-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-900">
                    <Wifi className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                    <span>WiFi &amp; Password WiFi di Footer Struk</span>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="receipt-wifi-name" className="block text-xs font-medium text-slate-700">
                        Nama WiFi (SSID)
                      </label>
                      <input
                        id="receipt-wifi-name"
                        type="text"
                        maxLength={64}
                        value={template.wifiName}
                        onChange={(e) => updateField('wifiName', e.target.value)}
                        placeholder="Contoh: Gavii_Guest"
                        className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm"
                      />
                    </div>
                    <div>
                      <label htmlFor="receipt-wifi-password" className="block text-xs font-medium text-slate-700">
                        Password WiFi
                      </label>
                      <input
                        id="receipt-wifi-password"
                        type="text"
                        maxLength={64}
                        value={template.wifiPassword}
                        onChange={(e) => updateField('wifiPassword', e.target.value)}
                        placeholder="Contoh: kopi2026"
                        className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 font-mono text-sm"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-slate-900/[0.06] pt-4">
              <button
                type="submit"
                disabled={saving}
                className="glass-btn-primary inline-flex min-h-[44px] items-center gap-2 rounded-[14px] px-5 py-2 text-sm font-semibold disabled:opacity-50"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? 'Menyimpan...' : 'Simpan Template Struk'}</span>
              </button>
              <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                <CheckCircle2 className="h-3.5 w-3.5 text-teal-600" aria-hidden="true" />
                <span>Format cetak otomatis sinkron antara Bluetooth &amp; Browser</span>
              </span>
            </div>
          </form>
        </GlassPanel>

        {/* Sticky Live Preview */}
        <GlassPanel className="p-5 sm:p-6 lg:col-span-5 lg:sticky lg:top-24">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-900/[0.06]">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Pratinjau Struk ({template.paperWidth}mm)</h2>
              <p className="text-xs text-slate-500">Simulasi contoh transaksi · {colWidth} karakter per baris</p>
            </div>
          </div>

          <div className="mt-5 rounded-[18px] bg-slate-200/45 p-4 sm:p-5">
            <ThermalReceiptView
              id="thermal-receipt-print-area"
              sale={sampleSale}
              outletName={outletName}
              template={template}
            />
          </div>

          <p className="mt-4 text-center text-[11px] leading-relaxed text-slate-500">
            Catatan: Untuk hasil terbaik, aktifkan Bluetooth pada perangkat lalu gunakan Chrome / Edge / Opera.
            Pada perangkat yang belum mendukung Web Bluetooth (seperti Safari iOS), tombol{' '}
            <strong className="text-slate-700">Cetak Browser</strong> tetap dapat digunakan melalui AirPrint / dialog cetak sistem.
          </p>
        </GlassPanel>
      </div>
    </div>
  );
}
