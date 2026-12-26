import { ArrowLeft, Layers } from 'lucide-react';
import { GlassPanel } from '../components/LiquidGlass.tsx';

const MODULE_SPECS: Record<
  'hpp' | 'finance' | 'reports',
  { title: string; phase: string; scope: string[] }
> = {
  hpp: {
    title: 'HPP Management',
    phase: 'Fase 4 · Financial System',
    scope: [
      'Menghitung biaya bahan baku per produk sesuai resep dan biaya Weighted Average.',
      'Menampilkan margin kotor serta menyimpan histori perubahan HPP.',
    ],
  },
  finance: {
    title: 'Financial Management & Accounting',
    phase: 'Fase 4 · Financial System',
    scope: [
      'Chart of Accounts (CoA), kas/rekening, jurnal otomatis dari POS & purchasing.',
      'Jurnal manual/pembalikan dengan validasi seimbang (debit = kredit) dan audit trail.',
    ],
  },
  reports: {
    title: 'Laporan Operasional & Keuangan',
    phase: 'Fase 4 & 5 · Financial & Analytics',
    scope: [
      'Buku besar, neraca saldo, laba rugi, neraca, serta laporan penjualan & stok aktual.',
      'Filter periode dan pembatasan akses sesuai izin role pengguna.',
    ],
  },
};

export function ModuleRoadmapPage({
  route,
  onBackDashboard,
}: {
  route: keyof typeof MODULE_SPECS;
  onBackDashboard: () => void;
}) {
  const spec = MODULE_SPECS[route];

  return (
    <GlassPanel className="p-8">
      <div className="flex items-center gap-2 text-xs font-medium text-teal-800">
        <Layers className="h-4 w-4" aria-hidden="true" />
        <span>{spec.phase}</span>
      </div>
      <h1 className="mt-2 text-2xl font-bold text-slate-900">{spec.title}</h1>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
        Akses Anda ke modul ini sudah terverifikasi oleh sistem permission. Fitur fungsional penuh akan
        dibangun pada Fase 4 (HPP &amp; Akuntansi) dan Fase 5 (Analitik) sesuai peta jalan PRD.
      </p>

      <div className="mt-6 rounded-2xl border border-slate-200/80 bg-white/80 p-5">
        <h2 className="text-sm font-semibold text-slate-900">Cakupan Sesuai PRD</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-slate-600">
          {spec.scope.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>

      <div className="mt-6">
        <button
          type="button"
          onClick={onBackDashboard}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Kembali ke Dashboard</span>
        </button>
      </div>
    </GlassPanel>
  );
}
