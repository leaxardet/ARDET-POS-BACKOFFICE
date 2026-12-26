import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  Search,
  Shield,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { api } from '../api/client.ts';
import {
  ConfirmModal,
  EmptyState,
  ErrorBanner,
  GlassPanel,
  SkeletonRows,
  SuccessBanner,
} from '../components/LiquidGlass.tsx';
import { hasPermission, type PermissionCode, type RoleCode } from '../lib/rbac.ts';
import { validateEmail, validatePasswordStrength, validateUsername } from '../lib/userValidation.ts';
import type { AuthUser, ManagedUser, PermissionItem, RoleItem } from '../types/foundation.ts';

type EmployeeSortKey = 'fullName' | 'roleName' | 'isActive';

function isOwnerUser(user: Pick<AuthUser | ManagedUser, 'roleCode' | 'roles'>): boolean {
  return user.roleCode === 'owner' || (user.roles?.some((r) => r.code === 'owner') ?? false);
}

export function EmployeesPage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'users.manage');
  const actorIsOwner = isOwnerUser(currentUser);

  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [permissions, setPermissions] = useState<PermissionItem[]>([]);
  const [defaultByRole, setDefaultByRole] = useState<Record<string, PermissionCode[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<EmployeeSortKey>('fullName');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const pageSize = 10;

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newFullName, setNewFullName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [newRole, setNewRole] = useState<RoleCode>('kasir');
  const [newExtraRoles, setNewExtraRoles] = useState<RoleCode[]>([]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [editingUser, setEditingUser] = useState<ManagedUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<RoleCode>('kasir');
  const [editExtraRoles, setEditExtraRoles] = useState<RoleCode[]>([]);
  const [editPassword, setEditPassword] = useState('');
  const [showEditPassword, setShowEditPassword] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [permTarget, setPermTarget] = useState<ManagedUser | null>(null);
  const [overrideDraft, setOverrideDraft] = useState<Map<PermissionCode, 'inherit' | 'allow' | 'deny'>>(
    new Map(),
  );
  const [permError, setPermError] = useState<string | null>(null);

  const [toggleTarget, setToggleTarget] = useState<ManagedUser | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, rRes] = await Promise.all([api.getUsers(), api.getRolesAndPermissions()]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setPermissions(rRes.permissions);
      setDefaultByRole(rRes.defaultPermissionsByRole);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data karyawan.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const anyOpen = showCreateModal || Boolean(editingUser) || Boolean(permTarget);
    if (!anyOpen) return;

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || submitting) return;
      if (permTarget) {
        setPermTarget(null);
        setPermError(null);
      } else if (editingUser) {
        setEditingUser(null);
        setEditError(null);
      } else if (showCreateModal) {
        setShowCreateModal(false);
        setCreateError(null);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showCreateModal, editingUser, permTarget, submitting]);

  const filteredAndSortedUsers = useMemo(() => {
    const filtered = users.filter((u) => {
      const userRoleCodes = u.roles?.map((r) => r.code) ?? [u.roleCode];
      const matchesRole = roleFilter === 'all' || userRoleCodes.includes(roleFilter as RoleCode);
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        u.fullName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q);
      return matchesRole && matchesSearch;
    });

    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'fullName') {
        cmp = a.fullName.localeCompare(b.fullName, 'id');
      } else if (sortBy === 'roleName') {
        cmp = a.roleName.localeCompare(b.roleName, 'id');
      } else {
        cmp = Number(b.isActive) - Number(a.isActive);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [users, roleFilter, search, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSortedUsers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedUsers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredAndSortedUsers.slice(start, start + pageSize);
  }, [filteredAndSortedUsers, safePage]);

  const permissionsByModule = useMemo(() => {
    const groups = new Map<string, PermissionItem[]>();
    for (const perm of permissions) {
      const list = groups.get(perm.module) ?? [];
      list.push(perm);
      groups.set(perm.module, list);
    }
    return Array.from(groups.entries());
  }, [permissions]);

  const assignableRoles = useMemo(
    () => roles.filter((r) => actorIsOwner || r.code !== 'owner'),
    [roles, actorIsOwner],
  );

  function toggleSort(col: EmployeeSortKey) {
    setPage(1);
    if (sortBy === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir('asc');
    }
  }

  function renderSortIcon(col: EmployeeSortKey) {
    if (sortBy !== col) return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
    );
  }

  function toggleExtraRole(list: RoleCode[], setList: (next: RoleCode[]) => void, code: RoleCode) {
    if (list.includes(code)) {
      setList(list.filter((c) => c !== code));
    } else {
      setList([...list, code]);
    }
  }

  function openCreateModal() {
    setCreateError(null);
    setError(null);
    setSuccess(null);
    setShowNewPassword(false);
    const defaultRole = assignableRoles.some((r) => r.code === 'kasir')
      ? 'kasir'
      : (assignableRoles[0]?.code ?? 'kasir');
    setNewRole(defaultRole);
    setNewExtraRoles([]);
    setShowCreateModal(true);
  }

  function closeCreateModal() {
    if (submitting) return;
    setShowCreateModal(false);
    setCreateError(null);
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setCreateError(null);
    setError(null);
    setSuccess(null);

    const cleanName = newFullName.trim();
    const cleanUsername = newUsername.trim().toLowerCase();
    const cleanEmail = newEmail.trim().toLowerCase();

    if (cleanName.length < 2) {
      setCreateError('Nama lengkap minimal 2 karakter.');
      return;
    }
    const uCheck = validateUsername(cleanUsername);
    if (!uCheck.valid) {
      setCreateError(uCheck.error ?? 'Format username tidak valid.');
      return;
    }
    const eCheck = validateEmail(cleanEmail);
    if (!eCheck.valid) {
      setCreateError(eCheck.error ?? 'Format email tidak valid.');
      return;
    }
    const pCheck = validatePasswordStrength(newPassword);
    if (!pCheck.valid) {
      setCreateError(pCheck.error ?? 'Kata sandi minimal 8 karakter.');
      return;
    }

    setSubmitting(true);
    try {
      const combinedRoles = [newRole, ...newExtraRoles.filter((r) => r !== newRole)];
      await api.createUser({
        fullName: cleanName,
        username: cleanUsername,
        email: cleanEmail,
        password: newPassword,
        roleCode: newRole,
        roleCodes: combinedRoles,
      });
      setShowCreateModal(false);
      setNewFullName('');
      setNewUsername('');
      setNewEmail('');
      setNewPassword('');
      setShowNewPassword(false);
      setNewRole('kasir');
      setNewExtraRoles([]);
      setCreateError(null);
      setSuccess(`Akun @${cleanUsername} berhasil dibuat dan tercatat di audit log.`);
      await loadData();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Gagal membuat akun pengguna.');
    } finally {
      setSubmitting(false);
    }
  }

  function openEditModal(user: ManagedUser) {
    setEditError(null);
    setError(null);
    setSuccess(null);
    setEditingUser(user);
    setEditName(user.fullName);
    setEditRole(user.roleCode);
    const extras = (user.roles ?? []).map((r) => r.code).filter((c) => c !== user.roleCode);
    setEditExtraRoles(extras);
    setEditPassword('');
    setShowEditPassword(false);
  }

  function closeEditModal() {
    if (submitting) return;
    setEditingUser(null);
    setEditError(null);
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setEditError(null);
    setError(null);
    setSuccess(null);

    const cleanName = editName.trim();
    if (cleanName.length < 2) {
      setEditError('Nama lengkap minimal 2 karakter.');
      return;
    }
    if (editPassword.length > 0) {
      const pCheck = validatePasswordStrength(editPassword);
      if (!pCheck.valid) {
        setEditError(pCheck.error ?? 'Kata sandi baru minimal 8 karakter.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const combinedRoles = [editRole, ...editExtraRoles.filter((r) => r !== editRole)];
      await api.updateUser(editingUser.id, {
        fullName: cleanName,
        roleCode: editRole,
        roleCodes: combinedRoles,
        newPassword: editPassword || undefined,
      });
      const updatedUsername = editingUser.username;
      setEditingUser(null);
      setEditError(null);
      setSuccess(`Data akun @${updatedUsername} berhasil diperbarui.`);
      await loadData();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Gagal memperbarui akun.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmToggleActive() {
    if (!toggleTarget) return;
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      await api.updateUser(toggleTarget.id, { isActive: !toggleTarget.isActive });
      setSuccess(
        `Akun @${toggleTarget.username} berhasil ${!toggleTarget.isActive ? 'diaktifkan' : 'dinonaktifkan'}.`,
      );
      setToggleTarget(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengubah status akun.');
      setToggleTarget(null);
    } finally {
      setSubmitting(false);
    }
  }

  function openPermissionModal(user: ManagedUser) {
    setPermError(null);
    setError(null);
    setSuccess(null);
    const draft = new Map<PermissionCode, 'inherit' | 'allow' | 'deny'>();
    for (const perm of permissions) {
      draft.set(perm.code, 'inherit');
    }
    for (const ov of user.overrides) {
      draft.set(ov.permissionCode, ov.granted ? 'allow' : 'deny');
    }
    setOverrideDraft(draft);
    setPermTarget(user);
  }

  function closePermissionModal() {
    if (submitting) return;
    setPermTarget(null);
    setPermError(null);
  }

  async function handleSavePermissions() {
    if (!permTarget) return;
    setSubmitting(true);
    setPermError(null);
    setError(null);
    setSuccess(null);
    try {
      const overrides: Array<{ permissionCode: PermissionCode; granted: boolean }> = [];
      for (const [code, mode] of overrideDraft.entries()) {
        if (mode === 'allow') overrides.push({ permissionCode: code, granted: true });
        if (mode === 'deny') overrides.push({ permissionCode: code, granted: false });
      }
      await api.updateUserPermissions(permTarget.id, overrides);
      const updatedUsername = permTarget.username;
      setPermTarget(null);
      setPermError(null);
      setSuccess(`Izin granular untuk @${updatedUsername} berhasil diperbarui.`);
      await loadData();
    } catch (err) {
      setPermError(err instanceof Error ? err.message : 'Gagal memperbarui permission.');
    } finally {
      setSubmitting(false);
    }
  }

  const normalizedUsernamePreview = newUsername.trim().toLowerCase();
  const hasUsernameSpace = /\s/.test(newUsername);
  const showUsernameHint =
    newUsername.length > 0 && (hasUsernameSpace || normalizedUsernamePreview !== newUsername);

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Karyawan &amp; Kontrol Akses Granular</h1>
            <p className="mt-1 text-sm text-slate-600">
              Kelola akun staf, penetapan multi-role (PRD Bab 8.1), serta pembatasan atau penambahan izin per
              pengguna.
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              onClick={openCreateModal}
              className="glass-btn-primary inline-flex min-h-[42px] items-center justify-center gap-2 rounded-2xl px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Tambah Karyawan</span>
            </button>
          )}
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Cari karyawan"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari nama, username, atau email..."
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 pl-9 pr-3.5 text-sm text-slate-900 outline-none focus:border-teal-600"
            />
          </div>
          <select
            aria-label="Filter role"
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setPage(1);
            }}
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-800 outline-none focus:border-teal-600"
          >
            <option value="all">Semua Role</option>
            {roles.map((r) => (
              <option key={r.code} value={r.code}>
                {r.name}
              </option>
            ))}
          </select>
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}

      <GlassPanel className="overflow-hidden p-6">
        {loading ? (
          <SkeletonRows rows={4} />
        ) : filteredAndSortedUsers.length === 0 ? (
          <EmptyState
            title="Tidak ada akun yang cocok"
            description="Coba ubah kata kunci pencarian atau filter role, atau tambahkan akun staf baru."
          />
        ) : (
          <>
            <div className="space-y-3 lg:hidden">
              {paginatedUsers.map((u) => {
                const extraRoleNames = (u.roles ?? [])
                  .filter((r) => r.code !== u.roleCode)
                  .map((r) => r.name);
                const protectedOwnerRow = isOwnerUser(u) && !actorIsOwner;
                return (
                  <div
                    key={u.id}
                    className="rounded-2xl border border-slate-200/80 bg-white/75 p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{u.fullName}</p>
                        <p className="truncate text-xs text-slate-500">
                          @{u.username} · {u.email}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${
                          u.isActive ? 'text-emerald-700' : 'text-red-700'
                        }`}
                      >
                        {u.isActive ? (
                          <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {u.isActive ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                      <span className="font-medium text-slate-800">
                        {u.roleName}
                        {extraRoleNames.length > 0 ? ` + ${extraRoleNames.join(', ')}` : ''}
                      </span>
                      <span className="font-mono text-slate-800 tabular-nums">
                        {u.effectivePermissions.length} izin
                      </span>
                      {u.overrides.length > 0 && (
                        <span className="text-teal-800">· {u.overrides.length} kustom</span>
                      )}
                    </div>

                    {canManage && (
                      <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3">
                        {protectedOwnerRow ? (
                          <span className="text-xs font-medium text-slate-400">Hanya Owner</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => openPermissionModal(u)}
                              className="glass-btn-secondary inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                            >
                              <Shield className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                              <span>Atur Izin</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              className="glass-btn-secondary inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                            >
                              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Ubah</span>
                            </button>
                            {u.id !== currentUser.id && (
                              <button
                                type="button"
                                onClick={() => setToggleTarget(u)}
                                className={`min-h-[38px] rounded-xl border px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                                  u.isActive
                                    ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                }`}
                              >
                                {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('fullName')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Pengguna</span>
                        {renderSortIcon('fullName')}
                      </button>
                    </th>
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('roleName')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Role</span>
                        {renderSortIcon('roleName')}
                      </button>
                    </th>
                    <th className="pb-3 pr-4">Izin Efektif</th>
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('isActive')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Status</span>
                        {renderSortIcon('isActive')}
                      </button>
                    </th>
                    {canManage && <th className="pb-3 text-right">Tindakan</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {paginatedUsers.map((u) => {
                    const extraRoleNames = (u.roles ?? [])
                      .filter((r) => r.code !== u.roleCode)
                      .map((r) => r.name);
                    const protectedOwnerRow = isOwnerUser(u) && !actorIsOwner;
                    return (
                      <tr key={u.id} className="hover:bg-white/60">
                        <td className="py-3.5 pr-4">
                          <p className="font-semibold text-slate-900">{u.fullName}</p>
                          <p className="text-xs text-slate-500">
                            @{u.username} · {u.email}
                          </p>
                        </td>
                        <td className="py-3.5 pr-4">
                          <span className="font-medium text-slate-800">{u.roleName}</span>
                          {extraRoleNames.length > 0 && (
                            <p className="text-xs text-slate-500">+ {extraRoleNames.join(', ')}</p>
                          )}
                        </td>
                        <td className="py-3.5 pr-4">
                          <span className="font-mono text-xs text-slate-800 tabular-nums">
                            {u.effectivePermissions.length} izin
                          </span>
                          {u.overrides.length > 0 && (
                            <span className="ml-2 text-xs text-teal-800">
                              · {u.overrides.length} kustom
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 pr-4">
                          <span
                            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                              u.isActive ? 'text-emerald-700' : 'text-red-700'
                            }`}
                          >
                            {u.isActive ? (
                              <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {u.isActive ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        {canManage && (
                          <td className="py-3.5 text-right">
                            {protectedOwnerRow ? (
                              <span className="text-xs font-medium text-slate-400">Hanya Owner</span>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => openPermissionModal(u)}
                                  className="glass-btn-secondary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                                >
                                  <Shield className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
                                  <span>Atur Izin</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(u)}
                                  className="glass-btn-secondary inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
                                >
                                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>Ubah</span>
                                </button>
                                {u.id !== currentUser.id && (
                                  <button
                                    type="button"
                                    onClick={() => setToggleTarget(u)}
                                    className={`min-h-[36px] rounded-xl border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 ${
                                      u.isActive
                                        ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                                        : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                    }`}
                                  >
                                    {u.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filteredAndSortedUsers.length > pageSize && (
              <div className="mt-4 flex flex-col gap-3 border-t border-slate-200/80 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-600 tabular-nums">
                  Halaman <strong className="font-semibold text-slate-900">{safePage}</strong> dari{' '}
                  <strong className="font-semibold text-slate-900">{totalPages}</strong> ·{' '}
                  {filteredAndSortedUsers.length} akun
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="glass-btn-secondary inline-flex min-h-[36px] items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    <span>Sebelumnya</span>
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="glass-btn-secondary inline-flex min-h-[36px] items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-medium disabled:opacity-45"
                  >
                    <span>Berikutnya</span>
                    <ChevronRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </GlassPanel>

      {/* Create User Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/28 p-4 backdrop-blur-[6px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
          onClick={closeCreateModal}
        >
          <div
            className="glass-panel-solid w-full max-w-lg rounded-[26px] p-6 max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="create-user-title" className="text-lg font-bold text-slate-900">
                  Tambah Akun Karyawan
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Buat akun baru agar staf dapat masuk sesuai role dan izinnya.
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup form tambah karyawan"
                onClick={closeCreateModal}
                disabled={submitting}
                className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 shrink-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleCreateUser} noValidate className="mt-4 space-y-4">
              {createError && (
                <ErrorBanner message={createError} onDismiss={() => setCreateError(null)} />
              )}

              <div>
                <label htmlFor="new-fullname" className="block text-sm font-medium text-slate-800">
                  Nama Lengkap
                </label>
                <input
                  id="new-fullname"
                  type="text"
                  autoComplete="name"
                  placeholder="Contoh: Budi Santoso"
                  value={newFullName}
                  onChange={(e) => {
                    setNewFullName(e.target.value);
                    if (createError) setCreateError(null);
                  }}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="new-username" className="block text-sm font-medium text-slate-800">
                    Username
                  </label>
                  <input
                    id="new-username"
                    type="text"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    placeholder="budi.kasir"
                    value={newUsername}
                    onChange={(e) => {
                      setNewUsername(e.target.value);
                      if (createError) setCreateError(null);
                    }}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                  />
                  <p className="mt-1 text-[11px] leading-snug text-slate-500">
                    3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung (tanpa spasi).
                  </p>
                  {showUsernameHint && (
                    <p
                      className={`mt-1 text-[11px] font-medium ${
                        hasUsernameSpace ? 'text-red-700' : 'text-teal-700'
                      }`}
                    >
                      {hasUsernameSpace
                        ? 'Spasi tidak diperbolehkan pada username.'
                        : `Akan disimpan sebagai: @${normalizedUsernamePreview}`}
                    </p>
                  )}
                </div>
                <div>
                  <label htmlFor="new-email" className="block text-sm font-medium text-slate-800">
                    Email
                  </label>
                  <input
                    id="new-email"
                    type="email"
                    autoComplete="email"
                    placeholder="budi@tokokamu.com"
                    value={newEmail}
                    onChange={(e) => {
                      setNewEmail(e.target.value);
                      if (createError) setCreateError(null);
                    }}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                  />
                  <p className="mt-1 text-[11px] leading-snug text-slate-500">
                    Harus unik dan dapat dipakai untuk masuk selain username.
                  </p>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="new-role" className="block text-sm font-medium text-slate-800">
                    Role Utama
                  </label>
                  <select
                    id="new-role"
                    value={newRole}
                    onChange={(e) => {
                      const next = e.target.value as RoleCode;
                      setNewRole(next);
                      setNewExtraRoles((prev) => prev.filter((c) => c !== next));
                    }}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                  >
                    {assignableRoles.map((r) => (
                      <option key={r.code} value={r.code}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="new-password" className="block text-sm font-medium text-slate-800">
                    Kata Sandi Awal
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => {
                        setNewPassword(e.target.value);
                        if (createError) setCreateError(null);
                      }}
                      placeholder="Minimal 8 karakter"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 pl-3 pr-10 text-sm text-slate-900 outline-none focus:border-teal-600"
                    />
                    <button
                      type="button"
                      aria-label={showNewPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      {showNewPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3">
                <p className="text-xs font-medium text-slate-700">Role Tambahan (Opsional)</p>
                <div className="mt-2 flex flex-wrap gap-3">
                  {assignableRoles
                    .filter((r) => r.code !== newRole)
                    .map((r) => (
                      <label key={r.code} className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={newExtraRoles.includes(r.code)}
                          onChange={() => toggleExtraRole(newExtraRoles, setNewExtraRoles, r.code)}
                          className="h-3.5 w-3.5 accent-teal-700"
                        />
                        <span>{r.name}</span>
                      </label>
                    ))}
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeCreateModal}
                  disabled={submitting}
                  className="glass-btn-secondary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-medium disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="glass-btn-primary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  {submitting ? 'Menyimpan...' : 'Buat Akun'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit User Modal */}
      {editingUser && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/28 p-4 backdrop-blur-[6px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-user-title"
          onClick={closeEditModal}
        >
          <div
            className="glass-panel-solid w-full max-w-md rounded-[26px] p-6 max-h-[92vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <h2 id="edit-user-title" className="text-lg font-bold text-slate-900">
                Ubah Akun @{editingUser.username}
              </h2>
              <button
                type="button"
                aria-label="Tutup form ubah akun"
                onClick={closeEditModal}
                disabled={submitting}
                className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 shrink-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} noValidate className="mt-4 space-y-4">
              {editError && <ErrorBanner message={editError} onDismiss={() => setEditError(null)} />}

              <div>
                <label htmlFor="edit-fullname" className="block text-sm font-medium text-slate-800">
                  Nama Lengkap
                </label>
                <input
                  id="edit-fullname"
                  type="text"
                  value={editName}
                  onChange={(e) => {
                    setEditName(e.target.value);
                    if (editError) setEditError(null);
                  }}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label htmlFor="edit-role" className="block text-sm font-medium text-slate-800">
                  Role Utama
                </label>
                <select
                  id="edit-role"
                  value={editRole}
                  onChange={(e) => {
                    const next = e.target.value as RoleCode;
                    setEditRole(next);
                    setEditExtraRoles((prev) => prev.filter((c) => c !== next));
                  }}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 px-3 text-sm text-slate-900 outline-none focus:border-teal-600"
                >
                  {assignableRoles.map((r) => (
                    <option key={r.code} value={r.code}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 p-3">
                <p className="text-xs font-medium text-slate-700">Role Tambahan (Opsional)</p>
                <div className="mt-2 flex flex-wrap gap-3">
                  {assignableRoles
                    .filter((r) => r.code !== editRole)
                    .map((r) => (
                      <label key={r.code} className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                        <input
                          type="checkbox"
                          checked={editExtraRoles.includes(r.code)}
                          onChange={() => toggleExtraRole(editExtraRoles, setEditExtraRoles, r.code)}
                          className="h-3.5 w-3.5 accent-teal-700"
                        />
                        <span>{r.name}</span>
                      </label>
                    ))}
                </div>
              </div>

              <div>
                <label htmlFor="edit-password" className="block text-sm font-medium text-slate-800">
                  Reset Kata Sandi (opsional)
                </label>
                <div className="relative mt-1">
                  <input
                    id="edit-password"
                    type={showEditPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={editPassword}
                    onChange={(e) => {
                      setEditPassword(e.target.value);
                      if (editError) setEditError(null);
                    }}
                    placeholder="Kosongkan jika tidak ingin mengubah"
                    className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/95 pl-3 pr-10 text-sm text-slate-900 outline-none focus:border-teal-600"
                  />
                  <button
                    type="button"
                    aria-label={showEditPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                    onClick={() => setShowEditPassword((prev) => !prev)}
                    className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  >
                    {showEditPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-slate-500">
                  Jika diisi (minimal 8 karakter), seluruh sesi aktif akun ini akan dikeluarkan otomatis.
                </p>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeEditModal}
                  disabled={submitting}
                  className="glass-btn-secondary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-medium disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="glass-btn-primary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
                >
                  {submitting ? 'Menyimpan...' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Granular Permissions Modal */}
      {permTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/28 p-4 backdrop-blur-[6px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="perm-modal-title"
          onClick={closePermissionModal}
        >
          <div
            className="glass-panel-solid flex max-h-[88vh] w-full max-w-3xl flex-col rounded-[26px] p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <h2 id="perm-modal-title" className="text-lg font-bold text-slate-900">
                  Izin Granular · {permTarget.fullName} (@{permTarget.username})
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Role aktif:{' '}
                  <strong className="font-semibold">
                    {(permTarget.roles && permTarget.roles.length > 0
                      ? permTarget.roles.map((r) => r.name)
                      : [permTarget.roleName]
                    ).join(' + ')}
                  </strong>
                  . Anda dapat mengikuti bawaan role, memberi izin tambahan, atau membatasi akses tertentu
                  secara spesifik.
                </p>
              </div>
              <button
                type="button"
                aria-label="Tutup dialog izin granular"
                onClick={closePermissionModal}
                disabled={submitting}
                className="flex h-8 w-8 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-45 shrink-0"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {permError && (
              <div className="mt-4">
                <ErrorBanner message={permError} onDismiss={() => setPermError(null)} />
              </div>
            )}

            <div className="mt-4 flex-1 space-y-5 overflow-y-auto pr-1">
              {permissionsByModule.map(([moduleName, items]) => (
                <div key={moduleName}>
                  <h3 className="text-xs font-semibold text-slate-500">{moduleName}</h3>
                  <div className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                    {items.map((perm) => {
                      const assignedCodes =
                        permTarget.roles && permTarget.roles.length > 0
                          ? permTarget.roles.map((r) => r.code)
                          : [permTarget.roleCode];
                      const roleHasDefault = assignedCodes.some((code) =>
                        (defaultByRole[code] ?? []).includes(perm.code),
                      );
                      const mode = overrideDraft.get(perm.code) ?? 'inherit';
                      return (
                        <div
                          key={perm.code}
                          className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div>
                            <p className="text-sm font-medium text-slate-900">
                              {perm.label}
                              {perm.sensitive && (
                                <span className="ml-2 text-xs font-normal text-amber-700">· Sensitif</span>
                              )}
                            </p>
                            <p className="text-xs text-slate-500">
                              {perm.description} (Default role: {roleHasDefault ? 'Ya' : 'Tidak'})
                            </p>
                          </div>
                          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 shrink-0">
                            {(['inherit', 'allow', 'deny'] as const).map((opt) => (
                              <button
                                key={opt}
                                type="button"
                                onClick={() => {
                                  const next = new Map(overrideDraft);
                                  next.set(perm.code, opt);
                                  setOverrideDraft(next);
                                  if (permError) setPermError(null);
                                }}
                                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                                  mode === opt
                                    ? opt === 'deny'
                                      ? 'bg-red-600 text-white'
                                      : opt === 'allow'
                                        ? 'bg-teal-700 text-white'
                                        : 'bg-white text-slate-900 shadow-xs'
                                    : 'text-slate-600 hover:text-slate-900'
                                }`}
                              >
                                {opt === 'inherit' ? 'Bawaan' : opt === 'allow' ? 'Izinkan' : 'Batasi'}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex justify-end gap-3 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={closePermissionModal}
                disabled={submitting}
                className="glass-btn-secondary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-medium disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSavePermissions}
                disabled={submitting}
                className="glass-btn-primary min-h-[40px] rounded-2xl px-4 py-2 text-sm font-semibold disabled:opacity-50"
              >
                {submitting ? 'Menyimpan...' : 'Simpan Izin Granular'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(toggleTarget)}
        title={toggleTarget?.isActive ? 'Nonaktifkan Akun Pengguna?' : 'Aktifkan Kembali Akun?'}
        description={
          toggleTarget?.isActive
            ? `Akun @${toggleTarget.username} tidak akan dapat masuk dan seluruh sesi aktifnya akan dihentikan.`
            : `Akun @${toggleTarget?.username ?? ''} akan dapat masuk kembali sesuai role dan izinnya.`
        }
        confirmLabel={toggleTarget?.isActive ? 'Nonaktifkan' : 'Aktifkan'}
        danger={Boolean(toggleTarget?.isActive)}
        busy={submitting}
        onConfirm={handleConfirmToggleActive}
        onCancel={() => setToggleTarget(null)}
      />
    </div>
  );
}
