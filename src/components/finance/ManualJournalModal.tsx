import { useMemo, useState, type FormEvent } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import { ErrorBanner } from '../LiquidGlass.tsx';
import { formatIdr, getJakartaDateIso } from '../../lib/masterData.ts';
import type { AccountItem } from '../../types/financial.ts';

interface DraftJournalLine {
  accountId: string;
  debitIdr: string;
  creditIdr: string;
  description: string;
}

export function ManualJournalModal({
  open,
  accounts,
  onClose,
  onPosted,
}: {
  open: boolean;
  accounts: AccountItem[];
  onClose: () => void;
  onPosted: (message: string) => void;
}) {
  const activeAccounts = useMemo(() => accounts.filter((a) => a.isActive), [accounts]);
  const [entryDate, setEntryDate] = useState(() => getJakartaDateIso());
  const [sourceRef, setSourceRef] = useState('');
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState<DraftJournalLine[]>([
    { accountId: '', debitIdr: '', creditIdr: '', description: '' },
    { accountId: '', debitIdr: '', creditIdr: '', description: '' },
  ]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const totalDebit = lines.reduce((acc, l) => acc + (Number(l.debitIdr) || 0), 0);
  const totalCredit = lines.reduce((acc, l) => acc + (Number(l.creditIdr) || 0), 0);
  const isBalanced = totalDebit > 0 && totalDebit === totalCredit;

  function addLine() {
    setLines((prev) => [...prev, { accountId: '', debitIdr: '', creditIdr: '', description: '' }]);
  }

  function updateLine(index: number, patch: Partial<DraftJournalLine>) {
    setLines((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function removeLine(index: number) {
    setLines((prev) => (prev.length > 2 ? prev.filter((_, i) => i !== index) : prev));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isBalanced) {
      setError('Total Debit dan Total Kredit harus seimbang dan lebih dari Rp0.');
      return;
    }

    setBusy(true);
    try {
      const res = await api.postManualJournal({
        entryDate,
        description: description.trim(),
        sourceRef: sourceRef.trim() || 'MANUAL',
        lines: lines.map((l) => ({
          accountId: Number(l.accountId),
          debitIdr: Math.round(Number(l.debitIdr) || 0),
          creditIdr: Math.round(Number(l.creditIdr) || 0),
          description: l.description.trim(),
        })),
      });
      setDescription('');
      setSourceRef('');
      setLines([
        { accountId: '', debitIdr: '', creditIdr: '', description: '' },
        { accountId: '', debitIdr: '', creditIdr: '', description: '' },
      ]);
      onPosted(res.message);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memposting jurnal manual.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="manual-journal-title"
    >
      <div className="glass-panel-solid max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl p-6">
        <div className="flex items-start justify-between border-b border-slate-200 pb-3">
          <div>
            <h2 id="manual-journal-title" className="text-lg font-bold text-slate-900">
              Posting Jurnal Manual (Double-Entry)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Jurnal yang sudah diposting bersifat immutable dan tercatat di Audit Log. Koreksi hanya melalui
              jurnal pembalik.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal jurnal manual"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="mj-date" className="block text-xs font-medium text-slate-700">
                Tanggal Jurnal (WIB)
              </label>
              <input
                id="mj-date"
                type="date"
                required
                value={entryDate}
                onChange={(e) => setEntryDate(e.target.value)}
                className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="mj-ref" className="block text-xs font-medium text-slate-700">
                Referensi / No. Bukti
              </label>
              <input
                id="mj-ref"
                type="text"
                maxLength={80}
                value={sourceRef}
                onChange={(e) => setSourceRef(e.target.value)}
                placeholder="Misal: BKM-001"
                className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="mj-desc" className="block text-xs font-medium text-slate-700">
                Keterangan Umum
              </label>
              <input
                id="mj-desc"
                type="text"
                required
                minLength={3}
                maxLength={300}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Penyesuaian modal / koreksi akuntansi"
                className="mt-1 min-h-[38px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-slate-700">Baris Akun Debit &amp; Kredit</p>
              <button
                type="button"
                onClick={addLine}
                className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-50"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tambah Baris</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-2 w-[34%]">Akun CoA</th>
                    <th className="py-2 pr-2 w-[24%]">Keterangan Baris</th>
                    <th className="py-2 pr-2 text-right w-[18%]">Debit (Rp)</th>
                    <th className="py-2 pr-2 text-right w-[18%]">Kredit (Rp)</th>
                    <th className="py-2 text-right w-[6%]"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((line, idx) => (
                    <tr key={idx}>
                      <td className="py-2 pr-2">
                        <select
                          required
                          aria-label={`Akun baris ${idx + 1}`}
                          value={line.accountId}
                          onChange={(e) => updateLine(idx, { accountId: e.target.value })}
                          className="min-h-[36px] w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                        >
                          <option value="">Pilih akun...</option>
                          {activeAccounts.map((acc) => (
                            <option key={acc.id} value={String(acc.id)}>
                              {acc.code} · {acc.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 pr-2">
                        <input
                          type="text"
                          maxLength={240}
                          aria-label={`Keterangan baris ${idx + 1}`}
                          value={line.description}
                          onChange={(e) => updateLine(idx, { description: e.target.value })}
                          placeholder="Opsional"
                          className="min-h-[36px] w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={`Debit baris ${idx + 1}`}
                          value={line.debitIdr}
                          onChange={(e) =>
                            updateLine(idx, {
                              debitIdr: e.target.value,
                              creditIdr: Number(e.target.value) > 0 ? '' : line.creditIdr,
                            })
                          }
                          placeholder="0"
                          className="min-h-[36px] w-full rounded-lg border border-slate-200 bg-white px-2 text-right font-mono text-xs tabular-nums"
                        />
                      </td>
                      <td className="py-2 pr-2">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          aria-label={`Kredit baris ${idx + 1}`}
                          value={line.creditIdr}
                          onChange={(e) =>
                            updateLine(idx, {
                              creditIdr: e.target.value,
                              debitIdr: Number(e.target.value) > 0 ? '' : line.debitIdr,
                            })
                          }
                          placeholder="0"
                          className="min-h-[36px] w-full rounded-lg border border-slate-200 bg-white px-2 text-right font-mono text-xs tabular-nums"
                        />
                      </td>
                      <td className="py-2 text-right">
                        {lines.length > 2 && (
                          <button
                            type="button"
                            onClick={() => removeLine(idx)}
                            aria-label={`Hapus baris ${idx + 1}`}
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
              <span>
                Total Debit: <strong className="text-slate-900">{formatIdr(totalDebit)}</strong>
              </span>
              <span>
                Total Kredit: <strong className="text-slate-900">{formatIdr(totalCredit)}</strong>
              </span>
              <span className={isBalanced ? 'font-sans font-semibold text-emerald-700' : 'font-sans font-semibold text-amber-800'}>
                {isBalanced
                  ? 'Seimbang'
                  : `Selisih ${formatIdr(Math.abs(totalDebit - totalCredit))}`}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={busy || !isBalanced}
                className="min-h-[40px] rounded-xl bg-teal-700 px-5 py-2 text-sm font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {busy ? 'Memposting...' : 'Posting Jurnal'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
