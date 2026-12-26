import {
  MAX_RECEIPT_LOGO_DATA_URL_LENGTH,
  type ReceiptPaperWidth,
  type ThermalRasterImage,
} from './receipt.ts';

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Gambar logo tidak dapat dibaca.'));
    img.src = src;
  });
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Gagal membaca file gambar.'));
      }
    };
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Resizes an uploaded store logo into a compact PNG/WebP data URL suitable for
 * both screen preview, browser print, and SQLite settings persistence.
 */
export async function processReceiptLogoFile(file: File): Promise<string> {
  const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
  if (!allowedTypes.has(file.type)) {
    throw new Error('Format logo harus PNG, JPG, atau WebP.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('Ukuran file logo maksimal 5 MB.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImageElement(rawDataUrl);

  const maxWidth = 320;
  const maxHeight = 180;
  const scale = Math.min(1, maxWidth / Math.max(1, img.width), maxHeight / Math.max(1, img.height));
  const targetW = Math.max(24, Math.round(img.width * scale));
  const targetH = Math.max(16, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas browser tidak tersedia untuk memproses logo.');
  }

  // Paint white background so transparent PNGs print cleanly on thermal paper
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let dataUrl = canvas.toDataURL('image/png');
  if (dataUrl.length > MAX_RECEIPT_LOGO_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  }
  if (dataUrl.length > MAX_RECEIPT_LOGO_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.65);
  }
  if (dataUrl.length > MAX_RECEIPT_LOGO_DATA_URL_LENGTH) {
    throw new Error('Logo terlalu kompleks setelah dikompresi. Gunakan gambar logo yang lebih sederhana.');
  }

  return dataUrl;
}

/**
 * Converts a stored logo data URL into a packed 1-bit monochrome bitmap
 * ready for ESC/POS `GS v 0` thermal printing.
 */
export async function rasterizeLogoForThermal(
  logoDataUrl: string,
  paperWidth: ReceiptPaperWidth,
): Promise<ThermalRasterImage | null> {
  if (!logoDataUrl || typeof document === 'undefined') return null;

  const img = await loadImageElement(logoDataUrl);
  // Keep logos crisp and nicely proportioned on thermal paper
  const maxDotsW = paperWidth === '80' ? 280 : 208;
  const maxDotsH = 128;
  const scale = Math.min(1, maxDotsW / Math.max(1, img.width), maxDotsH / Math.max(1, img.height));
  const rawW = Math.max(8, Math.round(img.width * scale));
  const width = Math.ceil(rawW / 8) * 8;
  const height = Math.max(8, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  const offsetX = Math.floor((width - rawW) / 2);
  ctx.drawImage(img, offsetX, 0, rawW, height);

  const imageData = ctx.getImageData(0, 0, width, height);
  const pixels = imageData.data;
  const bytesPerRow = width / 8;
  const packed = new Uint8Array(bytesPerRow * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];
      const a = pixels[idx + 3] / 255;
      // Blend alpha against white background
      const br = r * a + 255 * (1 - a);
      const bg = g * a + 255 * (1 - a);
      const bb = b * a + 255 * (1 - a);
      const luminance = 0.299 * br + 0.587 * bg + 0.114 * bb;
      if (luminance < 165) {
        const byteIndex = y * bytesPerRow + (x >> 3);
        const bitMask = 0x80 >> (x & 7);
        packed[byteIndex] |= bitMask;
      }
    }
  }

  return { width, height, data: packed };
}
