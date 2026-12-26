export interface UnitConversionEdge {
  fromUnitId: number;
  toUnitId: number;
  multiplier: number;
  isActive?: boolean;
}

export interface RecipeVersionStatusInput {
  effectiveFrom: string;
  referenceTime?: string;
}

export function normalizeSku(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function slugifyText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export function validatePositiveNumber(value: unknown, label: string): { ok: true; value: number } | { ok: false; error: string } {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return { ok: false, error: `${label} harus berupa angka lebih dari 0.` };
  }
  return { ok: true, value: num };
}

export function validateNonNegativeInteger(
  value: unknown,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    return { ok: false, error: `${label} harus berupa bilangan bulat non-negatif.` };
  }
  return { ok: true, value: num };
}

export function roundQuantity(value: number, decimals = 6): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Converts a quantity between two unit IDs using active conversion rules.
 * Supports identity, direct, inverse (1 / multiplier), and multi-hop BFS paths.
 */
export function convertUnitQuantity(
  quantity: number,
  fromUnitId: number,
  toUnitId: number,
  conversions: readonly UnitConversionEdge[],
): { ok: true; quantity: number; factor: number } | { ok: false; error: string } {
  if (!Number.isFinite(quantity) || quantity < 0) {
    return { ok: false, error: 'Kuantitas harus berupa angka non-negatif yang valid.' };
  }
  if (!Number.isInteger(fromUnitId) || !Number.isInteger(toUnitId) || fromUnitId <= 0 || toUnitId <= 0) {
    return { ok: false, error: 'Satuan asal atau tujuan tidak valid.' };
  }
  if (fromUnitId === toUnitId) {
    return { ok: true, quantity: roundQuantity(quantity), factor: 1 };
  }

  const adj = new Map<number, Array<{ nextId: number; factor: number }>>();
  const addEdge = (a: number, b: number, factor: number) => {
    const list = adj.get(a) ?? [];
    list.push({ nextId: b, factor });
    adj.set(a, list);
  };

  for (const edge of conversions) {
    if (edge.isActive === false) continue;
    if (!Number.isFinite(edge.multiplier) || edge.multiplier <= 0) continue;
    if (edge.fromUnitId === edge.toUnitId) continue;
    addEdge(edge.fromUnitId, edge.toUnitId, edge.multiplier);
    addEdge(edge.toUnitId, edge.fromUnitId, 1 / edge.multiplier);
  }

  const visited = new Set<number>([fromUnitId]);
  const queue: Array<{ unitId: number; factor: number }> = [{ unitId: fromUnitId, factor: 1 }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const neighbors = adj.get(current.unitId) ?? [];
    for (const neighbor of neighbors) {
      if (visited.has(neighbor.nextId)) continue;
      const nextFactor = current.factor * neighbor.factor;
      if (neighbor.nextId === toUnitId) {
        return {
          ok: true,
          quantity: roundQuantity(quantity * nextFactor),
          factor: roundQuantity(nextFactor, 8),
        };
      }
      visited.add(neighbor.nextId);
      queue.push({ unitId: neighbor.nextId, factor: nextFactor });
    }
  }

  return {
    ok: false,
    error: 'Tidak ditemukan aturan konversi satuan yang menghubungkan satuan resep ke satuan dasar bahan.',
  };
}

export function toLocalDateTimeInputValue(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function isUnitCategoryConversionAllowed(
  fromCategory: 'weight' | 'volume' | 'count',
  toCategory: 'weight' | 'volume' | 'count',
): boolean {
  if (fromCategory === toCategory) return true;
  // Packaging / count units (e.g. bottle, pack, sachet) may map to weight/volume,
  // but physical weight <-> volume conversions without material density are invalid globally.
  if (
    (fromCategory === 'weight' && toCategory === 'volume') ||
    (fromCategory === 'volume' && toCategory === 'weight')
  ) {
    return false;
  }
  return true;
}

export function validateConversionPrecision(
  quantity: number,
  fromUnitId: number,
  toUnitId: number,
  conversions: readonly UnitConversionEdge[],
): { ok: true; quantity: number; factor: number } | { ok: false; error: string } {
  const converted = convertUnitQuantity(quantity, fromUnitId, toUnitId, conversions);
  if (!converted.ok) {
    return converted;
  }
  if (quantity > 0 && converted.quantity <= 0) {
    return {
      ok: false,
      error: 'Hasil konversi takaran terlalu kecil (membulat menjadi 0) untuk disimpan pada resep.',
    };
  }
  return converted;
}

export function validatePhoneNumber(
  raw: string,
): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: '' };
  }
  if (trimmed.length > 25 || !/^[0-9+\-\s().]+$/.test(trimmed)) {
    return {
      ok: false,
      error: 'Nomor telepon hanya boleh berisi angka, spasi, +, -, atau tanda kurung (maks. 25 karakter).',
    };
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 16) {
    return {
      ok: false,
      error: 'Nomor telepon harus memiliki 6–16 digit angka yang valid.',
    };
  }
  return { ok: true, value: trimmed };
}

export function validateTextMaxLength(
  value: unknown,
  label: string,
  maxLength: number,
): { ok: true; value: string } | { ok: false; error: string } {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length > maxLength) {
    return { ok: false, error: `${label} maksimal ${maxLength} karakter.` };
  }
  return { ok: true, value: clean };
}

export function canViewIngredientCost(permissions: readonly string[]): boolean {
  return (
    permissions.includes('hpp.view') ||
    permissions.includes('hpp.manage') ||
    permissions.includes('inventory.manage') ||
    permissions.includes('purchasing.view') ||
    permissions.includes('purchasing.manage')
  );
}

/**
 * Computes ingredient line cost in milli-IDR (1 IDR = 1000 milli-IDR) to avoid floating-point drift.
 */
export function computeLineCostMilliIdr(quantityInBaseUnit: number, costPerBaseMilliIdr: number): number {
  if (!Number.isFinite(quantityInBaseUnit) || quantityInBaseUnit <= 0) return 0;
  if (!Number.isFinite(costPerBaseMilliIdr) || costPerBaseMilliIdr <= 0) return 0;
  return Math.round(quantityInBaseUnit * costPerBaseMilliIdr);
}

export function milliIdrToIdr(milliIdr: number): number {
  if (!Number.isFinite(milliIdr) || milliIdr <= 0) return 0;
  return Math.round(milliIdr / 1000);
}

export function idrToMilliIdr(idr: number): number {
  if (!Number.isFinite(idr) || idr <= 0) return 0;
  return Math.round(idr * 1000);
}

export function computeGrossMargin(
  sellingPriceIdr: number,
  hppIdr: number,
): { grossProfitIdr: number; marginPercent: number } {
  const grossProfitIdr = Math.round(sellingPriceIdr - hppIdr);
  if (sellingPriceIdr <= 0) {
    return { grossProfitIdr, marginPercent: 0 };
  }
  const marginPercent = Math.round((grossProfitIdr / sellingPriceIdr) * 10000) / 100;
  return { grossProfitIdr, marginPercent };
}

export function determineRecipeVersionStatus(input: RecipeVersionStatusInput): 'active' | 'scheduled' {
  const refMs = input.referenceTime ? Date.parse(input.referenceTime) : Date.now();
  const effMs = Date.parse(input.effectiveFrom);
  if (!Number.isFinite(effMs)) return 'active';
  return effMs > refMs ? 'scheduled' : 'active';
}

export function formatIdr(amount: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(Math.round(amount));
}

const JAKARTA_YMD_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function getJakartaDateIso(date: Date = new Date()): string {
  return JAKARTA_YMD_FORMATTER.format(date);
}

export function getJakartaDateCompact(date: Date = new Date()): string {
  return getJakartaDateIso(date).replace(/-/g, '');
}

export function getJakartaDayUtcBounds(date: Date = new Date()): {
  dateYmd: string;
  startUtcIso: string;
  endUtcIso: string;
} {
  const dateYmd = getJakartaDateIso(date);
  const startMs = Date.parse(`${dateYmd}T00:00:00+07:00`);
  const endMs = startMs + 24 * 60 * 60 * 1000;
  return {
    dateYmd,
    startUtcIso: new Date(startMs).toISOString(),
    endUtcIso: new Date(endMs).toISOString(),
  };
}

