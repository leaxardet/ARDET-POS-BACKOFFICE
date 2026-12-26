import {
  Activity,
  BarChart3,
  BookOpen,
  Boxes,
  Calculator,
  ClipboardList,
  Coffee,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MonitorSmartphone,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Users,
  X,
} from 'lucide-react';
import { hasAnyPermission, type PermissionCode } from '../lib/rbac.ts';
import type { ActiveRoute, AuthUser } from '../types/foundation.ts';

interface NavItem {
  id: ActiveRoute;
  label: string;
  icon: typeof LayoutDashboard;
  requiredAny: PermissionCode[];
  phaseTag?: string;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    title: 'Utama',
    items: [
      {
        id: 'dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        requiredAny: ['dashboard.view', 'dashboard.full'],
      },
      {
        id: 'pos',
        label: 'Point of Sale (POS)',
        icon: MonitorSmartphone,
        requiredAny: ['pos.access'],
      },
    ],
  },
  {
    title: 'Master & Operasional',
    items: [
      {
        id: 'products',
        label: 'Produk & Kategori',
        icon: Coffee,
        requiredAny: ['products.view', 'products.manage'],
      },
      {
        id: 'recipes',
        label: 'Resep',
        icon: ClipboardList,
        requiredAny: ['recipes.view', 'recipes.manage'],
      },
      {
        id: 'inventory',
        label: 'Stok & Bahan Baku',
        icon: Boxes,
        requiredAny: ['inventory.view', 'inventory.manage', 'inventory.opname'],
      },
      {
        id: 'purchasing',
        label: 'Supplier & PO',
        icon: ShoppingBag,
        requiredAny: ['purchasing.view', 'purchasing.manage'],
      },
    ],
  },
  {
    title: 'Keuangan & Analitik',
    items: [
      {
        id: 'hpp',
        label: 'HPP Produk',
        icon: Calculator,
        requiredAny: ['hpp.view', 'hpp.manage'],
      },
      {
        id: 'finance',
        label: 'Keuangan',
        icon: BookOpen,
        requiredAny: ['finance.view', 'finance.manage'],
      },
      {
        id: 'reports',
        label: 'Laporan',
        icon: BarChart3,
        requiredAny: ['reports.view', 'reports.financial'],
      },
    ],
  },
  {
    title: 'Sistem & Keamanan',
    items: [
      {
        id: 'employees',
        label: 'Karyawan & Akses',
        icon: Users,
        requiredAny: ['users.view', 'users.manage'],
      },
      {
        id: 'audit',
        label: 'Audit Log',
        icon: Activity,
        requiredAny: ['audit.view'],
      },
      {
        id: 'settings',
        label: 'Pengaturan & Backup',
        icon: Settings,
        requiredAny: ['settings.manage'],
      },
    ],
  },
];

export function Sidebar({
  user,
  outletName,
  activeRoute,
  onNavigate,
  onOpenChangePassword,
  onLogout,
  mobileOpen,
  onCloseMobile,
}: {
  user: AuthUser;
  outletName: string;
  activeRoute: ActiveRoute;
  onNavigate: (route: ActiveRoute) => void;
  onOpenChangePassword: () => void;
  onLogout: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const content = (
    <aside
      aria-label="Navigasi Backoffice"
      className="glass-chrome flex h-full md:sticky md:top-4 md:max-h-[calc(100vh-2rem)] md:overflow-y-auto w-[272px] flex-col justify-between rounded-none md:rounded-[24px] p-4"
    >
      <div>
        <div className="flex items-center justify-between px-2 pb-3.5 border-b border-slate-900/[0.06]">
          <div>
            <span className="font-display text-lg font-bold tracking-tight text-slate-900">
              {outletName}
            </span>
            <p className="mt-0.5 text-xs text-slate-500">ARDET · POS &amp; Backoffice</p>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Tutup menu navigasi"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 md:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="mt-3 space-y-3">
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter((item) =>
              hasAnyPermission(user.permissions, item.requiredAny),
            );
            if (visibleItems.length === 0) return null;

            return (
              <div key={group.title}>
                <p className="px-2.5 text-[11px] font-medium text-slate-400">{group.title}</p>
                <div className="mt-1 space-y-0.5">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeRoute === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onNavigate(item.id);
                          onCloseMobile();
                        }}
                        className={`flex min-h-[38px] w-full items-center justify-between gap-2 rounded-[14px] px-3 py-1.5 text-left text-sm font-medium transition-colors duration-150 ${
                          isActive
                            ? 'glass-btn-primary'
                            : 'text-slate-700 hover:bg-white/65 hover:text-slate-900 active:scale-[0.985]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.phaseTag && (
                          <span
                            className={`text-[11px] shrink-0 ${
                              isActive ? 'text-teal-100' : 'text-slate-400'
                            }`}
                          >
                            {item.phaseTag}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>
      </div>

      <div className="mt-4 border-t border-slate-900/[0.06] pt-3.5">
        <div className="flex items-center gap-3 px-2 pb-3">
          <div
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-teal-600 to-sky-600 text-xs font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_4px_10px_-3px_rgba(13,148,136,0.35)]"
          >
            {user.fullName
              .split(/\s+/)
              .slice(0, 2)
              .map((part) => part[0]?.toUpperCase() ?? '')
              .join('')}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-900">{user.fullName}</p>
            <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
              <ShieldCheck className="h-3 w-3 text-teal-700 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {user.roles && user.roles.length > 1
                  ? user.roles.map((r) => r.name).join(' + ')
                  : user.roleName}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums shrink-0">{user.permissions.length} izin</span>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              onOpenChangePassword();
              onCloseMobile();
            }}
            className="glass-btn-secondary flex min-h-[38px] w-full items-center justify-center gap-2 rounded-[14px] px-3 py-2 text-xs font-medium hover:text-teal-800"
          >
            <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Ubah Kata Sandi</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="glass-btn-secondary flex min-h-[40px] w-full items-center justify-center gap-2 rounded-[14px] px-3 py-2 text-sm font-medium hover:text-red-700"
          >
            <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Keluar</span>
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden md:block shrink-0">{content}</div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <div
            className="fixed inset-0 bg-slate-900/35 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
