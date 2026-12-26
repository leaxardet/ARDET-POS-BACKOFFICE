# Panduan Operasional, Dokumentasi & Checklist UAT — Gavii POS & Backoffice

Dokumen ini menjadi panduan serah-terima **Fase 6: Quality Assurance** untuk pengujian penerimaan pengguna (*User Acceptance Testing* / UAT) bersama tim **Gavii Coffee**.

---

## 1. Alur Kerja End-to-End yang Benar

Ikuti urutan ini agar **stok, HPP, dan jurnal otomatis** selalu akurat sejak hari pertama:

1. **Master Data (Fase 2)**
   - Buat kategori, satuan & konversi (`kg → g`, `L → ml`, `pack/box → pcs`), supplier, bahan baku, produk, varian/modifier.
   - Susun **Resep berversi** untuk setiap produk/varian sebelum mulai berjualan di POS.
2. **Stok Awal & Pembelian (Fase 3)**
   - Untuk **stok awal usaha / modal pemilik** → gunakan **Stok & Bahan Baku → Mutasi Stok → `Stok Awal (+)`**. Jurnal otomatis masuk ke `1201 Persediaan` (Debit) & `3101 Modal Pemilik` (Kredit), **tidak memengaruhi HPP/Laba Rugi**.
   - Untuk **pembelian rutin ke supplier** → gunakan **Supplier & PO → Buat PO → Penerimaan Barang → Pembayaran PO**.
   - Gunakan **Stock Opname** *hanya* untuk mencocokkan selisih fisik berkala (hilang/rusak/susut/lebih kecil). Surplus opname masuk ke `5201` dan menurunkan total HPP.
3. **Saldo Awal Kas & Bank (Sekali Saja di Awal)**
   - Jika ada saldo kas tunai / rekening bank sebelum mulai pakai aplikasi, catat **1 kali** lewat **Keuangan → Jurnal Manual** (`Debit 1101/1102`, `Kredit 3101 Modal Pemilik`).
   - *Catatan*: **Kas Awal Laci saat Buka Shift POS tidak perlu dijurnal manual tiap hari** — nilainya dipakai untuk rekonsiliasi fisik laci saat tutup shift.
4. **Operasional Harian POS (Fase 3)**
   - Buka Shift → Terima pesanan (Tunai / QRIS / Transfer) → Tutup Shift & cocokkan selisih laci.
   - Pemotongan stok bahan baku, HPP (`5101`), pendapatan (`4101`), diskon (`4102`), retur (`4103`), pajak PB1 (`2102`), dan kas/bank (`1101/1102/1103`) tercatat otomatis.
5. **Biaya Operasional di Luar POS (Fase 4)**
   - Gaji, sewa, listrik, gas, pemasaran, dll. dicatat di menu **Keuangan → Pengeluaran**.
6. **Pantau Performa & Laporan (Fase 4 & 5)**
   - Gunakan **Dashboard Analitik** (sesuai hak akses role) dan **Laporan** (Buku Besar, Neraca Saldo, Laba Rugi, Neraca, Arus Kas, Penjualan, Stok) dengan filter periode WIB.

---

## 2. Panduan Cepat Akun CoA (Chart of Accounts)

| Awalan | Kelompok | Contoh Akun | Fungsi Utama |
|---|---|---|---|
| **1xxx** | Aset | `1101` Kas Tunai, `1102` Bank, `1103` QRIS, `1201` Persediaan, `1202` Uang Muka PO | Harta yang dimiliki outlet |
| **2xxx** | Liabilitas | `2101` Hutang Supplier, `2102` Hutang PB1, `2103` Hutang Service Charge | Kewajiban ke supplier/negara/karyawan |
| **3xxx** | Ekuitas | `3101` Modal Pemilik, `3201` Laba Ditahan | Modal awal & akumulasi laba |
| **4xxx** | Pendapatan | `4101` Penjualan F&B, `4102` Diskon, `4103` Retur & Void, `4201` Lain-lain | Penjualan bersih |
| **5xxx** | HPP | `5101` HPP Bahan Baku, `5201` Selisih/Kerusakan Persediaan | Biaya bahan yang terpakai / selisih stok |
| **6xxx** | Beban | `6101` Operasional, `6102` Gaji, `6103` Sewa & Utilitas, `6104` Pemasaran | Biaya operasional di luar resep |

---

## 3. Aturan Bisnis Utama Sistem

- **Penilaian Persediaan & HPP**: *Weighted Average* (presisi *milli-IDR* agar tidak terjadi selisih pembulatan).
- **Stok Negatif POS**: **Ditolak** (`409 Conflict`) bila bahan baku tidak mencukupi — tanpa meninggalkan jurnal atau mutasi yatim.
- **Keseimbangan Jurnal**: Semua jurnal wajib seimbang (`Total Debit === Total Kredit`). Jurnal otomatis dari POS/PO/Opname terkunci dari pembalikan manual langsung agar sinkron dengan dokumen operasional.
- **Pajak & Service Charge**: Opsional sesuai pengaturan di menu **Pengaturan & Backup**.
- **Audit Trail**: Seluruh login, perubahan master data, transaksi, opname, jurnal, dan backup tercatat beserta aktor dan waktu.

---

## 4. Checklist UAT Bersama Pengguna Gavii

### A. Owner / Admin
- [ ] Login berhasil dan seluruh menu sesuai role tampil.
- [ ] Verifikasi pembuatan produk, bahan baku, satuan, supplier, dan resep aktif.
- [ ] Verifikasi **Stok Awal (+)** masuk ke `3101 Modal Pemilik` (HPP tetap Rp 0).
- [ ] Verifikasi **PO → Uang Muka (opsional) → Penerimaan Barang → Pembayaran Supplier** memperbarui `1201`, `1202`, `2101`, dan `avg_cost` *Weighted Average*.
- [ ] Verifikasi peringatan muncul di **Stock Opname** jika menaikkan stok dari posisi `0`.
- [ ] Verifikasi **Laba Rugi**, **Neraca Saldo**, **Neraca** (`Aset = Liabilitas + Ekuitas + Laba Berjalan`), dan **Dashboard Analitik** menunjukkan angka identik.
- [ ] Verifikasi fitur **Verifikasi Integritas**, **Unduh Backup**, dan **Audit Log**.

### B. Manager
- [ ] Dapat melihat analitik penjualan outlet (termasuk laba kotor), stok (dengan biaya), dan PO.
- [ ] **Tidak** dapat mengakses jurnal GL penuh, Neraca, Laba Rugi, atau Backup/Restore.

### C. Kasir
- [ ] Buka shift dengan kas awal laci, lakukan transaksi Tunai / QRIS / Transfer, terapkan diskon/modifier, dan uji cetak struk / riwayat.
- [ ] Uji penolakan transaksi saat stok bahan tidak mencukupi.
- [ ] Uji tutup shift dan validasi selisih kas fisik vs ekspektasi.
- [ ] Pastikan Dashboard Kasir **hanya** menampilkan penjualan pribadi tanpa HPP, laba, kas outlet, atau PO.

### D. Inventory Staff
- [ ] Dapat mengelola stok, mutasi, opname, dan penerimaan PO.
- [ ] Pastikan Dashboard Inventory Staff **tidak** menampilkan omzet penjualan, laba rugi, atau saldo kas.

---

## 5. Backup, Restore & Pemecahan Masalah Umum

- **Backup Berkala**: Masuk ke **Pengaturan & Backup → Verifikasi Integritas** (pastikan status OK untuk SQLite dan *double-entry*), lalu klik **Unduh Backup**.
- **HPP Tiba-tiba Negatif**: Periksa `5201 · Beban Selisih / Kerusakan Persediaan` di Buku Besar. Biasanya disebabkan input stok baru melalui **Stock Opname** bukan **Stok Awal (+)** atau **PO**. Perbaiki dengan jurnal reklasifikasi `Debit 5201`, `Kredit 3101`.
- **Transaksi POS HPP = Rp 0**: Periksa apakah produk tersebut sudah memiliki **Resep berstatus `active`** sebelum transaksi dilakukan.
- **Lupa Password / Akses Terkunci**: Owner/Admin dapat mengatur ulang sandi atau menonaktifkan akun melalui menu **Karyawan & Akses**.
