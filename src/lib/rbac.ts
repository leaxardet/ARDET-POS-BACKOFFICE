export type RoleCode = 'owner' | 'admin' | 'manager' | 'kasir' | 'inventory_staff';

export type PermissionCode =
  | 'dashboard.view'
  | 'dashboard.full'
  | 'pos.access'
  | 'pos.refund'
  | 'pos.shift'
  | 'products.view'
  | 'products.manage'
  | 'recipes.view'
  | 'recipes.manage'
  | 'inventory.view'
  | 'inventory.manage'
  | 'inventory.opname'
  | 'purchasing.view'
  | 'purchasing.manage'
  | 'hpp.view'
  | 'hpp.manage'
  | 'finance.view'
  | 'finance.manage'
  | 'finance.journal_manual'
  | 'reports.view'
  | 'reports.financial'
  | 'users.view'
  | 'users.manage'
  | 'audit.view'
  | 'settings.manage';

export interface RoleDefinition {
  code: RoleCode;
  name: string;
  description: string;
}

export interface PermissionDefinition {
  code: PermissionCode;
  module: string;
  label: string;
  description: string;
  sensitive?: boolean;
}

export interface UserPermissionOverride {
  permissionCode: PermissionCode;
  granted: boolean;
}

export const ROLES_CATALOG: RoleDefinition[] = [
  {
    code: 'owner',
    name: 'Owner',
    description: 'Mengawasi performa bisnis, keuangan, laporan, dan pengaturan penting.',
  },
  {
    code: 'admin',
    name: 'Admin',
    description: 'Mengelola data dan konfigurasi Backoffice sesuai izin yang diberikan.',
  },
  {
    code: 'manager',
    name: 'Manager',
    description: 'Memantau operasional, penjualan, shift, persediaan, dan laporan operasional.',
  },
  {
    code: 'kasir',
    name: 'Kasir',
    description: 'Melayani transaksi, pembayaran, struk, dan aktivitas shift kasir.',
  },
  {
    code: 'inventory_staff',
    name: 'Inventory Staff',
    description: 'Mengelola penerimaan barang, pergerakan stok, stock opname, dan data persediaan.',
  },
];

export const PERMISSIONS_CATALOG: PermissionDefinition[] = [
  {
    code: 'dashboard.view',
    module: 'Dashboard',
    label: 'Lihat Dashboard Ringkas',
    description: 'Akses ringkasan operasional sesuai role.',
  },
  {
    code: 'dashboard.full',
    module: 'Dashboard',
    label: 'Lihat Dashboard Analitik Lengkap',
    description: 'Akses seluruh KPI omzet, margin, pengeluaran, dan tren bisnis.',
    sensitive: true,
  },
  {
    code: 'pos.access',
    module: 'POS',
    label: 'Akses Terminal POS',
    description: 'Membuat pesanan, memilih varian/modifier, dan menyelesaikan pembayaran.',
  },
  {
    code: 'pos.shift',
    module: 'POS',
    label: 'Kelola Shift Kasir',
    description: 'Membuka shift, mencatat kas awal, dan menutup shift dengan rekonsiliasi.',
  },
  {
    code: 'pos.refund',
    module: 'POS',
    label: 'Otorisasi Void & Refund',
    description: 'Melakukan pembatalan atau refund transaksi selesai dengan alasan tercatat.',
    sensitive: true,
  },
  {
    code: 'products.view',
    module: 'Produk & Kategori',
    label: 'Lihat Produk & Harga',
    description: 'Melihat daftar produk, kategori, varian, dan status ketersediaan.',
  },
  {
    code: 'products.manage',
    module: 'Produk & Kategori',
    label: 'Kelola Produk & Harga',
    description: 'Membuat, mengubah, mengarsipkan produk, kategori, varian, dan harga.',
  },
  {
    code: 'recipes.view',
    module: 'Resep',
    label: 'Lihat Resep Produk',
    description: 'Melihat komposisi bahan dan versi resep.',
  },
  {
    code: 'recipes.manage',
    module: 'Resep',
    label: 'Kelola Resep & Versi',
    description: 'Membuat dan memperbarui takaran resep dan versi berlaku.',
  },
  {
    code: 'inventory.view',
    module: 'Persediaan',
    label: 'Lihat Stok Bahan',
    description: 'Melihat sisa stok bahan baku dan status stok menipis.',
  },
  {
    code: 'inventory.manage',
    module: 'Persediaan',
    label: 'Kelola Bahan & Mutasi Stok',
    description: 'Mengelola master bahan, satuan, stok masuk/keluar, dan penyesuaian.',
  },
  {
    code: 'inventory.opname',
    module: 'Persediaan',
    label: 'Lakukan Stock Opname',
    description: 'Mencatat stok fisik dan selisih stok sistem.',
  },
  {
    code: 'purchasing.view',
    module: 'Purchasing',
    label: 'Lihat Pembelian & Supplier',
    description: 'Melihat daftar supplier, purchase order, dan penerimaan barang.',
  },
  {
    code: 'purchasing.manage',
    module: 'Purchasing',
    label: 'Kelola Pembelian & Penerimaan',
    description: 'Membuat PO, mengelola supplier, dan mengonfirmasi penerimaan barang.',
  },
  {
    code: 'hpp.view',
    module: 'HPP',
    label: 'Lihat HPP & Margin',
    description: 'Melihat rincian biaya bahan per produk dan histori HPP.',
  },
  {
    code: 'hpp.manage',
    module: 'HPP',
    label: 'Kelola Perhitungan HPP',
    description: 'Meninjau ulang dan mengunci snapshot perhitungan HPP.',
    sensitive: true,
  },
  {
    code: 'finance.view',
    module: 'Keuangan',
    label: 'Lihat Ringkasan Keuangan',
    description: 'Melihat kas, pemasukan, dan pengeluaran dasar.',
  },
  {
    code: 'finance.manage',
    module: 'Keuangan',
    label: 'Kelola Akun & Pencatatan Keuangan',
    description: 'Mengelola Chart of Accounts, kas/rekening, dan transaksi keuangan.',
    sensitive: true,
  },
  {
    code: 'finance.journal_manual',
    module: 'Keuangan',
    label: 'Buat Jurnal Manual & Pembalikan',
    description: 'Memposting jurnal manual atau jurnal pembalik yang diaudit.',
    sensitive: true,
  },
  {
    code: 'reports.view',
    module: 'Laporan',
    label: 'Lihat Laporan Operasional',
    description: 'Melihat laporan penjualan shift, stok, atau ringkasan harian.',
  },
  {
    code: 'reports.financial',
    module: 'Laporan',
    label: 'Lihat Laporan Keuangan Lengkap',
    description: 'Mengakses buku besar, neraca saldo, laba rugi, neraca, dan arus kas.',
    sensitive: true,
  },
  {
    code: 'users.view',
    module: 'Manajemen Pengguna',
    label: 'Lihat Daftar Pengguna',
    description: 'Melihat daftar akun staf dan role.',
    sensitive: true,
  },
  {
    code: 'users.manage',
    module: 'Manajemen Pengguna',
    label: 'Kelola Pengguna & Permission',
    description: 'Membuat akun staf, mengubah role, status aktif, dan izin granular.',
    sensitive: true,
  },
  {
    code: 'audit.view',
    module: 'Audit Log',
    label: 'Lihat Audit Log',
    description: 'Menelusuri jejak aktivitas dan perubahan data sensitif.',
    sensitive: true,
  },
  {
    code: 'settings.manage',
    module: 'Pengaturan',
    label: 'Kelola Pengaturan & Backup',
    description: 'Mengubah konfigurasi outlet, pajak, serta menjalankan backup & restore.',
    sensitive: true,
  },
];

const ALL_PERMISSION_CODES: PermissionCode[] = PERMISSIONS_CATALOG.map((p) => p.code);

/**
 * Default permission mapping aligned with PRD Section 3.2 (Matriks akses awal).
 * Notice Admin intentionally does NOT receive users.manage, settings.manage, or
 * finance.journal_manual automatically unless explicitly granted by Owner.
 */
export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, PermissionCode[]> = {
  owner: [...ALL_PERMISSION_CODES],
  admin: [
    'dashboard.view',
    'dashboard.full',
    'pos.access',
    'pos.shift',
    'pos.refund',
    'products.view',
    'products.manage',
    'recipes.view',
    'recipes.manage',
    'inventory.view',
    'inventory.manage',
    'inventory.opname',
    'purchasing.view',
    'purchasing.manage',
    'hpp.view',
    'hpp.manage',
    'finance.view',
    'finance.manage',
    'reports.view',
    'reports.financial',
    'users.view',
  ],
  manager: [
    'dashboard.view',
    'dashboard.full',
    'pos.access',
    'pos.shift',
    'pos.refund',
    'products.view',
    'products.manage',
    'recipes.view',
    'recipes.manage',
    'inventory.view',
    'inventory.manage',
    'inventory.opname',
    'purchasing.view',
    'purchasing.manage',
    'hpp.view',
    'finance.view',
    'reports.view',
  ],
  kasir: ['dashboard.view', 'pos.access', 'pos.shift', 'products.view', 'inventory.view', 'reports.view'],
  inventory_staff: [
    'dashboard.view',
    'inventory.view',
    'inventory.manage',
    'inventory.opname',
    'purchasing.view',
    'purchasing.manage',
    'reports.view',
  ],
};

export function resolveEffectivePermissions(
  rolePermissions: PermissionCode[],
  overrides: UserPermissionOverride[],
): PermissionCode[] {
  const effective = new Set<PermissionCode>(rolePermissions);

  for (const override of overrides) {
    if (override.granted) {
      effective.add(override.permissionCode);
    } else {
      effective.delete(override.permissionCode);
    }
  }

  return Array.from(effective).sort();
}

export function resolveMultiRolePermissions(
  roleCodes: readonly RoleCode[],
  overrides: UserPermissionOverride[],
): PermissionCode[] {
  const combinedRolePerms = new Set<PermissionCode>();
  for (const code of roleCodes) {
    for (const perm of DEFAULT_ROLE_PERMISSIONS[code] ?? []) {
      combinedRolePerms.add(perm);
    }
  }
  return resolveEffectivePermissions(Array.from(combinedRolePerms), overrides);
}

export function hasPermission(userPermissions: readonly string[], required: PermissionCode): boolean {
  return userPermissions.includes(required);
}

export function hasAnyPermission(
  userPermissions: readonly string[],
  requiredList: readonly PermissionCode[],
): boolean {
  return requiredList.some((perm) => userPermissions.includes(perm));
}

export function isValidRoleCode(value: unknown): value is RoleCode {
  return (
    value === 'owner' ||
    value === 'admin' ||
    value === 'manager' ||
    value === 'kasir' ||
    value === 'inventory_staff'
  );
}

export function isValidPermissionCode(value: unknown): value is PermissionCode {
  return typeof value === 'string' && ALL_PERMISSION_CODES.includes(value as PermissionCode);
}
