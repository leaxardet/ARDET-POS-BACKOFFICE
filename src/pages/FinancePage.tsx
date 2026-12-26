import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ChevronLeft, ChevronRight, Plus, RotateCcw, Search, X } from 'lucide-react';
import { api } from '../api/client.ts';
import { ManualJournalModal } from '../components/finance/ManualJournalModal.tsx';
import {
  EmptyState,
  ErrorBanner,
  GlassPanel,
  SkeletonRows,
  SuccessBanner,
} from '../components/LiquidGlass.tsx';
import { ACCOUNT_TYPE_LABELS, isJournalReversible, JOURNAL_SOURCE_LABELS } from '../lib/accounting.ts';
import { formatIdr, getJakartaDateIso } from '../lib/masterData.ts';
import { hasPermission } from '../lib/rbac.ts';
import type { AuthUser } from '../types/foundation.ts';
import type {
  AccountItem,
  AccountType,
  CashAccountItem,
  CashAccountType,
  JournalEntryItem,
} from '../types/financial.ts';

type FinanceTab = 'journals' | 'quick' | 'cash' | 'coa';

const CASH_TYPE_LABELS: Record<CashAccountType, string> = {
  cash: 'Kas Tunai',
  bank: 'Rekening Bank',
  ewallet: 'E-Wallet / QRIS',
};

export function FinancePage({ currentUser }: { currentUser: AuthUser }) {
  const canManage = hasPermission(currentUser.permissions, 'finance.manage');
  const canManualJournal = hasPermission(currentUser.permissions, 'finance.journal_manual');

  const [tab, setTab] = useState<FinanceTab>('journals');
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [cashAccounts, setCashAccounts] = useState<CashAccountItem[]>([]);
  const [journals, setJournals] = useState<JournalEntryItem[]>([]);
  const [journalTotal, setJournalTotal] = useState(0);
  const [journalPage, setJournalPage] = useState(1);
  const [journalTotalPages, setJournalTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Filters
  const [jSearch, setJSearch] = useState('');
  const [jSource, setJSource] = useState('all');
  const [jAccountId, setJAccountId] = useState('');
  const [jStartDate, setJStartDate] = useState('');
  const [jEndDate, setJEndDate] = useState('');

  // Modals
  const [manualOpen, setManualOpen] = useState(false);
  const [reverseTarget, setReverseTarget] = useState<JournalEntryItem | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reverseBusy, setReverseBusy] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  // Quick Entry form
  const [qType, setQType] = useState<'expense' | 'income' | 'cash_transfer'>('expense');
  const [qDate, setQDate] = useState(() => getJakartaDateIso());
  const [qAmount, setQAmount] = useState('');
  const [qCashId, setQCashId] = useState('');
  const [qTargetCashId, setQTargetCashId] = useState('');
  const [qCoaId, setQCoaId] = useState('');
  const [qDesc, setQDesc] = useState('');
  const [qRef, setQRef] = useState('');
  const [qBusy, setQBusy] = useState(false);

  // Add CoA form
  const [coaOpen, setCoaOpen] = useState(false);
  const [coaCode, setCoaCode] = useState('');
  const [coaName, setCoaName] = useState('');
  const [coaType, setCoaType] = useState<AccountType>('expense');
  const [coaDesc, setCoaDesc] = useState('');
  const [coaBusy, setCoaBusy] = useState(false);

  // Add Cash account form
  const [cashOpen, setCashOpen] = useState(false);
  const [caCode, setCaCode] = useState('');
  const [caName, setCaName] = useState('');
  const [caType, setCaType] = useState<CashAccountType>('bank');
  const [caCoaId, setCaCoaId] = useState('');
  const [caBank, setCaBank] = useState('');
  const [caNumber, setCaNumber] = useState('');
  const [caBusy, setCaBusy] = useState(false);

  const loadMasters = useCallback(async () => {
    try {
      const [accRes, cashRes] = await Promise.all([api.getAccounts(), api.getCashAccounts()]);
      setAccounts(accRes.accounts);
      setCashAccounts(cashRes.cashAccounts);
      setQCashId((prev) => prev || (cashRes.cashAccounts[0] ? String(cashRes.cashAccounts[0].id) : ''));
      setQTargetCashId((prev) => prev || (cashRes.cashAccounts[1] ? String(cashRes.cashAccounts[1].id) : ''));
      setCaCoaId((prev) => {
        if (prev) return prev;
        const usedCoaIds = new Set(cashRes.cashAccounts.map((c) => c.coaAccountId));
        const firstCashCoa = accRes.accounts.find(
          (a) => a.accountType === 'asset' && a.isActive && a.code.startsWith('11') && !usedCoaIds.has(a.id),
        );
        return firstCashCoa ? String(firstCashCoa.id) : '';
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat master akun keuangan.');
    }
  }, []);

  const loadJournals = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getJournals({
        search: jSearch.trim() || undefined,
        sourceType: jSource,
        accountId: jAccountId ? Number(jAccountId) : undefined,
        startDate: jStartDate || undefined,
        endDate: jEndDate || undefined,
        page: journalPage,
        pageSize: 15,
      });
      setJournals(res.journals);
      setJournalTotal(res.totalCount);
      setJournalTotalPages(res.totalPages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat jurnal umum.');
    } finally {
      setLoading(false);
    }
  }, [jSearch, jSource, jAccountId, jStartDate, jEndDate, journalPage]);

  useEffect(() => {
    void loadMasters();
  }, [loadMasters]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadJournals();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadJournals]);

  const totalCashLiquidity = useMemo(
    () => cashAccounts.filter((c) => c.isActive).reduce((acc, c) => acc + c.balanceIdr, 0),
    [cashAccounts],
  );
  const payableBalance = useMemo(
    () => accounts.find((a) => a.code === '2101')?.balanceIdr ?? 0,
    [accounts],
  );
  const inventoryBalance = useMemo(
    () => accounts.find((a) => a.code === '1201')?.balanceIdr ?? 0,
    [accounts],
  );

  const quickCounterAccounts = useMemo(() => {
    if (qType === 'expense') {
      return accounts.filter(
        (a) => a.isActive && (a.accountType === 'expense' || a.accountType === 'cogs' || a.accountType === 'liability'),
      );
    }
    if (qType === 'income') {
      return accounts.filter(
        (a) => a.isActive && (a.accountType === 'revenue' || a.accountType === 'equity') && a.normalBalance === 'credit',
      );
    }
    return [];
  }, [accounts, qType]);

  async function handleQuickSubmit(e: FormEvent) {
    e.preventDefault();
    setQBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await api.postQuickFinanceEntry({
        entryType: qType,
        entryDate: qDate,
        amountIdr: Math.round(Number(qAmount)),
        cashAccountId: Number(qCashId),
        targetCashAccountId: qType === 'cash_transfer' ? Number(qTargetCashId) : undefined,
        coaAccountId: qType !== 'cash_transfer' ? Number(qCoaId) : undefined,
        description: qDesc.trim(),
        reference: qRef.trim(),
      });
      setQAmount('');
      setQDesc('');
      setQRef('');
      setSuccess(res.message);
      await Promise.all([loadMasters(), loadJournals()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mencatat transaksi keuangan.');
    } finally {
      setQBusy(false);
    }
  }

  async function handleReverseSubmit(e: FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    setReverseBusy(true);
    setReverseError(null);
    try {
      const res = await api.reverseJournal(reverseTarget.id, {
        reason: reverseReason.trim(),
        entryDate: getJakartaDateIso(),
      });
      setReverseTarget(null);
      setReverseReason('');
      setSuccess(res.message);
      await Promise.all([loadMasters(), loadJournals()]);
    } catch (err) {
      setReverseError(err instanceof Error ? err.message : 'Gagal membuat jurnal pembalik.');
    } finally {
      setReverseBusy(false);
    }
  }

  async function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    setCoaBusy(true);
    setError(null);
    try {
      const res = await api.createAccount({
        code: coaCode.trim(),
        name: coaName.trim(),
        accountType: coaType,
        description: coaDesc.trim(),
      });
      setCoaOpen(false);
      setCoaCode('');
      setCoaName('');
      setCoaDesc('');
      setSuccess(res.message);
      await loadMasters();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah akun CoA.');
    } finally {
      setCoaBusy(false);
    }
  }

  async function handleToggleAccountActive(acc: AccountItem) {
    setError(null);
    try {
      const res = await api.updateAccount(acc.id, { isActive: !acc.isActive });
      setSuccess(res.message);
      await loadMasters();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memperbarui status akun.');
    }
  }

  async function handleCreateCashAccount(e: FormEvent) {
    e.preventDefault();
    setCaBusy(true);
    setError(null);
    try {
      const res = await api.createCashAccount({
        code: caCode.trim(),
        name: caName.trim(),
        accountType: caType,
        coaAccountId: Number(caCoaId),
        bankName: caBank.trim(),
        accountNumber: caNumber.trim(),
      });
      setCashOpen(false);
      setCaCode('');
      setCaName('');
      setCaBank('');
      setCaNumber('');
      setSuccess(res.message);
      await loadMasters();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menambah akun kas/bank.');
    } finally {
      setCaBusy(false);
    }
  }

  async function handleSetDefaultCash(ca: CashAccountItem) {
    setError(null);
    try {
      const res = await api.updateCashAccount(ca.id, { isDefault: true });
      setSuccess(res.message);
      await loadMasters();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menetapkan akun kas default.');
    }
  }

  return (
    <div className="space-y-5">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Keuangan &amp; Akuntansi Double-Entry</h1>
            <p className="mt-1 text-sm text-slate-600">
              Jurnal otomatis dari POS, pembelian, penerimaan barang, dan stock opname, dilengkapi Chart of
              Accounts serta jurnal manual ber-audit.
            </p>
          </div>
          {canManualJournal && (
            <button
              type="button"
              onClick={() => setManualOpen(true)}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-teal-700 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Jurnal Manual</span>
            </button>
          )}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4 border-t border-slate-200/80 pt-5">
          <div>
            <p className="text-xs text-slate-500">Total Likuiditas Kas &amp; Bank</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {formatIdr(totalCashLiquidity)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Saldo Persediaan (1201)</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900">
              {formatIdr(inventoryBalance)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Hutang Usaha Supplier (2101)</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-amber-800">
              {formatIdr(payableBalance)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Total Jurnal Tercatat</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-teal-800">
              {journalTotal}
              <span className="ml-1.5 font-sans text-xs font-normal text-slate-500">entri</span>
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-slate-200/80 pt-4">
          {(
            [
              { id: 'journals', label: 'Jurnal Umum' },
              ...(canManage ? [{ id: 'quick', label: 'Pencatatan Cepat' }] : []),
              { id: 'cash', label: 'Kas & Bank' },
              { id: 'coa', label: 'Chart of Accounts' },
            ] as Array<{ id: FinanceTab; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[38px] rounded-xl px-4 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                tab === item.id
                  ? 'bg-teal-700 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </GlassPanel>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}

      {tab === 'journals' && (
        <GlassPanel className="p-6 space-y-4">
          <div className="grid gap-3 md:grid-cols-12">
            <div className="relative md:col-span-4">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={jSearch}
                onChange={(e) => {
                  setJSearch(e.target.value);
                  setJournalPage(1);
                }}
                placeholder="Cari nomor jurnal, keterangan, referensi..."
                aria-label="Cari jurnal umum"
                className="min-h-[38px] w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm"
              />
            </div>
            <select
              aria-label="Filter sumber jurnal"
              value={jSource}
              onChange={(e) => {
                setJSource(e.target.value);
                setJournalPage(1);
              }}
              className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs md:col-span-2"
            >
              <option value="all">Semua Sumber</option>
              {Object.entries(JOURNAL_SOURCE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter akun CoA"
              value={jAccountId}
              onChange={(e) => {
                setJAccountId(e.target.value);
                setJournalPage(1);
              }}
              className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs md:col-span-2"
            >
              <option value="">Semua Akun</option>
              {accounts.map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              aria-label="Tanggal mulai jurnal"
              value={jStartDate}
              onChange={(e) => {
                setJStartDate(e.target.value);
                setJournalPage(1);
              }}
              className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs md:col-span-2"
            />
            <input
              type="date"
              aria-label="Tanggal akhir jurnal"
              value={jEndDate}
              onChange={(e) => {
                setJEndDate(e.target.value);
                setJournalPage(1);
              }}
              className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs md:col-span-2"
            />
          </div>

          {loading ? (
            <SkeletonRows rows={5} />
          ) : journals.length === 0 ? (
            <EmptyState
              title="Belum ada jurnal tercatat"
              description="Transaksi POS, penerimaan barang PO, pembayaran hutang, dan pencatatan cepat akan muncul otomatis di sini."
            />
          ) : (
            <>
              <div className="divide-y divide-slate-200/80">
                {journals.map((j) => (
                  <div key={j.id} className="py-4 first:pt-1 last:pb-1 space-y-2.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-slate-900">{j.journalNumber}</span>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono tabular-nums text-slate-600">{j.entryDate}</span>
                          <span className="text-slate-400">·</span>
                          <span className="font-medium text-teal-800">
                            {JOURNAL_SOURCE_LABELS[j.sourceType] ?? j.sourceType}
                          </span>
                          {j.sourceRef && (
                            <>
                              <span className="text-slate-400">·</span>
                              <span className="font-mono text-slate-500">{j.sourceRef}</span>
                            </>
                          )}
                          {j.status === 'reversed' && (
                            <>
                              <span className="text-slate-400">·</span>
                              <span className="font-semibold text-amber-800">Telah Dibalik</span>
                            </>
                          )}
                        </div>
                        <p className="mt-1 text-sm font-medium text-slate-900">{j.description}</p>
                        <p className="text-xs text-slate-500">Oleh {j.createdByName}</p>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="font-mono text-sm font-bold tabular-nums text-slate-900">
                          {formatIdr(j.totalDebitIdr)}
                        </span>
                        {canManualJournal && j.status === 'posted' && isJournalReversible(j.sourceType) && (
                          <button
                            type="button"
                            onClick={() => {
                              setReverseTarget(j);
                              setReverseReason('');
                              setReverseError(null);
                            }}
                            className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-amber-800 whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Balik Jurnal</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="overflow-x-auto pl-2 sm:pl-4">
                      <table className="w-full min-w-[520px] text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200/70 text-[11px] font-medium text-slate-400">
                            <th className="pb-1 pr-3 w-16">Kode</th>
                            <th className="pb-1 pr-3 w-56">Akun</th>
                            <th className="pb-1 pr-3">Keterangan</th>
                            <th className="pb-1 pr-3 text-right w-28">Debit</th>
                            <th className="pb-1 text-right w-28">Kredit</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {j.lines.map((l) => (
                            <tr key={l.id}>
                              <td className="py-1 pr-3 font-mono text-slate-500 w-16">{l.accountCode}</td>
                              <td className="py-1 pr-3 font-medium text-slate-800 w-56">{l.accountName}</td>
                              <td className="py-1 pr-3 text-slate-500">{l.description}</td>
                              <td className="py-1 pr-3 text-right font-mono tabular-nums text-slate-900 w-28">
                                {l.debitIdr > 0 ? formatIdr(l.debitIdr) : '—'}
                              </td>
                              <td className="py-1 text-right font-mono tabular-nums text-slate-900 w-28">
                                {l.creditIdr > 0 ? formatIdr(l.creditIdr) : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex flex-col gap-3 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-slate-600 tabular-nums">
                  Halaman <strong>{journalPage}</strong> dari <strong>{journalTotalPages}</strong> · {journalTotal}{' '}
                  jurnal
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={journalPage <= 1}
                    onClick={() => setJournalPage((p) => Math.max(1, p - 1))}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 disabled:opacity-45"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>Sebelumnya</span>
                  </button>
                  <button
                    type="button"
                    disabled={journalPage >= journalTotalPages}
                    onClick={() => setJournalPage((p) => Math.min(journalTotalPages, p + 1))}
                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 disabled:opacity-45"
                  >
                    <span>Berikutnya</span>
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </GlassPanel>
      )}

      {tab === 'quick' && canManage && (
        <GlassPanel className="p-6">
          <h2 className="text-base font-bold text-slate-900">Pencatatan Keuangan Cepat</h2>
          <p className="mt-1 text-xs text-slate-600">
            Catat pengeluaran operasional, pemasukan lain-lain/modal, atau transfer antar rekening kas/bank.
            Sistem otomatis memposting jurnal double-entry seimbang.
          </p>

          <form onSubmit={handleQuickSubmit} className="mt-5 max-w-2xl space-y-4">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'expense', label: 'Catat Pengeluaran / Beban' },
                  { id: 'income', label: 'Catat Pemasukan / Modal' },
                  { id: 'cash_transfer', label: 'Transfer Kas / Bank' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setQType(opt.id);
                    setQCoaId('');
                  }}
                  className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                    qType === opt.id
                      ? 'bg-teal-700 text-white'
                      : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="qe-date" className="block text-xs font-medium text-slate-700">
                  Tanggal (WIB)
                </label>
                <input
                  id="qe-date"
                  type="date"
                  required
                  value={qDate}
                  onChange={(e) => setQDate(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="qe-amount" className="block text-xs font-medium text-slate-700">
                  Nominal (Rp)
                </label>
                <input
                  id="qe-amount"
                  type="number"
                  min={1}
                  step={1}
                  required
                  value={qAmount}
                  onChange={(e) => setQAmount(e.target.value)}
                  placeholder="Contoh: 150000"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="qe-cash" className="block text-xs font-medium text-slate-700">
                  {qType === 'income' ? 'Masuk ke Akun Kas / Bank' : 'Dari Akun Kas / Bank'}
                </label>
                <select
                  id="qe-cash"
                  required
                  value={qCashId}
                  onChange={(e) => setQCashId(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                >
                  {cashAccounts
                    .filter((c) => c.isActive)
                    .map((c) => (
                      <option key={c.id} value={String(c.id)}>
                        {c.name} ({c.coaCode}) · {formatIdr(c.balanceIdr)}
                      </option>
                    ))}
                </select>
              </div>

              {qType === 'cash_transfer' ? (
                <div>
                  <label htmlFor="qe-target" className="block text-xs font-medium text-slate-700">
                    Tujuan Transfer Kas / Bank
                  </label>
                  <select
                    id="qe-target"
                    required
                    value={qTargetCashId}
                    onChange={(e) => setQTargetCashId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    {cashAccounts
                      .filter((c) => c.isActive)
                      .map((c) => (
                        <option key={c.id} value={String(c.id)}>
                          {c.name} ({c.coaCode})
                        </option>
                      ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label htmlFor="qe-coa" className="block text-xs font-medium text-slate-700">
                    {qType === 'expense' ? 'Akun Beban / Kewajiban' : 'Sumber Pendapatan / Modal'}
                  </label>
                  <select
                    id="qe-coa"
                    required
                    value={qCoaId}
                    onChange={(e) => setQCoaId(e.target.value)}
                    className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="">Pilih akun...</option>
                    {quickCounterAccounts.map((acc) => (
                      <option key={acc.id} value={String(acc.id)}>
                        {acc.code} · {acc.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="qe-desc" className="block text-xs font-medium text-slate-700">
                  Keterangan
                </label>
                <input
                  id="qe-desc"
                  type="text"
                  required
                  minLength={3}
                  maxLength={240}
                  value={qDesc}
                  onChange={(e) => setQDesc(e.target.value)}
                  placeholder="Misal: Pembayaran listrik bulan ini / setoran modal kasir"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="qe-ref" className="block text-xs font-medium text-slate-700">
                  No. Bukti (Opsional)
                </label>
                <input
                  id="qe-ref"
                  type="text"
                  maxLength={80}
                  value={qRef}
                  onChange={(e) => setQRef(e.target.value)}
                  placeholder="INV / Kwitansi"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={qBusy}
              className="min-h-[42px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
            >
              {qBusy ? 'Memposting Jurnal...' : 'Simpan & Posting Jurnal'}
            </button>
          </form>
        </GlassPanel>
      )}

      {tab === 'cash' && (
        <GlassPanel className="p-6 space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Daftar Akun Kas, Bank &amp; E-Wallet</h2>
              <p className="text-xs text-slate-500">
                Saldo dihitung real-time dari buku besar (jurnal posted) pada akun CoA yang tertaut.
              </p>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={() => setCashOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Tambah Kas / Bank</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                  <th className="pb-3 pr-3">Kode &amp; Nama</th>
                  <th className="pb-3 pr-3">Jenis</th>
                  <th className="pb-3 pr-3">Akun CoA</th>
                  <th className="pb-3 pr-3">Rekening</th>
                  <th className="pb-3 pr-3 text-right">Saldo Live</th>
                  {canManage && <th className="pb-3 text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70">
                {cashAccounts.map((ca) => (
                  <tr key={ca.id}>
                    <td className="py-3 pr-3">
                      <p className="font-semibold text-slate-900">
                        {ca.name}
                        {ca.isDefault && (
                          <span className="ml-2 text-[11px] font-medium text-teal-700">Default</span>
                        )}
                      </p>
                      <p className="font-mono text-xs text-slate-500">{ca.code}</p>
                    </td>
                    <td className="py-3 pr-3 text-xs text-slate-600">{CASH_TYPE_LABELS[ca.accountType]}</td>
                    <td className="py-3 pr-3 text-xs text-slate-700">
                      <span className="font-mono">{ca.coaCode}</span> · {ca.coaName}
                    </td>
                    <td className="py-3 pr-3 text-xs text-slate-600">
                      {ca.bankName || '—'}
                      {ca.accountNumber ? ` · ${ca.accountNumber}` : ''}
                    </td>
                    <td className="py-3 pr-3 text-right font-mono font-bold tabular-nums text-slate-900">
                      {formatIdr(ca.balanceIdr)}
                    </td>
                    {canManage && (
                      <td className="py-3 text-right">
                        {!ca.isDefault && ca.isActive && (
                          <button
                            type="button"
                            onClick={() => void handleSetDefaultCash(ca)}
                            className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Jadikan Default
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassPanel>
      )}

      {tab === 'coa' && (
        <GlassPanel className="p-6 space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Chart of Accounts (CoA)</h2>
              <p className="text-xs text-slate-500">
                Akun sistem inti tidak dapat dinonaktifkan untuk menjaga konsistensi jurnal otomatis.
              </p>
            </div>
            {canManage && (
              <button
                type="button"
                onClick={() => setCoaOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Tambah Akun CoA</span>
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[740px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500">
                  <th className="pb-3 pr-3 w-20">Kode</th>
                  <th className="pb-3 pr-3">Nama Akun</th>
                  <th className="pb-3 pr-3">Tipe · Normal</th>
                  <th className="pb-3 pr-3 text-right">Saldo Akun</th>
                  <th className="pb-3 pr-3">Status</th>
                  {canManage && <th className="pb-3 text-right">Aksi</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70">
                {accounts.map((acc) => (
                  <tr key={acc.id} className={!acc.isActive ? 'opacity-60' : ''}>
                    <td className="py-2.5 pr-3 font-mono text-xs font-bold text-slate-900">{acc.code}</td>
                    <td className="py-2.5 pr-3">
                      <p className="font-medium text-slate-900">{acc.name}</p>
                      {acc.description && <p className="text-xs text-slate-500">{acc.description}</p>}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-slate-600">
                      {ACCOUNT_TYPE_LABELS[acc.accountType]} · {acc.normalBalance === 'debit' ? 'Debit' : 'Kredit'}
                      {acc.isSystem ? ' · Sistem' : ''}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {formatIdr(acc.balanceIdr)}
                    </td>
                    <td className="py-2.5 pr-3 text-xs font-medium">
                      <span className={acc.isActive ? 'text-emerald-700' : 'text-slate-500'}>
                        {acc.isActive ? 'Aktif' : 'Nonaktif'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-2.5 text-right">
                        {!acc.isSystem && (
                          <button
                            type="button"
                            onClick={() => void handleToggleAccountActive(acc)}
                            className="min-h-[32px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            {acc.isActive ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassPanel>
      )}

      <ManualJournalModal
        open={manualOpen}
        accounts={accounts}
        onClose={() => setManualOpen(false)}
        onPosted={(msg) => {
          setSuccess(msg);
          void Promise.all([loadMasters(), loadJournals()]);
        }}
      />

      {/* Reversal Modal */}
      {reverseTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rev-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 id="rev-modal-title" className="text-lg font-bold text-slate-900">
                Balik Jurnal {reverseTarget.journalNumber}
              </h3>
              <button
                type="button"
                onClick={() => setReverseTarget(null)}
                aria-label="Tutup modal balik jurnal"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Sistem akan membuat jurnal pembalik baru sebesar {formatIdr(reverseTarget.totalDebitIdr)} dengan
              posisi debit dan kredit ditukar.
            </p>
            <form onSubmit={handleReverseSubmit} className="mt-4 space-y-4">
              {reverseError && <ErrorBanner message={reverseError} onDismiss={() => setReverseError(null)} />}
              <div>
                <label htmlFor="rev-reason" className="block text-xs font-medium text-slate-700">
                  Alasan Pembalikan (Wajib)
                </label>
                <input
                  id="rev-reason"
                  type="text"
                  required
                  minLength={3}
                  maxLength={240}
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                  placeholder="Contoh: Salah nominal / duplikat input"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReverseTarget(null)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={reverseBusy}
                  className="min-h-[40px] rounded-xl bg-amber-700 px-4 text-sm font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                >
                  {reverseBusy ? 'Membalik...' : 'Posting Pembalik'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add CoA Modal */}
      {coaOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="coa-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 id="coa-modal-title" className="text-lg font-bold text-slate-900">
                Tambah Akun Chart of Accounts
              </h3>
              <button
                type="button"
                onClick={() => setCoaOpen(false)}
                aria-label="Tutup modal akun CoA"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateAccount} className="mt-4 space-y-3">
              <div>
                <label htmlFor="coa-code" className="block text-xs font-medium text-slate-700">
                  Kode Akun
                </label>
                <input
                  id="coa-code"
                  type="text"
                  required
                  value={coaCode}
                  onChange={(e) => setCoaCode(e.target.value)}
                  placeholder="Contoh: 6106"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm"
                />
              </div>
              <div>
                <label htmlFor="coa-name" className="block text-xs font-medium text-slate-700">
                  Nama Akun
                </label>
                <input
                  id="coa-name"
                  type="text"
                  required
                  minLength={3}
                  value={coaName}
                  onChange={(e) => setCoaName(e.target.value)}
                  placeholder="Contoh: Beban Kebersihan & Pest Control"
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="coa-type" className="block text-xs font-medium text-slate-700">
                  Tipe Akun
                </label>
                <select
                  id="coa-type"
                  value={coaType}
                  onChange={(e) => setCoaType(e.target.value as AccountType)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                >
                  {(Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]).map((t) => (
                    <option key={t} value={t}>
                      {ACCOUNT_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="coa-desc" className="block text-xs font-medium text-slate-700">
                  Deskripsi (Opsional)
                </label>
                <input
                  id="coa-desc"
                  type="text"
                  value={coaDesc}
                  onChange={(e) => setCoaDesc(e.target.value)}
                  className="mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCoaOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={coaBusy}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {coaBusy ? 'Menyimpan...' : 'Simpan Akun'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Cash Account Modal */}
      {cashOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cash-modal-title"
        >
          <div className="glass-panel-solid w-full max-w-md rounded-2xl p-6">
            <div className="flex items-center justify-between">
              <h3 id="cash-modal-title" className="text-lg font-bold text-slate-900">
                Tambah Akun Kas / Bank
              </h3>
              <button
                type="button"
                onClick={() => setCashOpen(false)}
                aria-label="Tutup modal kas bank"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCashAccount} className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ca-code" className="block text-xs font-medium text-slate-700">
                    Kode
                  </label>
                  <input
                    id="ca-code"
                    type="text"
                    required
                    value={caCode}
                    onChange={(e) => setCaCode(e.target.value)}
                    placeholder="BANK-BCA"
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="ca-type" className="block text-xs font-medium text-slate-700">
                    Jenis
                  </label>
                  <select
                    id="ca-type"
                    value={caType}
                    onChange={(e) => setCaType(e.target.value as CashAccountType)}
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  >
                    <option value="cash">Kas Tunai</option>
                    <option value="bank">Rekening Bank</option>
                    <option value="ewallet">E-Wallet / QRIS</option>
                  </select>
                </div>
              </div>
              <div>
                <label htmlFor="ca-name" className="block text-xs font-medium text-slate-700">
                  Nama Akun Kas / Bank
                </label>
                <input
                  id="ca-name"
                  type="text"
                  required
                  value={caName}
                  onChange={(e) => setCaName(e.target.value)}
                  placeholder="Contoh: Bank BCA Operasional"
                  className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                />
              </div>
              <div>
                <label htmlFor="ca-coa" className="block text-xs font-medium text-slate-700">
                  Tautkan ke Akun CoA (Aset)
                </label>
                <select
                  id="ca-coa"
                  required
                  value={caCoaId}
                  onChange={(e) => setCaCoaId(e.target.value)}
                  className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                >
                  <option value="">Pilih akun CoA Kas &amp; Setara Kas (11xx)...</option>
                  {accounts
                    .filter((a) => {
                      if (a.accountType !== 'asset' || !a.isActive || !a.code.startsWith('11')) return false;
                      return !cashAccounts.some((ca) => ca.coaAccountId === a.id);
                    })
                    .map((a) => (
                      <option key={a.id} value={String(a.id)}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  Hanya menampilkan akun Kas &amp; Setara Kas (11xx) yang belum tertaut ke kas/bank lain.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="ca-bank" className="block text-xs font-medium text-slate-700">
                    Nama Bank / Provider
                  </label>
                  <input
                    id="ca-bank"
                    type="text"
                    value={caBank}
                    onChange={(e) => setCaBank(e.target.value)}
                    placeholder="BCA / Mandiri"
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="ca-num" className="block text-xs font-medium text-slate-700">
                    No. Rekening
                  </label>
                  <input
                    id="ca-num"
                    type="text"
                    value={caNumber}
                    onChange={(e) => setCaNumber(e.target.value)}
                    placeholder="Opsional"
                    className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 font-mono text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCashOpen(false)}
                  className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={caBusy}
                  className="min-h-[40px] rounded-xl bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {caBusy ? 'Menyimpan...' : 'Simpan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
