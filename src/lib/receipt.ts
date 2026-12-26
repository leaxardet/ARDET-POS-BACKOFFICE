import type { PaymentMethod, SaleTransactionItem } from '../types/coreOps.ts';

export type ReceiptPaperWidth = '58' | '80';

export interface ReceiptTemplateConfig {
  paperWidth: ReceiptPaperWidth;
  logoDataUrl: string;
  showLogo: boolean;
  titleText: string;
  tagline: string;
  address: string;
  phone: string;
  headerNote: string;
  footerTitle: string;
  footerNote: string;
  socialText: string;
  wifiName: string;
  wifiPassword: string;
  wifiInfo: string;
  showAddress: boolean;
  showPhone: boolean;
  showCashier: boolean;
  showCustomer: boolean;
  showShiftCode: boolean;
  showSku: boolean;
  showItemNotes: boolean;
  showOrderNotes: boolean;
  showPaymentRef: boolean;
  showThankYou: boolean;
  showWifi: boolean;
  showSocial: boolean;
  autoCut: boolean;
  feedLines: number;
  copies: number;
}

export interface ThermalRasterImage {
  /** Image width in pixels (will be padded to multiple of 8 when encoded). */
  width: number;
  /** Image height in pixels. */
  height: number;
  /** Packed 1-bit monochrome rows (MSB first, 1 = black dot), length = ceil(width / 8) * height. */
  data: Uint8Array;
}

export const MAX_RECEIPT_LOGO_DATA_URL_LENGTH = 200_000;
const SAFE_LOGO_DATA_URL_REGEX = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export function isValidReceiptLogoDataUrl(value: string): boolean {
  if (!value) return true;
  if (value.length > MAX_RECEIPT_LOGO_DATA_URL_LENGTH) return false;
  return SAFE_LOGO_DATA_URL_REGEX.test(value);
}

export const RECEIPT_SETTING_KEYS = {
  paperWidth: 'receipt_paper_width',
  logoDataUrl: 'receipt_logo_data_url',
  showLogo: 'receipt_show_logo',
  titleText: 'receipt_title_text',
  tagline: 'receipt_tagline',
  address: 'receipt_address',
  phone: 'receipt_phone',
  headerNote: 'receipt_header_note',
  footerTitle: 'receipt_footer_title',
  footerNote: 'receipt_footer_note',
  socialText: 'receipt_social_text',
  wifiName: 'receipt_wifi_name',
  wifiPassword: 'receipt_wifi_password',
  wifiInfo: 'receipt_wifi_info',
  showAddress: 'receipt_show_address',
  showPhone: 'receipt_show_phone',
  showCashier: 'receipt_show_cashier',
  showCustomer: 'receipt_show_customer',
  showShiftCode: 'receipt_show_shift_code',
  showSku: 'receipt_show_sku',
  showItemNotes: 'receipt_show_item_notes',
  showOrderNotes: 'receipt_show_order_notes',
  showPaymentRef: 'receipt_show_payment_ref',
  showThankYou: 'receipt_show_thank_you',
  showWifi: 'receipt_show_wifi',
  showSocial: 'receipt_show_social',
  autoCut: 'receipt_auto_cut',
  feedLines: 'receipt_feed_lines',
  copies: 'receipt_copies',
} as const;

export const DEFAULT_RECEIPT_TEMPLATE: ReceiptTemplateConfig = {
  paperWidth: '58',
  logoDataUrl: '',
  showLogo: true,
  titleText: '',
  tagline: 'Coffee & Eatery',
  address: '',
  phone: '',
  headerNote: '',
  footerTitle: 'Terima kasih atas kunjungan Anda!',
  footerNote: 'Barang yang sudah dibeli tidak dapat ditukar kecuali kesalahan pesanan.',
  socialText: '',
  wifiName: '',
  wifiPassword: '',
  wifiInfo: '',
  showAddress: true,
  showPhone: true,
  showCashier: true,
  showCustomer: true,
  showShiftCode: false,
  showSku: false,
  showItemNotes: true,
  showOrderNotes: true,
  showPaymentRef: true,
  showThankYou: true,
  showWifi: true,
  showSocial: false,
  autoCut: true,
  feedLines: 3,
  copies: 1,
};

export const RECEIPT_SETTING_DESCRIPTIONS: Record<string, string> = {
  [RECEIPT_SETTING_KEYS.paperWidth]: 'Lebar kertas printer thermal struk (58 atau 80 mm)',
  [RECEIPT_SETTING_KEYS.logoDataUrl]: 'Logo outlet pada bagian atas struk (data URL PNG/JPEG/WebP)',
  [RECEIPT_SETTING_KEYS.showLogo]: 'Tampilkan logo outlet pada bagian atas struk',
  [RECEIPT_SETTING_KEYS.titleText]: 'Judul utama di header struk (kosongkan untuk memakai nama outlet)',
  [RECEIPT_SETTING_KEYS.tagline]: 'Subjudul / slogan di bawah nama toko pada struk',
  [RECEIPT_SETTING_KEYS.address]: 'Alamat outlet yang dicetak di struk',
  [RECEIPT_SETTING_KEYS.phone]: 'Nomor telepon / WhatsApp outlet di struk',
  [RECEIPT_SETTING_KEYS.headerNote]: 'Catatan tambahan di bagian atas struk',
  [RECEIPT_SETTING_KEYS.footerTitle]: 'Judul pesan penutup struk',
  [RECEIPT_SETTING_KEYS.footerNote]: 'Catatan kebijakan / pesan tambahan di bawah struk',
  [RECEIPT_SETTING_KEYS.socialText]: 'Info media sosial / website pada struk',
  [RECEIPT_SETTING_KEYS.wifiName]: 'Nama jaringan WiFi pelanggan pada footer struk',
  [RECEIPT_SETTING_KEYS.wifiPassword]: 'Password WiFi pelanggan pada footer struk',
  [RECEIPT_SETTING_KEYS.wifiInfo]: 'Info WiFi pelanggan (format gabungan lama)',
  [RECEIPT_SETTING_KEYS.showAddress]: 'Tampilkan alamat outlet pada struk',
  [RECEIPT_SETTING_KEYS.showPhone]: 'Tampilkan nomor telepon pada struk',
  [RECEIPT_SETTING_KEYS.showCashier]: 'Tampilkan nama kasir pada struk',
  [RECEIPT_SETTING_KEYS.showCustomer]: 'Tampilkan nama customer pada struk',
  [RECEIPT_SETTING_KEYS.showShiftCode]: 'Tampilkan kode shift kasir pada struk',
  [RECEIPT_SETTING_KEYS.showSku]: 'Tampilkan kode SKU produk pada struk',
  [RECEIPT_SETTING_KEYS.showItemNotes]: 'Tampilkan catatan per item pada struk',
  [RECEIPT_SETTING_KEYS.showOrderNotes]: 'Tampilkan catatan pesanan pada struk',
  [RECEIPT_SETTING_KEYS.showPaymentRef]: 'Tampilkan kode referensi pembayaran non-tunai',
  [RECEIPT_SETTING_KEYS.showThankYou]: 'Tampilkan pesan terima kasih di footer struk',
  [RECEIPT_SETTING_KEYS.showWifi]: 'Tampilkan info & password WiFi di footer struk',
  [RECEIPT_SETTING_KEYS.showSocial]: 'Tampilkan akun media sosial di footer struk',
  [RECEIPT_SETTING_KEYS.autoCut]: 'Kirim perintah potong kertas otomatis (ESC/POS auto-cut)',
  [RECEIPT_SETTING_KEYS.feedLines]: 'Jumlah baris kosong setelah struk (0-8)',
  [RECEIPT_SETTING_KEYS.copies]: 'Jumlah salinan cetak default per klik (1-3)',
};

export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  cash: 'Tunai',
  qris: 'QRIS',
  transfer: 'Transfer Bank',
  card: 'Kartu Debit/Kredit',
  other: 'Lainnya',
};

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

function clampInt(value: string | number | undefined, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function getWifiFooterLines(template: ReceiptTemplateConfig): string[] {
  if (!template.showWifi) return [];
  const name = template.wifiName.trim();
  const password = template.wifiPassword.trim();
  const legacy = template.wifiInfo.trim();

  if (name || password) {
    const lines: string[] = [];
    if (name) lines.push(`WiFi: ${name}`);
    if (password) lines.push(`Password: ${password}`);
    return lines;
  }
  if (legacy) {
    return [`WiFi: ${legacy}`];
  }
  return [];
}

export function parseReceiptTemplate(settingsMap?: Record<string, string | undefined>): ReceiptTemplateConfig {
  const s = settingsMap ?? {};
  const rawWidth = s[RECEIPT_SETTING_KEYS.paperWidth];
  const paperWidth: ReceiptPaperWidth = rawWidth === '80' ? '80' : '58';
  const rawLogo = s[RECEIPT_SETTING_KEYS.logoDataUrl] ?? '';

  return {
    paperWidth,
    logoDataUrl: isValidReceiptLogoDataUrl(rawLogo) ? rawLogo : '',
    showLogo: parseBool(s[RECEIPT_SETTING_KEYS.showLogo], DEFAULT_RECEIPT_TEMPLATE.showLogo),
    titleText: s[RECEIPT_SETTING_KEYS.titleText] ?? DEFAULT_RECEIPT_TEMPLATE.titleText,
    tagline: s[RECEIPT_SETTING_KEYS.tagline] ?? DEFAULT_RECEIPT_TEMPLATE.tagline,
    address: s[RECEIPT_SETTING_KEYS.address] ?? DEFAULT_RECEIPT_TEMPLATE.address,
    phone: s[RECEIPT_SETTING_KEYS.phone] ?? DEFAULT_RECEIPT_TEMPLATE.phone,
    headerNote: s[RECEIPT_SETTING_KEYS.headerNote] ?? DEFAULT_RECEIPT_TEMPLATE.headerNote,
    footerTitle: s[RECEIPT_SETTING_KEYS.footerTitle] ?? DEFAULT_RECEIPT_TEMPLATE.footerTitle,
    footerNote: s[RECEIPT_SETTING_KEYS.footerNote] ?? DEFAULT_RECEIPT_TEMPLATE.footerNote,
    socialText: s[RECEIPT_SETTING_KEYS.socialText] ?? DEFAULT_RECEIPT_TEMPLATE.socialText,
    wifiName: s[RECEIPT_SETTING_KEYS.wifiName] ?? DEFAULT_RECEIPT_TEMPLATE.wifiName,
    wifiPassword: s[RECEIPT_SETTING_KEYS.wifiPassword] ?? DEFAULT_RECEIPT_TEMPLATE.wifiPassword,
    wifiInfo: s[RECEIPT_SETTING_KEYS.wifiInfo] ?? DEFAULT_RECEIPT_TEMPLATE.wifiInfo,
    showAddress: parseBool(s[RECEIPT_SETTING_KEYS.showAddress], DEFAULT_RECEIPT_TEMPLATE.showAddress),
    showPhone: parseBool(s[RECEIPT_SETTING_KEYS.showPhone], DEFAULT_RECEIPT_TEMPLATE.showPhone),
    showCashier: parseBool(s[RECEIPT_SETTING_KEYS.showCashier], DEFAULT_RECEIPT_TEMPLATE.showCashier),
    showCustomer: parseBool(s[RECEIPT_SETTING_KEYS.showCustomer], DEFAULT_RECEIPT_TEMPLATE.showCustomer),
    showShiftCode: parseBool(s[RECEIPT_SETTING_KEYS.showShiftCode], DEFAULT_RECEIPT_TEMPLATE.showShiftCode),
    showSku: parseBool(s[RECEIPT_SETTING_KEYS.showSku], DEFAULT_RECEIPT_TEMPLATE.showSku),
    showItemNotes: parseBool(s[RECEIPT_SETTING_KEYS.showItemNotes], DEFAULT_RECEIPT_TEMPLATE.showItemNotes),
    showOrderNotes: parseBool(s[RECEIPT_SETTING_KEYS.showOrderNotes], DEFAULT_RECEIPT_TEMPLATE.showOrderNotes),
    showPaymentRef: parseBool(s[RECEIPT_SETTING_KEYS.showPaymentRef], DEFAULT_RECEIPT_TEMPLATE.showPaymentRef),
    showThankYou: parseBool(s[RECEIPT_SETTING_KEYS.showThankYou], DEFAULT_RECEIPT_TEMPLATE.showThankYou),
    showWifi: parseBool(s[RECEIPT_SETTING_KEYS.showWifi], DEFAULT_RECEIPT_TEMPLATE.showWifi),
    showSocial: parseBool(s[RECEIPT_SETTING_KEYS.showSocial], DEFAULT_RECEIPT_TEMPLATE.showSocial),
    autoCut: parseBool(s[RECEIPT_SETTING_KEYS.autoCut], DEFAULT_RECEIPT_TEMPLATE.autoCut),
    feedLines: clampInt(s[RECEIPT_SETTING_KEYS.feedLines], 0, 8, DEFAULT_RECEIPT_TEMPLATE.feedLines),
    copies: clampInt(s[RECEIPT_SETTING_KEYS.copies], 1, 3, DEFAULT_RECEIPT_TEMPLATE.copies),
  };
}

export function serializeReceiptTemplate(config: ReceiptTemplateConfig): Record<string, string> {
  const safeLogo = config.logoDataUrl && isValidReceiptLogoDataUrl(config.logoDataUrl) ? config.logoDataUrl : '';
  return {
    [RECEIPT_SETTING_KEYS.paperWidth]: config.paperWidth === '80' ? '80' : '58',
    [RECEIPT_SETTING_KEYS.logoDataUrl]: safeLogo,
    [RECEIPT_SETTING_KEYS.showLogo]: config.showLogo ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.titleText]: config.titleText.trim().slice(0, 80),
    [RECEIPT_SETTING_KEYS.tagline]: config.tagline.trim().slice(0, 120),
    [RECEIPT_SETTING_KEYS.address]: config.address.trim().slice(0, 240),
    [RECEIPT_SETTING_KEYS.phone]: config.phone.trim().slice(0, 48),
    [RECEIPT_SETTING_KEYS.headerNote]: config.headerNote.trim().slice(0, 160),
    [RECEIPT_SETTING_KEYS.footerTitle]: config.footerTitle.trim().slice(0, 120),
    [RECEIPT_SETTING_KEYS.footerNote]: config.footerNote.trim().slice(0, 240),
    [RECEIPT_SETTING_KEYS.socialText]: config.socialText.trim().slice(0, 120),
    [RECEIPT_SETTING_KEYS.wifiName]: config.wifiName.trim().slice(0, 64),
    [RECEIPT_SETTING_KEYS.wifiPassword]: config.wifiPassword.trim().slice(0, 64),
    [RECEIPT_SETTING_KEYS.wifiInfo]: config.wifiInfo.trim().slice(0, 120),
    [RECEIPT_SETTING_KEYS.showAddress]: config.showAddress ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showPhone]: config.showPhone ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showCashier]: config.showCashier ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showCustomer]: config.showCustomer ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showShiftCode]: config.showShiftCode ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showSku]: config.showSku ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showItemNotes]: config.showItemNotes ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showOrderNotes]: config.showOrderNotes ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showPaymentRef]: config.showPaymentRef ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showThankYou]: config.showThankYou ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showWifi]: config.showWifi ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.showSocial]: config.showSocial ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.autoCut]: config.autoCut ? 'true' : 'false',
    [RECEIPT_SETTING_KEYS.feedLines]: String(clampInt(config.feedLines, 0, 8, DEFAULT_RECEIPT_TEMPLATE.feedLines)),
    [RECEIPT_SETTING_KEYS.copies]: String(clampInt(config.copies, 1, 3, DEFAULT_RECEIPT_TEMPLATE.copies)),
  };
}

export function getReceiptColumnWidth(paperWidth: ReceiptPaperWidth): number {
  return paperWidth === '80' ? 48 : 32;
}

export function getReceiptTitle(template: ReceiptTemplateConfig, outletName: string): string {
  const custom = template.titleText.trim();
  return custom.length > 0 ? custom : outletName || 'Gavii';
}

export function sanitizeThermalText(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[·•]/g, '-')
    .replace(/[–—]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, '');
}

export function formatThermalIdr(amount: number): string {
  const rounded = Math.round(Number(amount) || 0);
  const absFormatted = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return rounded < 0 ? `-Rp${absFormatted}` : `Rp${absFormatted}`;
}

export function wrapThermalText(text: string, width: number): string[] {
  const safeWidth = Math.max(8, width);
  const paragraphs = sanitizeThermalText(text).split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (word.length > safeWidth) {
        if (current) {
          lines.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += safeWidth) {
          lines.push(word.slice(i, i + safeWidth));
        }
        continue;
      }
      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= safeWidth) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  return lines;
}

export function formatLeftRight(left: string, right: string, width: number): string {
  const cleanLeft = sanitizeThermalText(left).replace(/\n/g, ' ').trim();
  const cleanRight = sanitizeThermalText(right).replace(/\n/g, ' ').trim();
  const safeWidth = Math.max(8, width);

  if (cleanLeft.length + cleanRight.length + 1 <= safeWidth) {
    return cleanLeft + ' '.repeat(safeWidth - cleanLeft.length - cleanRight.length) + cleanRight;
  }

  const maxLeft = Math.max(1, safeWidth - cleanRight.length - 1);
  if (cleanRight.length < safeWidth - 1) {
    return `${cleanLeft.slice(0, maxLeft)} ${cleanRight}`;
  }
  return `${cleanLeft.slice(0, safeWidth)}\n${cleanRight.slice(0, safeWidth)}`;
}

function formatReceiptTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function createSampleSaleForPreview(outletName: string): SaleTransactionItem {
  return {
    id: 0,
    receiptNumber: 'GV-20261221-0001',
    cashSessionId: 0,
    sessionCode: 'SHF-20261221-01',
    cashierId: 0,
    cashierName: 'Raka Pratama',
    customerName: 'Budi Santoso',
    status: 'completed',
    subtotalIdr: 58000,
    discountIdr: 5000,
    taxEnabled: true,
    taxRatePercent: 10,
    taxIdr: 5300,
    serviceChargeEnabled: false,
    serviceChargeRatePercent: 0,
    serviceChargeIdr: 0,
    totalIdr: 58300,
    notes: 'Meja 04 - Takeaway cup',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: [
      {
        id: 1,
        saleId: 0,
        productId: 1,
        productName: `${outletName} Signature Latte`,
        productSku: 'KPI-001',
        variantId: 1,
        variantName: 'Iced',
        quantity: 2,
        unitPriceIdr: 22000,
        modifierTotalIdr: 3000,
        lineTotalIdr: 50000,
        recipeVersionId: 1,
        modifiers: [{ id: 1, name: 'Oat Milk', groupName: 'Susu', priceDeltaIdr: 3000 }],
        notes: 'Less sugar',
      },
      {
        id: 2,
        saleId: 0,
        productId: 2,
        productName: 'Butter Croissant',
        productSku: 'PST-004',
        variantId: null,
        variantName: null,
        quantity: 1,
        unitPriceIdr: 8000,
        modifierTotalIdr: 0,
        lineTotalIdr: 8000,
        recipeVersionId: null,
        modifiers: [],
        notes: '',
      },
    ],
    payments: [
      {
        id: 1,
        saleId: 0,
        method: 'cash',
        amountIdr: 58300,
        cashReceivedIdr: 100000,
        changeIdr: 41700,
        referenceCode: '',
        paidAt: new Date().toISOString(),
      },
    ],
    refunds: [],
  };
}

/**
 * Encodes a packed 1-bit monochrome bitmap into the standard ESC/POS raster command:
 * GS v 0 m xL xH yL yH d1...dk
 */
export function encodeRasterLogoEscPos(raster: ThermalRasterImage): Uint8Array {
  const bytesPerRow = Math.ceil(raster.width / 8);
  const height = Math.max(0, Math.round(raster.height));
  if (bytesPerRow <= 0 || height <= 0 || raster.data.byteLength < bytesPerRow * height) {
    return new Uint8Array(0);
  }

  const xL = bytesPerRow & 0xff;
  const xH = (bytesPerRow >> 8) & 0xff;
  const yL = height & 0xff;
  const yH = (height >> 8) & 0xff;

  const expectedDataLen = bytesPerRow * height;
  const out = new Uint8Array(8 + expectedDataLen);
  out[0] = 0x1d; // GS
  out[1] = 0x76; // v
  out[2] = 0x30; // 0
  out[3] = 0x00; // m = normal mode
  out[4] = xL;
  out[5] = xH;
  out[6] = yL;
  out[7] = yH;
  out.set(raster.data.subarray(0, expectedDataLen), 8);
  return out;
}

class EscPosBuilder {
  private readonly chunks: number[] = [];

  raw(bytes: ArrayLike<number>): this {
    for (let i = 0; i < bytes.length; i += 1) {
      this.chunks.push(bytes[i] & 0xff);
    }
    return this;
  }

  init(): this {
    return this.raw([0x1b, 0x40]); // ESC @
  }

  align(mode: 'left' | 'center' | 'right'): this {
    const n = mode === 'center' ? 1 : mode === 'right' ? 2 : 0;
    return this.raw([0x1b, 0x61, n]); // ESC a n
  }

  bold(on: boolean): this {
    return this.raw([0x1b, 0x45, on ? 1 : 0]); // ESC E n
  }

  size(doubleWidth: boolean, doubleHeight: boolean): this {
    const n = (doubleWidth ? 0x10 : 0) | (doubleHeight ? 0x01 : 0);
    return this.raw([0x1d, 0x21, n]); // GS ! n
  }

  textLine(text: string): this {
    const clean = sanitizeThermalText(text);
    for (let i = 0; i < clean.length; i += 1) {
      this.chunks.push(clean.charCodeAt(i) & 0x7f);
    }
    this.chunks.push(0x0a); // LF
    return this;
  }

  feed(lines: number): this {
    const count = Math.max(0, Math.min(8, Math.round(lines)));
    for (let i = 0; i < count; i += 1) {
      this.chunks.push(0x0a);
    }
    return this;
  }

  cut(): this {
    return this.raw([0x1d, 0x56, 0x41, 0x03]); // GS V A 3 (partial cut)
  }

  build(): Uint8Array {
    return new Uint8Array(this.chunks);
  }
}

export function encodeReceiptEscPos(
  sale: SaleTransactionItem,
  outletName: string,
  template: ReceiptTemplateConfig,
  options?: { isTestPrint?: boolean; copies?: number; logoRaster?: ThermalRasterImage | null },
): Uint8Array {
  const width = getReceiptColumnWidth(template.paperWidth);
  const sep = '-'.repeat(width);
  const doubleSep = '='.repeat(width);
  const copies = Math.max(1, Math.min(3, Math.round(options?.copies ?? template.copies ?? 1)));
  const title = getReceiptTitle(template, outletName);
  const payment = sale.payments[0];
  const wifiLines = getWifiFooterLines(template);
  const customerName = sale.customerName?.trim() ?? '';
  const b = new EscPosBuilder();

  for (let copyIdx = 0; copyIdx < copies; copyIdx += 1) {
    b.init();

    // Header
    b.align('center');
    if (template.showLogo && options?.logoRaster) {
      const logoBytes = encodeRasterLogoEscPos(options.logoRaster);
      if (logoBytes.byteLength > 0) {
        b.raw(logoBytes);
        b.feed(1);
      }
    }

    b.bold(true).size(true, true);
    for (const line of wrapThermalText(title, Math.max(12, Math.floor(width / 2)))) {
      b.textLine(line);
    }
    b.size(false, false).bold(false);

    if (template.tagline.trim()) {
      for (const line of wrapThermalText(template.tagline, width)) {
        b.textLine(line);
      }
    }
    if (template.showAddress && template.address.trim()) {
      for (const line of wrapThermalText(template.address, width)) {
        b.textLine(line);
      }
    }
    if (template.showPhone && template.phone.trim()) {
      b.textLine(sanitizeThermalText(`Telp: ${template.phone.trim()}`));
    }
    if (template.headerNote.trim()) {
      for (const line of wrapThermalText(template.headerNote, width)) {
        b.textLine(line);
      }
    }

    if (options?.isTestPrint) {
      b.textLine(doubleSep);
      b.bold(true).textLine('*** TES CETAK BLUETOOTH ***').bold(false);
      b.textLine(`Lebar Kertas: ${template.paperWidth}mm (${width} kol)`);
    }

    b.align('left');
    b.textLine(sep);
    b.textLine(formatLeftRight('No Struk', sale.receiptNumber, width));
    b.textLine(formatLeftRight('Waktu', formatReceiptTimestamp(sale.createdAt), width));
    if (template.showCustomer && customerName) {
      b.bold(true).textLine(formatLeftRight('Customer', customerName, width)).bold(false);
    }
    if (template.showCashier) {
      b.textLine(formatLeftRight('Kasir', sale.cashierName, width));
    }
    if (template.showShiftCode && sale.sessionCode) {
      b.textLine(formatLeftRight('Shift', sale.sessionCode, width));
    }
    if (copies > 1) {
      b.textLine(formatLeftRight('Salinan', `${copyIdx + 1}/${copies}`, width));
    }

    if (sale.status !== 'completed') {
      b.align('center');
      b.bold(true).textLine(sale.status === 'voided' ? 'STATUS: VOID / DIBATALKAN' : 'STATUS: REFUND').bold(false);
      b.align('left');
    }

    // Items
    b.textLine(sep);
    for (const item of sale.items) {
      const label = item.variantName ? `${item.productName} (${item.variantName})` : item.productName;
      for (const line of wrapThermalText(label, width)) {
        b.bold(true).textLine(line).bold(false);
      }
      const unitEffective = item.unitPriceIdr + item.modifierTotalIdr;
      const qtyLine = `${item.quantity} x ${formatThermalIdr(unitEffective)}`;
      b.textLine(formatLeftRight(qtyLine, formatThermalIdr(item.lineTotalIdr), width));

      if (template.showSku && item.productSku) {
        b.textLine(`  SKU: ${sanitizeThermalText(item.productSku)}`);
      }
      if (item.modifiers.length > 0) {
        const modText = `+ ${item.modifiers.map((m) => m.name).join(', ')}`;
        for (const line of wrapThermalText(modText, width - 2)) {
          b.textLine(`  ${line}`);
        }
      }
      if (template.showItemNotes && item.notes.trim()) {
        for (const line of wrapThermalText(`Catatan: ${item.notes.trim()}`, width - 2)) {
          b.textLine(`  ${line}`);
        }
      }
    }

    // Totals
    b.textLine(sep);
    b.textLine(formatLeftRight('Subtotal', formatThermalIdr(sale.subtotalIdr), width));
    if (sale.discountIdr > 0) {
      b.textLine(formatLeftRight('Diskon', `-${formatThermalIdr(sale.discountIdr)}`, width));
    }
    if (sale.serviceChargeIdr > 0) {
      b.textLine(formatLeftRight(`Service (${sale.serviceChargeRatePercent}%)`, formatThermalIdr(sale.serviceChargeIdr), width));
    }
    if (sale.taxIdr > 0) {
      b.textLine(formatLeftRight(`Pajak (${sale.taxRatePercent}%)`, formatThermalIdr(sale.taxIdr), width));
    }

    b.textLine(doubleSep);
    b.bold(true).size(false, true);
    b.textLine(formatLeftRight('TOTAL', formatThermalIdr(sale.totalIdr), width));
    b.size(false, false).bold(false);
    b.textLine(sep);

    // Payment
    if (payment) {
      b.textLine(formatLeftRight(`Bayar (${PAYMENT_METHOD_LABEL[payment.method]})`, formatThermalIdr(payment.amountIdr), width));
      if (payment.method === 'cash' && payment.cashReceivedIdr !== null) {
        b.textLine(formatLeftRight('Tunai Diterima', formatThermalIdr(payment.cashReceivedIdr), width));
        b.bold(true).textLine(formatLeftRight('Kembalian', formatThermalIdr(payment.changeIdr), width)).bold(false);
      }
      if (template.showPaymentRef && payment.referenceCode.trim()) {
        b.textLine(formatLeftRight('Ref', payment.referenceCode.trim(), width));
      }
    }

    // Refunds
    if (sale.refunds.length > 0) {
      b.textLine(sep);
      for (const rf of sale.refunds) {
        b.bold(true)
          .textLine(`${rf.refundType === 'void' ? 'VOID' : 'REFUND'} ${formatThermalIdr(rf.amountIdr)} (${PAYMENT_METHOD_LABEL[rf.method]})`)
          .bold(false);
        for (const line of wrapThermalText(`Alasan: ${rf.reason}`, width)) {
          b.textLine(line);
        }
        b.textLine(`Otorisasi: ${sanitizeThermalText(rf.authorizedByName)}`);
      }
    }

    // Order notes
    if (template.showOrderNotes && sale.notes.trim()) {
      b.textLine(sep);
      for (const line of wrapThermalText(`Catatan: ${sale.notes.trim()}`, width)) {
        b.textLine(line);
      }
    }

    // Footer
    const hasFooter =
      (template.showThankYou && (template.footerTitle.trim() || template.footerNote.trim())) ||
      wifiLines.length > 0 ||
      (template.showSocial && template.socialText.trim());

    if (hasFooter) {
      b.textLine(sep);
      b.align('center');
      if (template.showThankYou && template.footerTitle.trim()) {
        for (const line of wrapThermalText(template.footerTitle, width)) {
          b.bold(true).textLine(line).bold(false);
        }
      }
      if (template.showThankYou && template.footerNote.trim()) {
        for (const line of wrapThermalText(template.footerNote, width)) {
          b.textLine(line);
        }
      }
      if (wifiLines.length > 0) {
        for (const wifiLine of wifiLines) {
          for (const line of wrapThermalText(wifiLine, width)) {
            b.bold(wifiLine.startsWith('Password:')).textLine(line).bold(false);
          }
        }
      }
      if (template.showSocial && template.socialText.trim()) {
        for (const line of wrapThermalText(template.socialText.trim(), width)) {
          b.textLine(line);
        }
      }
    }

    b.align('left');
    b.feed(template.feedLines);
    if (template.autoCut) {
      b.cut();
    }
  }

  return b.build();
}
