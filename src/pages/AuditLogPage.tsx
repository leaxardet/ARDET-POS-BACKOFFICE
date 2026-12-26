import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Eye, Search } from 'lucide-react';
import { api } from '../api/client.ts';
import { EmptyState, ErrorBanner, GlassPanel, SkeletonRows } from '../components/LiquidGlass.tsx';
import type { AuditLogItem } from '../types/foundation.ts';

type AuditSortKey = 'created_at' | 'actor_name' | 'action';

export function AuditLogPage() {
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [sortBy, setSortBy] = useState<AuditSortKey>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [entityType, setEntityType] = useState('all');
  const [selectedLog, setSelectedLog] = useState<AuditLogItem | null>(null);

  const pageSize = 20;

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAuditLogs({
        search,
        entityType,
        page,
        pageSize,
        sortBy,
        sortDir,
      });
      setLogs(res.logs);
      setTotalCount(res.totalCount);
      setTotalPages(res.totalPages);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat audit log.');
    } finally {
      setLoading(false);
    }
  }, [search, entityType, page, sortBy, sortDir]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  function toggleSort(col: AuditSortKey) {
    setPage(1);
    if (sortBy === col) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'created_at' ? 'desc' : 'asc');
    }
  }

  function renderSortIcon(col: AuditSortKey) {
    if (sortBy !== col) return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3.5 w-3.5 text-teal-700" aria-hidden="true" />
    );
  }

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Audit Log Sistem</h1>
            <p className="mt-1 text-sm text-slate-600">
              Jejak aktivitas sensitif yang bersifat append-only (tidak dapat diubah atau dihapus melalui
              antarmuka operasional).
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">{totalCount} total entri</span>
        </div>

        <div className="mt-5 flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              aria-label="Cari audit log"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari aktor, ringkasan, atau jenis aksi..."
              className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white/90 pl-9 pr-3.5 text-sm outline-none focus:border-teal-600"
            />
          </div>
          <select
            aria-label="Filter tipe entitas"
            value={entityType}
            onChange={(e) => {
              setEntityType(e.target.value);
              setPage(1);
            }}
            className="min-h-[40px] rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm outline-none focus:border-teal-600"
          >
            <option value="all">Semua Entitas</option>
            <optgroup label="Fase 1 · Fondasi">
              <option value="auth">Autentikasi</option>
              <option value="user">Pengguna</option>
              <option value="user_permissions">Izin Granular</option>
              <option value="settings">Pengaturan</option>
              <option value="system">Sistem &amp; Backup</option>
            </optgroup>
            <optgroup label="Fase 2 · Master Data">
              <option value="category">Kategori Produk</option>
              <option value="product">Produk &amp; Harga</option>
              <option value="modifier">Modifier / Add-on</option>
              <option value="unit">Satuan</option>
              <option value="unit_conversion">Konversi Satuan</option>
              <option value="ingredient">Bahan Baku</option>
              <option value="supplier">Supplier</option>
              <option value="recipe">Resep Berversi</option>
            </optgroup>
            <optgroup label="Fase 3 · Operasional">
              <option value="cash_session">Shift Kasir</option>
              <option value="sale">Transaksi POS &amp; Void/Refund</option>
              <option value="stock_opname">Stock Opname</option>
              <option value="purchase">Purchase Order</option>
              <option value="goods_receipt">Penerimaan Barang</option>
            </optgroup>
            <optgroup label="Fase 4 · Keuangan">
              <option value="hpp_snapshot">Snapshot HPP</option>
              <option value="account">Chart of Accounts</option>
              <option value="cash_account">Akun Kas &amp; Bank</option>
              <option value="journal_entry">Jurnal Akuntansi</option>
            </optgroup>
          </select>
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <GlassPanel className="overflow-hidden p-6">
        {loading ? (
          <SkeletonRows rows={5} />
        ) : logs.length === 0 ? (
          <EmptyState
            title="Belum ada log yang sesuai"
            description="Coba ubah filter pencarian untuk melihat aktivitas sistem."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('created_at')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Waktu</span>
                        {renderSortIcon('created_at')}
                      </button>
                    </th>
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('actor_name')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Aktor</span>
                        {renderSortIcon('actor_name')}
                      </button>
                    </th>
                    <th className="pb-3 pr-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('action')}
                        className="inline-flex items-center gap-1 hover:text-slate-900"
                      >
                        <span>Aksi &amp; Entitas</span>
                        {renderSortIcon('action')}
                      </button>
                    </th>
                    <th className="pb-3 pr-4">Ringkasan</th>
                    <th className="pb-3 text-right">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/70">
                  {logs.map((log) => (
                    <tr key={log.id} className="hover:bg-white/60">
                      <td className="py-3 pr-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString('id-ID')}
                      </td>
                      <td className="py-3 pr-4">
                        <p className="font-medium text-slate-900">{log.actorName}</p>
                        <p className="text-xs text-slate-500">{log.actorRole}</p>
                      </td>
                      <td className="py-3 pr-4">
                        <p className="font-mono text-xs font-medium text-slate-800">{log.action}</p>
                        <p className="text-xs text-slate-500">
                          {log.entityType}
                          {log.entityId ? ` #${log.entityId}` : ''}
                        </p>
                      </td>
                      <td className="py-3 pr-4 text-slate-700">{log.summary}</td>
                      <td className="py-3 text-right">
                        {log.before || log.after ? (
                          <button
                            type="button"
                            onClick={() => setSelectedLog(log)}
                            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Perubahan</span>
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-4 flex flex-col gap-3 border-t border-slate-200/80 pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-slate-600 tabular-nums">
                Halaman <strong className="font-semibold text-slate-900">{page}</strong> dari{' '}
                <strong className="font-semibold text-slate-900">{totalPages}</strong> · Menampilkan{' '}
                {logs.length} dari {totalCount} entri
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                  <span>Sebelumnya</span>
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45"
                >
                  <span>Berikutnya</span>
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          </>
        )}
      </GlassPanel>

      {selectedLog && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="audit-detail-title"
        >
          <div className="glass-panel-solid w-full max-w-2xl rounded-2xl p-6">
            <h2 id="audit-detail-title" className="text-lg font-bold text-slate-900">
              Detail Perubahan · {selectedLog.action}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Oleh {selectedLog.actorName} ({selectedLog.actorRole}) pada{' '}
              {new Date(selectedLog.createdAt).toLocaleString('id-ID')}
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <div>
                <p className="text-xs font-semibold text-slate-500">Sebelum</p>
                <pre className="mt-1.5 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
                  {selectedLog.before ? JSON.stringify(selectedLog.before, null, 2) : 'Tidak ada data awal'}
                </pre>
              </div>
              <div>
                <p className="text-xs font-semibold text-slate-500">Sesudah</p>
                <pre className="mt-1.5 max-h-64 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800">
                  {selectedLog.after ? JSON.stringify(selectedLog.after, null, 2) : 'Tidak ada data akhir'}
                </pre>
              </div>
            </div>
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedLog(null)}
                className="min-h-[40px] rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
