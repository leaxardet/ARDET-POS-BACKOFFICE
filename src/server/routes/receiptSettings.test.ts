import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { closeDb } from '../../db/database.ts';
import { authRouter } from './auth.ts';
import { settingsRouter } from './settings.ts';
import { posRouter } from './pos.ts';
import { DEFAULT_RECEIPT_TEMPLATE, serializeReceiptTemplate } from '../../lib/receipt.ts';

describe('Receipt Settings & POS Catalog Integration Tests', () => {
  let tmpDir = '';
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gavii-receipt-test-'));
    process.env['GAVII_DB_PATH'] = path.join(tmpDir, 'test.db');
    closeDb();

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/settings', settingsRouter);
    app.use('/api/pos', posRouter);

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    delete process.env['GAVII_DB_PATH'];
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists receipt template settings, rejects invalid values, and exposes template in POS catalog', async () => {
    // Setup owner
    const setupRes = await fetch(`${baseUrl}/api/auth/setup-owner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Owner Test',
        username: 'owner.rcpt',
        email: 'owner.rcpt@gavii.id',
        password: 'Password123!',
      }),
    });
    assert.equal(setupRes.status, 201);
    const setupData = (await setupRes.json()) as { token: string };
    const token = setupData.token;

    // Reject invalid paper width
    const badWidthRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ settings: { receipt_paper_width: '120' } }),
    });
    assert.equal(badWidthRes.status, 400);

    // Reject invalid feed lines
    const badFeedRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ settings: { receipt_feed_lines: '15' } }),
    });
    assert.equal(badFeedRes.status, 400);

    // Reject unsafe SVG logo data URL
    const badLogoRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ settings: { receipt_logo_data_url: 'data:image/svg+xml;base64,PHN2Zz4=' } }),
    });
    assert.equal(badLogoRes.status, 400);

    // Save valid custom receipt template with logo + wifi name/password + customer toggle
    const safeLogoPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=';
    const payload = serializeReceiptTemplate({
      ...DEFAULT_RECEIPT_TEMPLATE,
      paperWidth: '80',
      logoDataUrl: safeLogoPng,
      showLogo: true,
      titleText: 'GAVII SENOPATI',
      tagline: 'Specialty Roastery',
      address: 'Jl. Senopati No. 88',
      phone: '0812-0000-1111',
      footerTitle: 'Terima kasih banyak!',
      wifiName: 'Gavii_Guest',
      wifiPassword: 'espresso88',
      showCustomer: true,
      showSku: true,
      showShiftCode: true,
      showWifi: true,
      autoCut: false,
      feedLines: 4,
      copies: 2,
    });

    const saveRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ settings: payload }),
    });
    assert.equal(saveRes.status, 200);

    // Verify POS catalog includes parsed receiptTemplate with logo & wifi password
    const catalogRes = await fetch(`${baseUrl}/api/pos/catalog`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(catalogRes.status, 200);
    const catalogData = (await catalogRes.json()) as {
      settings: {
        receiptTemplate: {
          paperWidth: string;
          logoDataUrl: string;
          showLogo: boolean;
          titleText: string;
          tagline: string;
          address: string;
          phone: string;
          wifiName: string;
          wifiPassword: string;
          showCustomer: boolean;
          showSku: boolean;
          showShiftCode: boolean;
          showWifi: boolean;
          autoCut: boolean;
          feedLines: number;
          copies: number;
        };
      };
    };

    assert.equal(catalogData.settings.receiptTemplate.paperWidth, '80');
    assert.equal(catalogData.settings.receiptTemplate.logoDataUrl, safeLogoPng);
    assert.equal(catalogData.settings.receiptTemplate.showLogo, true);
    assert.equal(catalogData.settings.receiptTemplate.titleText, 'GAVII SENOPATI');
    assert.equal(catalogData.settings.receiptTemplate.tagline, 'Specialty Roastery');
    assert.equal(catalogData.settings.receiptTemplate.address, 'Jl. Senopati No. 88');
    assert.equal(catalogData.settings.receiptTemplate.phone, '0812-0000-1111');
    assert.equal(catalogData.settings.receiptTemplate.wifiName, 'Gavii_Guest');
    assert.equal(catalogData.settings.receiptTemplate.wifiPassword, 'espresso88');
    assert.equal(catalogData.settings.receiptTemplate.showCustomer, true);
    assert.equal(catalogData.settings.receiptTemplate.showSku, true);
    assert.equal(catalogData.settings.receiptTemplate.showShiftCode, true);
    assert.equal(catalogData.settings.receiptTemplate.showWifi, true);
    assert.equal(catalogData.settings.receiptTemplate.autoCut, false);
    assert.equal(catalogData.settings.receiptTemplate.feedLines, 4);
    assert.equal(catalogData.settings.receiptTemplate.copies, 2);

    // Create a minimal product + open shift + POS sale with customerName and verify search works
    const { getDb } = await import('../../db/database.ts');
    const db = getDb();
    const now = new Date().toISOString();
    const catId = Number(
      db
        .prepare(`INSERT INTO categories (name, slug, description, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)`)
        .run('Coffee', 'coffee', '', now, now).lastInsertRowid,
    );
    const prodId = Number(
      db
        .prepare(
          `INSERT INTO products (category_id, sku, name, description, selling_price_idr, is_available, is_archived, has_variants, created_at, updated_at)
           VALUES (?, 'KPI-TST', 'Kopi Tes', '', 20000, 1, 0, 0, ?, ?)`,
        )
        .run(catId, now, now).lastInsertRowid,
    );

    const openShiftRes = await fetch(`${baseUrl}/api/pos/shifts/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ openingCashIdr: 100000, notes: '' }),
    });
    assert.equal(openShiftRes.status, 201);
    const shiftData = (await openShiftRes.json()) as { shift: { id: number } };

    const saleRes = await fetch(`${baseUrl}/api/pos/sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clientRequestId: 'cust-test-req-001',
        cashSessionId: shiftData.shift.id,
        items: [{ productId: prodId, variantId: null, modifierIds: [], quantity: 1 }],
        discountIdr: 0,
        paymentMethod: 'cash',
        cashReceivedIdr: 20000,
        customerName: 'Nadia Putri',
        notes: '',
      }),
    });
    assert.equal(saleRes.status, 201);
    const saleData = (await saleRes.json()) as { sale: { customerName: string } };
    assert.equal(saleData.sale.customerName, 'Nadia Putri');

    // Search sales by customerName
    const searchRes = await fetch(`${baseUrl}/api/pos/sales?search=nadia`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(searchRes.status, 200);
    const searchData = (await searchRes.json()) as { sales: Array<{ customerName: string }> };
    assert.equal(searchData.sales.length, 1);
    assert.equal(searchData.sales[0].customerName, 'Nadia Putri');
  });
});
