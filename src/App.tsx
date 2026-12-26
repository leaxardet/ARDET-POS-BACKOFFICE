import { useCallback, useEffect, useState } from 'react';
import { Menu } from 'lucide-react';
import { api, setAuthToken } from './api/client.ts';
import { hasAnyPermission } from './lib/rbac.ts';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { ErrorBanner, GlassPanel, SkeletonRows } from './components/LiquidGlass.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { AuditLogPage } from './pages/AuditLogPage.tsx';
import { AuthScreen } from './pages/AuthScreen.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { EmployeesPage } from './pages/EmployeesPage.tsx';
import { FinancePage } from './pages/FinancePage.tsx';
import { HppPage } from './pages/HppPage.tsx';
import { InventoryMasterPage } from './pages/InventoryMasterPage.tsx';
import { PosShellPage } from './pages/PosShellPage.tsx';
import { ProductsPage } from './pages/ProductsPage.tsx';
import { PurchasingMasterPage } from './pages/PurchasingMasterPage.tsx';
import { RecipesPage } from './pages/RecipesPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsBackupPage } from './pages/SettingsBackupPage.tsx';
import type { ActiveRoute, AuthUser } from './types/foundation.ts';

const ROUTE_LABELS: Record<ActiveRoute, string> = {
  dashboard: 'Dashboard',
  pos: 'Point of Sale (POS)',
  products: 'Produk & Kategori',
  recipes: 'Resep',
  inventory: 'Bahan Baku & Stok',
  purchasing: 'Purchasing & Supplier',
  hpp: 'HPP Produk',
  finance: 'Keuangan & Akuntansi',
  reports: 'Laporan',
  employees: 'Karyawan & Akses',
  audit: 'Audit Log',
  settings: 'Pengaturan & Backup',
};

function getRouteFromHash(): ActiveRoute {
  if (typeof window === 'undefined') return 'dashboard';
  const raw = window.location.hash.replace(/^#\/?/, '') as ActiveRoute;
  return raw in ROUTE_LABELS ? raw : 'dashboard';
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [needsOwnerSetup, setNeedsOwnerSetup] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [outletName, setOutletName] = useState('Gavii');
  const [activeRoute, setActiveRoute] = useState<ActiveRoute>(() => getRouteFromHash());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);

  const navigateRoute = useCallback((route: ActiveRoute) => {
    setActiveRoute(route);
    if (typeof window !== 'undefined' && window.location.hash !== `#${route}`) {
      window.location.hash = `#${route}`;
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setActiveRoute(getRouteFromHash());
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const refreshOutletSettings = useCallback(async () => {
    try {
      const res = await api.getSettings();
      if (res.settings['outlet_name']) {
        setOutletName(res.settings['outlet_name']);
      }
    } catch {
      // Non-blocking
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      const status = await api.getBootstrapStatus();
      setNeedsOwnerSetup(status.needsOwnerSetup);
      if (!status.needsOwnerSetup) {
        try {
          const meRes = await api.me();
          setUser(meRes.user);
          void refreshOutletSettings();
        } catch {
          setUser(null);
        }
      } else {
        setUser(null);
      }
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Gagal menghubungi server.');
    } finally {
      setBooting(false);
    }
  }, [refreshOutletSettings]);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (!user) return;
    const onFocus = () => {
      void refreshOutletSettings();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [user, refreshOutletSettings]);

  function handleAuthenticated(authUser: AuthUser) {
    setUser(authUser);
    setNeedsOwnerSetup(false);
    navigateRoute(getRouteFromHash());
    void refreshOutletSettings();
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      // Ignore logout network error when clearing client session
    } finally {
      setAuthToken(null);
      setUser(null);
      setChangePasswordOpen(false);
      navigateRoute('dashboard');
      void loadBootstrap();
    }
  }

  function handleDatabaseRestored(sessionStillValid: boolean) {
    if (!sessionStillValid) {
      setAuthToken(null);
      setUser(null);
      navigateRoute('dashboard');
      void loadBootstrap();
      return;
    }
    void refreshOutletSettings();
    void api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        setAuthToken(null);
        setUser(null);
      });
  }

  if (booting) {
    return (
      <main className="glass-canvas flex min-h-screen items-center justify-center p-6">
        <GlassPanel className="w-full max-w-md p-6">
          <SkeletonRows rows={4} />
        </GlassPanel>
      </main>
    );
  }

  if (bootError) {
    return (
      <main className="glass-canvas flex min-h-screen items-center justify-center p-6">
        <div className="w-full max-w-md space-y-4">
          <ErrorBanner message={bootError} />
          <button
            type="button"
            onClick={() => void loadBootstrap()}
            className="min-h-[42px] w-full rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white"
          >
            Coba Lagi
          </button>
        </div>
      </main>
    );
  }

  if (!user) {
    return <AuthScreen needsOwnerSetup={needsOwnerSetup} onAuthenticated={handleAuthenticated} />;
  }

  if (activeRoute === 'pos' && hasAnyPermission(user.permissions, ['pos.access'])) {
    return (
      <>
        <PosShellPage
          user={user}
          outletName={outletName}
          onExitPos={() => navigateRoute('dashboard')}
          onOpenChangePassword={() => setChangePasswordOpen(true)}
        />
        <ChangePasswordModal open={changePasswordOpen} onClose={() => setChangePasswordOpen(false)} />
      </>
    );
  }

  return (
    <div className="glass-canvas min-h-screen p-3 sm:p-5">
      <div className="mx-auto flex max-w-[1440px] gap-5">
        <Sidebar
          user={user}
          outletName={outletName}
          activeRoute={activeRoute}
          onNavigate={navigateRoute}
          onOpenChangePassword={() => setChangePasswordOpen(true)}
          onLogout={() => void handleLogout()}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="min-w-0 flex-1 space-y-5">
          <header className="glass-chrome flex items-center justify-between gap-4 rounded-[20px] px-4 py-2.5 sm:px-5 sm:py-3 md:sticky md:top-4 md:z-20">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Buka menu navigasi"
                className="glass-btn-secondary rounded-xl p-2 md:hidden shrink-0"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="text-sm text-slate-500 truncate">
                <span>{outletName}</span>
                <span className="mx-2 text-slate-400" aria-hidden="true">
                  /
                </span>
                <span className="font-semibold text-slate-900">{ROUTE_LABELS[activeRoute]}</span>
              </div>
            </div>

            <div className="hidden sm:flex items-center gap-2 text-xs text-slate-600 shrink-0 whitespace-nowrap">
              <span>{user.fullName}</span>
              <span className="text-slate-400" aria-hidden="true">·</span>
              <span className="font-semibold text-teal-800">
                {user.roles && user.roles.length > 1
                  ? user.roles.map((r) => r.name).join(' + ')
                  : user.roleName}
              </span>
            </div>
          </header>

          <main>
            {activeRoute === 'dashboard' && (
              <DashboardPage user={user} onNavigate={navigateRoute} />
            )}
            {activeRoute === 'employees' &&
              (hasAnyPermission(user.permissions, ['users.view', 'users.manage']) ? (
                <EmployeesPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Manajemen Karyawan." />
              ))}
            {activeRoute === 'audit' &&
              (hasAnyPermission(user.permissions, ['audit.view']) ? (
                <AuditLogPage />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Audit Log." />
              ))}
            {activeRoute === 'settings' &&
              (hasAnyPermission(user.permissions, ['settings.manage']) ? (
                <SettingsBackupPage
                  onOutletUpdated={() => void refreshOutletSettings()}
                  onDatabaseRestored={handleDatabaseRestored}
                />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Pengaturan & Backup." />
              ))}
            {activeRoute === 'products' &&
              (hasAnyPermission(user.permissions, ['products.view', 'products.manage']) ? (
                <ProductsPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Produk & Kategori." />
              ))}
            {activeRoute === 'recipes' &&
              (hasAnyPermission(user.permissions, ['recipes.view', 'recipes.manage']) ? (
                <RecipesPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Manajemen Resep." />
              ))}
            {activeRoute === 'inventory' &&
              (hasAnyPermission(user.permissions, ['inventory.view', 'inventory.manage', 'inventory.opname']) ? (
                <InventoryMasterPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Bahan Baku & Satuan." />
              ))}
            {activeRoute === 'purchasing' &&
              (hasAnyPermission(user.permissions, ['purchasing.view', 'purchasing.manage']) ? (
                <PurchasingMasterPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Master Supplier & Purchasing." />
              ))}
            {activeRoute === 'hpp' &&
              (hasAnyPermission(user.permissions, ['hpp.view', 'hpp.manage']) ? (
                <HppPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Manajemen HPP Produk." />
              ))}
            {activeRoute === 'finance' &&
              (hasAnyPermission(user.permissions, ['finance.view', 'finance.manage']) ? (
                <FinancePage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Keuangan & Akuntansi." />
              ))}
            {activeRoute === 'reports' &&
              (hasAnyPermission(user.permissions, ['reports.view', 'reports.financial']) ? (
                <ReportsPage currentUser={user} />
              ) : (
                <ErrorBanner message="Anda tidak memiliki izin untuk mengakses Laporan." />
              ))}
          </main>
        </div>
      </div>

      <ChangePasswordModal open={changePasswordOpen} onClose={() => setChangePasswordOpen(false)} />
    </div>
  );
}
