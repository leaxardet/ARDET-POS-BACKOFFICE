import type { CSSProperties } from 'react';
import { formatIdr } from '../../lib/masterData.ts';
import {
  PAYMENT_METHOD_LABEL,
  getReceiptTitle,
  getWifiFooterLines,
  type ReceiptTemplateConfig,
} from '../../lib/receipt.ts';
import type { SaleTransactionItem } from '../../types/coreOps.ts';

export function ThermalReceiptView({
  sale,
  outletName,
  template,
  id,
}: {
  sale: SaleTransactionItem;
  outletName: string;
  template: ReceiptTemplateConfig;
  id?: string;
}) {
  const title = getReceiptTitle(template, outletName);
  const payment = sale.payments[0];
  const isWide = template.paperWidth === '80';
  const customerName = sale.customerName?.trim() ?? '';
  const wifiLines = getWifiFooterLines(template);
  const showLogoImg = template.showLogo && template.logoDataUrl.trim().length > 0;

  const paperStyle = {
    '--receipt-paper-width': isWide ? '80mm' : '58mm',
  } as CSSProperties;

  const hasFooter =
    (template.showThankYou && (template.footerTitle.trim() || template.footerNote.trim())) ||
    wifiLines.length > 0 ||
    (template.showSocial && template.socialText.trim());

  return (
    <div
      id={id}
      style={paperStyle}
      className={`mx-auto rounded-xl border border-slate-200/90 bg-white px-4 py-5 font-mono text-slate-900 shadow-[0_8px_24px_-12px_rgba(15,23,42,0.16)] transition-[max-width] duration-150 ${
        isWide ? 'max-w-[340px] text-[12px]' : 'max-w-[264px] text-[11px]'
      }`}
    >
      {/* Header */}
      <div className="border-b border-dashed border-slate-300 pb-3 text-center">
        {showLogoImg && (
          <div className="mb-2 flex justify-center">
            <img
              src={template.logoDataUrl}
              alt={`Logo ${title}`}
              className={`max-h-[68px] w-auto object-contain grayscale contrast-125 ${
                isWide ? 'max-w-[160px]' : 'max-w-[128px]'
              }`}
            />
          </div>
        )}
        <p className={`font-display font-bold tracking-[0.02em] [word-spacing:0.12em] text-slate-950 ${isWide ? 'text-lg' : 'text-base'}`}>
          {title}
        </p>
        {template.tagline.trim() && (
          <p className="mt-0.5 text-[11px] font-medium text-slate-600">{template.tagline}</p>
        )}
        {template.showAddress && template.address.trim() && (
          <p className="mt-1 whitespace-pre-line text-[10px] leading-relaxed text-slate-500">
            {template.address}
          </p>
        )}
        {template.showPhone && template.phone.trim() && (
          <p className="mt-0.5 text-[10px] text-slate-500">Telp: {template.phone}</p>
        )}
        {template.headerNote.trim() && (
          <p className="mt-1.5 whitespace-pre-line text-[10px] italic text-slate-600">
            {template.headerNote}
          </p>
        )}
      </div>

      {/* Meta */}
      <div className="space-y-1 border-b border-dashed border-slate-300 py-2.5 text-[10px] text-slate-700">
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">No Struk</span>
          <span className="font-semibold text-slate-900">{sale.receiptNumber}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">Waktu</span>
          <span className="tabular-nums">{new Date(sale.createdAt).toLocaleString('id-ID')}</span>
        </div>
        {template.showCustomer && customerName && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Customer</span>
            <span className="font-semibold text-slate-900 text-right">{customerName}</span>
          </div>
        )}
        {template.showCashier && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Kasir</span>
            <span>{sale.cashierName}</span>
          </div>
        )}
        {template.showShiftCode && sale.sessionCode && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Shift</span>
            <span>{sale.sessionCode}</span>
          </div>
        )}
        {sale.status !== 'completed' && (
          <p className="pt-1 text-center font-sans text-[11px] font-bold uppercase text-red-700">
            STATUS: {sale.status === 'voided' ? 'VOID / DIBATALKAN' : 'REFUND'}
          </p>
        )}
      </div>

      {/* Items */}
      <div className="space-y-2 border-b border-dashed border-slate-300 py-3">
        {sale.items.map((item) => {
          const unitEffective = item.unitPriceIdr + item.modifierTotalIdr;
          return (
            <div key={item.id} className="space-y-0.5">
              <div className="flex justify-between gap-2 font-semibold text-slate-900">
                <span className="leading-snug">
                  {item.productName}
                  {item.variantName ? ` (${item.variantName})` : ''}
                </span>
                <span className="shrink-0 tabular-nums">{formatIdr(item.lineTotalIdr)}</span>
              </div>
              <div className="flex justify-between gap-2 text-[10px] text-slate-500 tabular-nums">
                <span>
                  {item.quantity} x {formatIdr(unitEffective)}
                </span>
                {template.showSku && <span>{item.productSku}</span>}
              </div>
              {item.modifiers.length > 0 && (
                <p className="pl-2 text-[10px] text-slate-600">
                  + {item.modifiers.map((m) => m.name).join(', ')}
                </p>
              )}
              {template.showItemNotes && item.notes.trim() && (
                <p className="pl-2 text-[10px] italic text-slate-500">Catatan: {item.notes}</p>
              )}
            </div>
          );
        })}
      </div>

      {/* Totals */}
      <div className="space-y-1 border-b border-dashed border-slate-300 py-2.5 tabular-nums">
        <div className="flex justify-between gap-2 text-slate-700">
          <span>Subtotal</span>
          <span>{formatIdr(sale.subtotalIdr)}</span>
        </div>
        {sale.discountIdr > 0 && (
          <div className="flex justify-between gap-2 text-red-700">
            <span>Diskon</span>
            <span>-{formatIdr(sale.discountIdr)}</span>
          </div>
        )}
        {sale.serviceChargeIdr > 0 && (
          <div className="flex justify-between gap-2 text-slate-700">
            <span>Service ({sale.serviceChargeRatePercent}%)</span>
            <span>{formatIdr(sale.serviceChargeIdr)}</span>
          </div>
        )}
        {sale.taxIdr > 0 && (
          <div className="flex justify-between gap-2 text-slate-700">
            <span>Pajak ({sale.taxRatePercent}%)</span>
            <span>{formatIdr(sale.taxIdr)}</span>
          </div>
        )}
        <div className="mt-1 flex justify-between gap-2 border-t border-slate-900 pt-1.5 text-sm font-bold text-slate-950">
          <span>TOTAL</span>
          <span>{formatIdr(sale.totalIdr)}</span>
        </div>
      </div>

      {/* Payment */}
      {payment && (
        <div className="space-y-1 border-b border-dashed border-slate-300 py-2.5 tabular-nums text-slate-700">
          <div className="flex justify-between gap-2">
            <span>Bayar ({PAYMENT_METHOD_LABEL[payment.method]})</span>
            <span>{formatIdr(payment.amountIdr)}</span>
          </div>
          {payment.method === 'cash' && payment.cashReceivedIdr !== null && (
            <>
              <div className="flex justify-between gap-2">
                <span>Tunai Diterima</span>
                <span>{formatIdr(payment.cashReceivedIdr)}</span>
              </div>
              <div className="flex justify-between gap-2 font-bold text-slate-900">
                <span>Kembalian</span>
                <span>{formatIdr(payment.changeIdr)}</span>
              </div>
            </>
          )}
          {template.showPaymentRef && payment.referenceCode.trim() && (
            <div className="flex justify-between gap-2">
              <span>Ref</span>
              <span>{payment.referenceCode}</span>
            </div>
          )}
        </div>
      )}

      {/* Refunds */}
      {sale.refunds.length > 0 && (
        <div className="mt-2.5 rounded-lg border border-red-200 bg-red-50 p-2 font-sans text-[10px] text-red-900">
          {sale.refunds.map((rf) => (
            <div key={rf.id}>
              <p className="font-semibold">
                {rf.refundType === 'void' ? 'Void' : 'Refund'} · {formatIdr(rf.amountIdr)} (
                {PAYMENT_METHOD_LABEL[rf.method]})
              </p>
              <p className="mt-0.5">Alasan: {rf.reason}</p>
              <p className="text-red-700">Otorisasi: {rf.authorizedByName}</p>
            </div>
          ))}
        </div>
      )}

      {/* Order notes */}
      {template.showOrderNotes && sale.notes.trim() && (
        <p className="border-b border-dashed border-slate-300 py-2 text-[10px] text-slate-600">
          Catatan: {sale.notes}
        </p>
      )}

      {/* Footer */}
      {hasFooter && (
        <div className="space-y-1 pt-3 text-center text-[10px] text-slate-600">
          {template.showThankYou && template.footerTitle.trim() && (
            <p className="font-sans text-[11px] font-semibold text-slate-900">{template.footerTitle}</p>
          )}
          {template.showThankYou && template.footerNote.trim() && (
            <p className="whitespace-pre-line leading-relaxed text-slate-500">{template.footerNote}</p>
          )}
          {wifiLines.length > 0 && (
            <div className="mt-1.5 rounded-md border border-dashed border-slate-300 bg-slate-50/70 px-2.5 py-1.5 text-slate-700">
              {wifiLines.map((line) => (
                <p key={line} className={line.startsWith('Password:') ? 'font-bold text-slate-900' : 'font-medium'}>
                  {line}
                </p>
              ))}
            </div>
          )}
          {template.showSocial && template.socialText.trim() && (
            <p className="pt-0.5 text-slate-600">{template.socialText}</p>
          )}
        </div>
      )}
    </div>
  );
}
