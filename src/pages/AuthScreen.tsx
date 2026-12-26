import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, Info, Lock, ShieldCheck, Store, UserPlus } from 'lucide-react';
import { api, setAuthToken } from '../api/client.ts';
import { ErrorBanner } from '../components/LiquidGlass.tsx';
import { validateEmail, validatePasswordStrength, validateUsername } from '../lib/userValidation.ts';
import type { AuthUser } from '../types/foundation.ts';

type AuthMode = 'login' | 'register';

export function AuthScreen({
  needsOwnerSetup,
  onAuthenticated,
}: {
  needsOwnerSetup: boolean;
  onAuthenticated: (user: AuthUser) => void;
}) {
  const [authMode, setAuthMode] = useState<AuthMode>(needsOwnerSetup ? 'register' : 'login');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAuthMode(needsOwnerSetup ? 'register' : 'login');
  }, [needsOwnerSetup]);

  function switchMode(next: AuthMode) {
    if (loading) return;
    setAuthMode(next);
    setError(null);
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
  }

  async function handleSetupSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanName = fullName.trim();
    const cleanUsername = username.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase();

    if (cleanName.length < 2) {
      setError('Nama lengkap minimal 2 karakter.');
      return;
    }
    const uCheck = validateUsername(cleanUsername);
    if (!uCheck.valid) {
      setError(uCheck.error ?? 'Format username tidak valid.');
      return;
    }
    const eCheck = validateEmail(cleanEmail);
    if (!eCheck.valid) {
      setError(eCheck.error ?? 'Format email tidak valid.');
      return;
    }
    const pCheck = validatePasswordStrength(password);
    if (!pCheck.valid) {
      setError(pCheck.error ?? 'Kata sandi minimal 8 karakter.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Konfirmasi kata sandi tidak cocok.');
      return;
    }

    setLoading(true);
    try {
      const result = await api.setupOwner({
        fullName: cleanName,
        username: cleanUsername,
        email: cleanEmail,
        password,
      });
      setAuthToken(result.token);
      onAuthenticated(result.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat akun Owner.';
      setError(msg);
      if (msg.includes('sudah terdaftar')) {
        setAuthMode('login');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const cleanId = identifier.trim();
    if (!cleanId || !password) {
      setError('Username/email dan kata sandi wajib diisi.');
      return;
    }

    setLoading(true);
    try {
      const result = await api.login({ identifier: cleanId, password });
      setAuthToken(result.token);
      onAuthenticated(result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke sistem.');
    } finally {
      setLoading(false);
    }
  }

  const hasUsernameSpace = /\s/.test(username);
  const normalizedUsername = username.trim().toLowerCase();

  return (
    <main className="glass-canvas flex min-h-screen items-center justify-center p-4 sm:p-8">
      <div className="grid w-full max-w-5xl items-stretch gap-6 lg:grid-cols-12">
        <section className="glass-chrome order-2 flex flex-col justify-between rounded-[28px] p-6 sm:p-8 lg:order-1 lg:col-span-5">
          <div>
            <div className="flex items-center gap-2.5 text-teal-800">
              <Store className="h-5 w-5" aria-hidden="true" />
              <span className="font-display text-sm font-bold tracking-[0.14em] uppercase">ARDET</span>
            </div>
            <h1 className="mt-5 text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance]">
              Integrated POS &amp; Backoffice
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">
              Satu sistem terintegrasi untuk transaksi kasir, pengendalian bahan baku berbasis resep,
              perhitungan HPP, dan pencatatan keuangan double-entry untuk UMKM F&amp;B.
            </p>
          </div>

          <div className="mt-8 space-y-4 border-t border-slate-900/[0.07] pt-6 text-sm text-slate-600">
            <div>
              <p className="font-semibold text-slate-900">Keamanan &amp; Kontrol Akses Granular</p>
              <p className="mt-0.5 text-xs text-slate-500">
                Setiap akun dilindungi enkripsi scrypt dan otorisasi permission terverifikasi di server.
              </p>
            </div>
            <div>
              <p className="font-semibold text-slate-900">Aturan Bisnis Disepakati</p>
              <p className="mt-0.5 text-xs text-slate-500">
                HPP Weighted Average · Tolak Stok Negatif · Pajak Opsional · Audit Trail Aktif
              </p>
            </div>
          </div>
        </section>

        <section className="glass-chrome order-1 rounded-[28px] p-6 sm:p-8 lg:order-2 lg:col-span-7">
          {/* Segmented Mode Switcher: Masuk | Daftar */}
          <div
            role="tablist"
            aria-label="Pilih mode autentikasi"
            className="glass-segmented grid grid-cols-2 rounded-2xl p-1 mb-6"
          >
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              data-active={authMode === 'login'}
              onClick={() => switchMode('login')}
              className="glass-segmented-item inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-all"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>Masuk</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'register'}
              data-active={authMode === 'register'}
              onClick={() => switchMode('register')}
              className="glass-segmented-item inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-all"
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              <span>Daftar</span>
            </button>
          </div>

          {authMode === 'register' ? (
            needsOwnerSetup ? (
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-teal-800">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Pendaftaran Akun Pertama</span>
                </div>
                <h2 className="mt-2 text-2xl font-bold text-slate-900">Buat Akun Owner Pertama</h2>
                <p className="mt-1 text-sm text-slate-600">
                  Belum ada pengguna terdaftar. Daftarkan akun Owner utama untuk mulai mengelola outlet dan
                  menambahkan akun staf lainnya.
                </p>

                {error && (
                  <div className="mt-5">
                    <ErrorBanner message={error} onDismiss={() => setError(null)} />
                  </div>
                )}

                <form onSubmit={handleSetupSubmit} noValidate className="mt-6 space-y-4">
                  <div>
                    <label htmlFor="setup-fullname" className="block text-sm font-medium text-slate-800">
                      Nama Lengkap
                    </label>
                    <input
                      id="setup-fullname"
                      type="text"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="Contoh: Wahyu Ardiansyah"
                      className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="setup-username" className="block text-sm font-medium text-slate-800">
                        Username
                      </label>
                      <input
                        id="setup-username"
                        type="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        value={username}
                        onChange={(e) => {
                          setUsername(e.target.value);
                          if (error) setError(null);
                        }}
                        placeholder="owner.gavi"
                        className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                      />
                      <p className="mt-1 text-[11px] leading-snug text-slate-500">
                        3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung (tanpa spasi).
                      </p>
                      {username.length > 0 && (hasUsernameSpace || normalizedUsername !== username) && (
                        <p
                          className={`mt-1 text-[11px] font-medium ${
                            hasUsernameSpace ? 'text-red-700' : 'text-teal-700'
                          }`}
                        >
                          {hasUsernameSpace
                            ? 'Spasi tidak diperbolehkan pada username.'
                            : `Akan disimpan sebagai: @${normalizedUsername}`}
                        </p>
                      )}
                    </div>
                    <div>
                      <label htmlFor="setup-email" className="block text-sm font-medium text-slate-800">
                        Email
                      </label>
                      <input
                        id="setup-email"
                        type="email"
                        autoComplete="email"
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (error) setError(null);
                        }}
                        placeholder="owner@email.com"
                        className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                      />
                    </div>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="setup-password" className="block text-sm font-medium text-slate-800">
                        Kata Sandi (min. 8 karakter)
                      </label>
                      <div className="relative mt-1.5">
                        <input
                          id="setup-password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={password}
                          onChange={(e) => {
                            setPassword(e.target.value);
                            if (error) setError(null);
                          }}
                          placeholder="Minimal 8 karakter"
                          className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 pr-10 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                          className="absolute inset-y-0 right-2 flex items-center px-1.5 text-slate-400 hover:text-slate-700"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="setup-confirm" className="block text-sm font-medium text-slate-800">
                        Konfirmasi Kata Sandi
                      </label>
                      <input
                        id="setup-confirm"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => {
                          setConfirmPassword(e.target.value);
                          if (error) setError(null);
                        }}
                        placeholder="Ulangi kata sandi"
                        className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={loading}
                      className="glass-btn-primary min-h-[44px] w-full rounded-[14px] px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
                    >
                      {loading ? 'Menyimpan Akun Owner...' : 'Daftar & Masuk sebagai Owner'}
                    </button>
                  </div>

                  <p className="pt-1 text-center text-xs text-slate-600">
                    Sudah punya akun?{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('login')}
                      className="font-semibold text-teal-800 hover:underline"
                    >
                      Masuk di sini
                    </button>
                  </p>
                </form>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2 text-xs font-medium text-teal-800">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Pendaftaran Akun</span>
                </div>
                <h2 className="mt-2 text-2xl font-bold text-slate-900">Pendaftaran Dikelola Owner</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                  Akun Owner utama sudah terdaftar di sistem ini. Demi menjaga keamanan data penjualan,
                  stok, dan keuangan, pendaftaran mandiri dari luar ditutup otomatis.
                </p>

                <div className="mt-5 flex items-start gap-3 rounded-2xl border border-teal-200/80 bg-teal-50/70 p-4 text-sm text-teal-950">
                  <Info className="mt-0.5 h-5 w-5 shrink-0 text-teal-700" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold">Cara mendapatkan akun staf baru</p>
                    <p className="text-xs leading-relaxed text-teal-900/90">
                      Minta <strong>Owner</strong> atau Admin yang berwenang untuk masuk, lalu membuka menu{' '}
                      <strong>Karyawan &amp; Akses → Tambah Karyawan</strong> dan menentukan role (Kasir,
                      Inventory Staff, Manager, atau Admin).
                    </p>
                  </div>
                </div>

                <div className="mt-6">
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="glass-btn-primary min-h-[44px] w-full rounded-[14px] px-5 py-2.5 text-sm font-semibold"
                  >
                    Kembali ke Halaman Masuk
                  </button>
                </div>
              </div>
            )
          ) : (
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-teal-800">
                <Lock className="h-4 w-4" aria-hidden="true" />
                <span>Autentikasi Sistem</span>
              </div>
              <h2 className="mt-2 text-2xl font-bold text-slate-900">Masuk ke Sistem</h2>
              <p className="mt-1 text-sm text-slate-600">
                Gunakan username atau email terdaftar sesuai role Anda (Owner, Admin, Manager, Kasir, atau
                Inventory Staff).
              </p>

              {needsOwnerSetup && (
                <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-amber-200/80 bg-amber-50/85 px-4 py-3 text-xs leading-relaxed text-amber-950">
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <span>
                    Belum ada akun terdaftar di database ini. Jika ini pertama kalinya Anda membuka sistem,
                    silakan pilih tab{' '}
                    <button
                      type="button"
                      onClick={() => switchMode('register')}
                      className="font-semibold underline hover:text-amber-800"
                    >
                      Daftar
                    </button>{' '}
                    untuk membuat akun Owner pertama.
                  </span>
                </div>
              )}

              {error && (
                <div className="mt-5">
                  <ErrorBanner message={error} onDismiss={() => setError(null)} />
                </div>
              )}

              <form onSubmit={handleLoginSubmit} noValidate className="mt-6 space-y-4">
                <div>
                  <label htmlFor="login-identifier" className="block text-sm font-medium text-slate-800">
                    Username atau Email
                  </label>
                  <input
                    id="login-identifier"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="owner.gavi atau email@anda.com"
                    className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                  />
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                    Kata Sandi
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (error) setError(null);
                      }}
                      placeholder="Masukkan kata sandi"
                      className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white/90 px-3.5 pr-10 text-sm text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                      className="absolute inset-y-0 right-2 flex items-center px-1.5 text-slate-400 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div className="pt-2">
                  <button
                    type="submit"
                    disabled={loading}
                    className="glass-btn-primary min-h-[44px] w-full rounded-[14px] px-5 py-2.5 text-sm font-semibold disabled:opacity-50"
                  >
                    {loading ? 'Memverifikasi...' : 'Masuk'}
                  </button>
                </div>

                <p className="pt-1 text-center text-xs text-slate-600">
                  {needsOwnerSetup ? 'Belum punya akun?' : 'Butuh akun staf baru?'}{' '}
                  <button
                    type="button"
                    onClick={() => switchMode('register')}
                    className="font-semibold text-teal-800 hover:underline"
                  >
                    {needsOwnerSetup ? 'Daftar di sini' : 'Info pendaftaran'}
                  </button>
                </p>
              </form>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
