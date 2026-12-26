import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_RECEIPT_TEMPLATE,
  createSampleSaleForPreview,
  encodeRasterLogoEscPos,
  encodeReceiptEscPos,
  formatLeftRight,
  formatThermalIdr,
  getReceiptColumnWidth,
  isValidReceiptLogoDataUrl,
  parseReceiptTemplate,
  sanitizeThermalText,
  serializeReceiptTemplate,
  wrapThermalText,
} from './receipt.ts';

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b === 0x0a || (b >= 0x20 && b <= 0x7e)) {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

describe('receipt template helpers', () => {
  it('parses defaults and clamps out-of-range numeric settings', () => {
    const parsed = parseReceiptTemplate({
      receipt_paper_width: '99',
      receipt_feed_lines: '40',
      receipt_copies: '0',
      receipt_show_sku: 'true',
      receipt_auto_cut: 'false',
    });

    assert.equal(parsed.paperWidth, '58');
    assert.equal(parsed.feedLines, 8);
    assert.equal(parsed.copies, 1);
    assert.equal(parsed.showSku, true);
    assert.equal(parsed.autoCut, false);
    assert.equal(parsed.tagline, DEFAULT_RECEIPT_TEMPLATE.tagline);
  });

  it('serializes and round-trips template settings cleanly', () => {
    const custom = {
      ...DEFAULT_RECEIPT_TEMPLATE,
      paperWidth: '80' as const,
      titleText: 'Gavii Roastery',
      tagline: 'Specialty Coffee',
      address: 'Jl. Senopati No. 12, Jakarta',
      phone: '0812-3456-7890',
      headerNote: 'Open Daily 08.00 - 22.00',
      footerTitle: 'Sampai jumpa lagi!',
      footerNote: 'Simpan struk untuk penukaran poin.',
      socialText: '@gavii.coffee',
      wifiInfo: 'GaviiGuest / kopi1234',
      showShiftCode: true,
      showSku: true,
      showWifi: true,
      showSocial: true,
      feedLines: 4,
      copies: 2,
    };

    const serialized = serializeReceiptTemplate(custom);
    const reparsed = parseReceiptTemplate(serialized);
    assert.deepEqual(reparsed, custom);
  });

  it('wraps and aligns columns accurately for 58mm (32) and 80mm (48)', () => {
    assert.equal(getReceiptColumnWidth('58'), 32);
    assert.equal(getReceiptColumnWidth('80'), 48);

    const wrapped = wrapThermalText('Gavii Signature Latte Oat Milk Less Sugar Extra Shot', 20);
    assert.ok(wrapped.length >= 3);
    for (const line of wrapped) {
      assert.ok(line.length <= 20, `Line exceeded width: "${line}"`);
    }

    const row = formatLeftRight('Subtotal', formatThermalIdr(125000), 32);
    assert.equal(row.length, 32);
    assert.ok(row.startsWith('Subtotal'));
    assert.ok(row.endsWith('Rp125.000'));
  });

  it('sanitizes non-ASCII punctuation for universal ESC/POS thermal compatibility', () => {
    const cleaned = sanitizeThermalText('Kopi • “Gavii” — Café\u00a0Enak');
    assert.equal(cleaned, 'Kopi - "Gavii" - Cafe Enak');
  });

  it('encodes ESC/POS bytes with init, custom header/footer, visibility flags, test banner, and cut command', () => {
    const sale = createSampleSaleForPreview('Gavii');
    const template = {
      ...DEFAULT_RECEIPT_TEMPLATE,
      paperWidth: '58' as const,
      titleText: 'GAVII SENOPATI',
      address: 'Jl. Senopati 10',
      phone: '08111222333',
      wifiInfo: 'GaviiFree / 12345678',
      socialText: '@gavii.id',
      showSku: true,
      showShiftCode: true,
      showWifi: true,
      showSocial: true,
      autoCut: true,
      feedLines: 3,
      copies: 1,
    };

    const bytes = encodeReceiptEscPos(sale, 'Gavii', template, { isTestPrint: true });
    // ESC @ init sequence
    assert.equal(bytes[0], 0x1b);
    assert.equal(bytes[1], 0x40);
    // GS V A 3 partial cut sequence at the end
    assert.deepEqual(Array.from(bytes.slice(-4)), [0x1d, 0x56, 0x41, 0x03]);

    const text = decodeAscii(bytes);
    assert.ok(text.includes('GAVII SENOPATI'));
    assert.ok(text.includes('Jl. Senopati 10'));
    assert.ok(text.includes('Telp: 08111222333'));
    assert.ok(text.includes('TES CETAK BLUETOOTH'));
    assert.ok(text.includes('KPI-001'));
    assert.ok(text.includes('SHF-20261221-01'));
    assert.ok(text.includes('WiFi: GaviiFree / 12345678'));
    assert.ok(text.includes('@gavii.id'));
    assert.ok(text.includes('Rp58.300'));
    assert.ok(text.includes('Rp41.700'));
  });

  it('omits hidden optional sections and omits cut command when autoCut is disabled', () => {
    const sale = createSampleSaleForPreview('Gavii');
    sale.payments[0] = { ...sale.payments[0], referenceCode: 'QRIS-9988' };
    const template = {
      ...DEFAULT_RECEIPT_TEMPLATE,
      titleText: 'Gavii Express',
      address: 'Jl. Rahasia 99',
      phone: '0800000',
      showAddress: false,
      showPhone: false,
      showCashier: false,
      showShiftCode: false,
      showSku: false,
      showItemNotes: false,
      showOrderNotes: false,
      showPaymentRef: false,
      showThankYou: false,
      showWifi: false,
      showSocial: false,
      autoCut: false,
      feedLines: 1,
    };

    const bytes = encodeReceiptEscPos(sale, 'Gavii', template);
    assert.notDeepEqual(Array.from(bytes.slice(-4)), [0x1d, 0x56, 0x41, 0x03]);

    const text = decodeAscii(bytes);
    assert.ok(!text.includes('Jl. Rahasia 99'));
    assert.ok(!text.includes('0800000'));
    assert.ok(!text.includes('Raka Pratama'));
    assert.ok(!text.includes('KPI-001'));
    assert.ok(!text.includes('Less sugar'));
    assert.ok(!text.includes('Meja 04'));
    assert.ok(!text.includes('QRIS-9988'));
  });

  it('supports multiple copies and voided status banners', () => {
    const sale = { ...createSampleSaleForPreview('Gavii'), status: 'voided' as const };
    const bytes = encodeReceiptEscPos(sale, 'Gavii', {
      ...DEFAULT_RECEIPT_TEMPLATE,
      copies: 2,
      autoCut: false,
    });
    const text = decodeAscii(bytes);
    assert.ok(text.includes('1/2'));
    assert.ok(text.includes('2/2'));
    assert.ok(text.includes('STATUS: VOID / DIBATALKAN'));
  });

  it('validates logo data URLs safely and rejects SVG/arbitrary strings', () => {
    assert.equal(isValidReceiptLogoDataUrl(''), true);
    assert.equal(isValidReceiptLogoDataUrl('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isValidReceiptLogoDataUrl('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isValidReceiptLogoDataUrl('javascript:alert(1)'), false);
  });

  it('encodes GS v 0 raster logo, customer name, and WiFi name/password footer into ESC/POS bytes', () => {
    const raster = {
      width: 16,
      height: 2,
      data: new Uint8Array([0xff, 0x00, 0xaa, 0x55]),
    };
    const rasterCmd = encodeRasterLogoEscPos(raster);
    assert.deepEqual(Array.from(rasterCmd), [0x1d, 0x76, 0x30, 0x00, 0x02, 0x00, 0x02, 0x00, 0xff, 0x00, 0xaa, 0x55]);

    const sale = { ...createSampleSaleForPreview('Gavii'), customerName: 'Ibu Sari' };
    const bytes = encodeReceiptEscPos(
      sale,
      'Gavii',
      {
        ...DEFAULT_RECEIPT_TEMPLATE,
        showLogo: true,
        showCustomer: true,
        showWifi: true,
        wifiName: 'Gavii_Guest',
        wifiPassword: 'kopienak2026',
      },
      { logoRaster: raster },
    );

    // Confirm GS v 0 appears right after init/align center
    const hasRasterHeader = bytes.some(
      (b, idx) =>
        b === 0x1d && bytes[idx + 1] === 0x76 && bytes[idx + 2] === 0x30 && bytes[idx + 3] === 0x00,
    );
    assert.equal(hasRasterHeader, true);

    const text = decodeAscii(bytes);
    assert.ok(text.includes('Ibu Sari'));
    assert.ok(text.includes('WiFi: Gavii_Guest'));
    assert.ok(text.includes('Password: kopienak2026'));
  });
});
