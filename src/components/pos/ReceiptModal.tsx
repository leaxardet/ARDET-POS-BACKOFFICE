import { useState } from 'react';
import { Bluetooth, BluetoothConnected, Printer, X } from 'lucide-react';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  encodeReceiptEscPos,
  type ReceiptTemplateConfig,
} from '../../lib/receipt.ts';
import { rasterizeLogoForThermal } from '../../lib/receiptLogo.ts';
import { useBluetoothPrinter } from '../../lib/useBluetoothPrinter.ts';
import type { SaleTransactionItem } from '../../types/coreOps.ts';
import { ErrorBanner, SuccessBanner } from '../LiquidGlass.tsx';
import { ThermalReceiptView } from './ThermalReceiptView.tsx';

export function ReceiptModal({
  sale,
  outletName,
  receiptTemplate,
  onClose,
}: {
  sale: SaleTransactionItem | null;
  outletName: string;
  receiptTemplate?: ReceiptTemplateConfig;
  onClose: () => void;
}) {
  const printer = useBluetoothPrinter();
  const [printingBt, setPrintingBt] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const [feedbackSuccess, setFeedbackSuccess] = useState<string | null>(null);

  if (!sale) return null;

  const template = receiptTemplate ?? DEFAULT_RECEIPT_TEMPLATE;

  async function handleBluetoothPrint() {
    if (!sale) return;
    setPrintingBt(true);
    setFeedbackError(null);
    setFeedbackSuccess(null);
    try {
      const logoRaster =
        template.showLogo && template.logoDataUrl
          ? await rasterizeLogoForThermal(template.logoDataUrl, template.paperWidth).catch(() => null)
          : null;
      const payload = encodeReceiptEscPos(sale, outletName, template, { logoRaster });
      await printer.printBytes(payload);
      setFeedbackSuccess(
        `Struk ${sale.receiptNumber} berhasil dikirim ke printer Bluetooth${
          printer.deviceName ? ` (${printer.deviceName})` : ''
        }.`,
      );
    } catch (err) {
      setFeedbackError(
        err instanceof Error
          ? err.message
          : 'Gagal mencetak ke printer Bluetooth. Pastikan printer menyala atau gunakan Cetak Browser.',
      );
    } finally {
      setPrintingBt(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 backdrop-blur-[6px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="receipt-modal-title"
    >
      <div className="glass-panel-solid flex w-full max-w-md max-h-[90vh] flex-col overflow-hidden rounded-[26px]">
        {/* Fixed Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-900/[0.07] px-5 pt-5 pb-3.5 sm:px-6 print:hidden">
          <div className="min-w-0">
            <h2 id="receipt-modal-title" className="text-base font-bold text-slate-900 truncate">
              Struk · {sale.receiptNumber}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {printer.status === 'connected'
                ? `Bluetooth siap: ${printer.deviceName}`
                : printer.supported
                  ? `Kertas ${template.paperWidth}mm · Bluetooth belum terhubung`
                  : `Kertas ${template.paperWidth}mm · Mode Cetak Browser`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup pratinjau struk"
            className="glass-btn-secondary rounded-xl p-1.5 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Receipt Area */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6 print:overflow-visible print:p-0">
          {(feedbackError || feedbackSuccess) && (
            <div className="mb-3 space-y-2.5 print:hidden">
              {feedbackError && (
                <ErrorBanner message={feedbackError} onDismiss={() => setFeedbackError(null)} />
              )}
              {feedbackSuccess && (
                <SuccessBanner message={feedbackSuccess} onDismiss={() => setFeedbackSuccess(null)} />
              )}
            </div>
          )}

          <div className="rounded-[20px] bg-slate-200/45 p-4 print:bg-transparent print:p-0">
            <ThermalReceiptView
              id="thermal-receipt-print-area"
              sale={sale}
              outletName={outletName}
              template={template}
            />
          </div>
        </div>

        {/* Pinned Action Footer */}
        <div className="shrink-0 border-t border-slate-900/[0.07] bg-white/75 px-5 py-4 sm:px-6 print:hidden">
          <div className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              disabled={!printer.supported || printingBt || printer.status === 'printing'}
              onClick={() => void handleBluetoothPrint()}
              className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-[14px] px-4 py-2 text-sm font-semibold disabled:opacity-50 ${
                printer.supported ? 'glass-btn-primary' : 'glass-btn-secondary'
              }`}
            >
              {printer.status === 'connected' || printer.status === 'printing' ? (
                <BluetoothConnected className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Bluetooth className="h-4 w-4" aria-hidden="true" />
              )}
              <span>
                {printingBt || printer.status === 'printing'
                  ? 'Mencetak...'
                  : printer.status === 'connected'
                    ? 'Cetak Bluetooth'
                    : 'Hubungkan & Cetak BT'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className={`inline-flex min-h-[44px] items-center justify-center gap-2 rounded-[14px] px-4 py-2 text-sm ${
                printer.supported ? 'glass-btn-secondary font-medium' : 'glass-btn-primary font-semibold flex-1'
              }`}
            >
              <Printer className="h-4 w-4" aria-hidden="true" />
              <span>Cetak Browser</span>
            </button>
          </div>

          {!printer.supported && (
            <p className="mt-2.5 text-center text-[11px] leading-snug text-slate-500">
              Web Bluetooth tersedia di Chrome / Edge (HTTPS atau localhost).
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
