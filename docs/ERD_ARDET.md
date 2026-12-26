# Entity Relationship Diagram (ERD) — ARDET (POS & Backoffice)

Dokumen ini memodelkan struktur basis data relasional aplikasi **ARDET** berdasarkan skema aktual pada `src/db/database.ts`.

- **Mesin Basis Data:** SQLite (`PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`)
- **Total Tabel:** **40 tabel** (terbagi ke dalam 4 modul)
- **Cara Ekspor ke Gambar (PNG/SVG):** Salin blok `mermaid` di bawah ke [mermaid.live](https://mermaid.live), lalu pilih **Export PNG/SVG** untuk dimasukkan ke dokumen Word, Google Docs, atau LaTeX.

---

## 1. ERD Inti (Versi Ringkas untuk Bab Utama Laporan)

Diagram ini menampilkan entitas utama yang menggambarkan alur bisnis menyeluruh dari **autentikasi & hak akses**, **master menu & resep**, **transaksi kasir & shift**, **pembelian & persediaan bahan baku**, hingga **pencatatan jurnal akuntansi *double-entry***.

```mermaid
erDiagram
    roles ||--o{ users : "role utama"
    users ||--o{ cash_sessions : "membuka shift"
    users ||--o{ sales : "melayani transaksi"
    users ||--o{ purchases : "membuat PO"
    users ||--o{ journal_entries : "mencatat jurnal"

    categories ||--o{ products : "mengelompokkan"
    products ||--o{ recipes : "memiliki resep"
    recipes ||--o{ recipe_versions : "berversi"
    recipe_versions ||--o{ recipe_items : "berisi komposisi"
    ingredients ||--o{ recipe_items : "digunakan pada"

    cash_sessions ||--o{ sales : "mencatat penjualan"
    sales ||--|{ sale_items : "memiliki item"
    sales ||--o{ payments : "dibayar melalui"
    sales ||--o{ refunds : "memiliki void/refund"
    products ||--o{ sale_items : "dijual pada"
    recipe_versions ||--o{ sale_items : "acuan HPP & stok"

    suppliers ||--o{ purchases : "menerima PO"
    purchases ||--|{ purchase_items : "berisi item PO"
    purchases ||--o{ goods_receipts : "diterima melalui"
    ingredients ||--o{ purchase_items : "dipesan"
    ingredients ||--o{ stock_movements : "mutasi stok"

    accounts ||--o{ cash_accounts : "memetakan kas/bank"
    cash_accounts ||--o{ payments : "menampung bayar"
    journal_entries ||--|{ journal_lines : "berisi baris"
    accounts ||--o{ journal_lines : "akun debit/kredit"
    products ||--o{ hpp_snapshots : "riwayat HPP"
```

---

## 2. ERD Lengkap per Modul (40 Tabel)

### Modul 1 — Autentikasi, RBAC, Pengaturan & Audit (9 Tabel)

```mermaid
erDiagram
    roles {
        int id PK
        text code UK
        text name
        text description
        int is_system
    }
    permissions {
        int id PK
        text code UK
        text module
        text label
        text description
        int sensitive
    }
    role_permissions {
        int role_id PK,FK
        int permission_id PK,FK
    }
    users {
        int id PK
        text username UK
        text email UK
        text full_name
        text password_hash
        int role_id FK
        int is_active
        int created_by
        text created_at
        text updated_at
    }
    user_roles {
        int user_id PK,FK
        int role_id PK,FK
        int is_primary
        int assigned_by
        text assigned_at
    }
    user_permissions {
        int user_id PK,FK
        int permission_id PK,FK
        int granted
        int updated_by
        text updated_at
    }
    sessions {
        text token_hash PK
        int user_id FK
        text expires_at
        text created_at
    }
    settings {
        text key PK
        text value
        text description
        int updated_by
        text updated_at
    }
    audit_logs {
        int id PK
        int actor_id
        text actor_name
        text actor_role
        text action
        text entity_type
        text entity_id
        text summary
        text before_json
        text after_json
        text created_at
    }

    roles ||--o{ role_permissions : "memiliki izin default"
    permissions ||--o{ role_permissions : "terhubung ke"
    roles ||--o{ users : "role utama"
    users ||--o{ user_roles : "multi-role"
    roles ||--o{ user_roles : "diberikan ke"
    users ||--o{ user_permissions : "override izin"
    permissions ||--o{ user_permissions : "diatur pada"
    users ||--o{ sessions : "memiliki sesi aktif"
```

---

### Modul 2 — Master Data Produk, Bahan Baku, Satuan & Resep (13 Tabel)

```mermaid
erDiagram
    categories {
        int id PK
        text name UK
        text slug UK
        text description
        int sort_order
        int is_active
    }
    products {
        int id PK
        int category_id FK
        text sku UK
        text name
        int selling_price_idr
        int is_available
        int is_archived
        int has_variants
    }
    product_variants {
        int id PK
        int product_id FK
        text sku UK
        text name
        int price_idr
        int is_available
        int is_archived
    }
    modifiers {
        int id PK
        text name
        text group_name
        int price_delta_idr
        int is_available
        int is_archived
    }
    product_modifiers {
        int product_id PK,FK
        int modifier_id PK,FK
    }
    product_price_histories {
        int id PK
        int product_id FK
        int variant_id FK
        int old_price_idr
        int new_price_idr
        text reason
        int changed_by
        text created_at
    }
    units {
        int id PK
        text code UK
        text name
        text category
        int is_base
        int is_active
    }
    unit_conversions {
        int id PK
        int from_unit_id FK
        int to_unit_id FK
        real multiplier
        int is_active
    }
    ingredients {
        int id PK
        text sku UK
        text name
        text category
        int base_unit_id FK
        real current_stock
        real minimum_stock
        int avg_cost_milli_idr
        int is_archived
    }
    suppliers {
        int id PK
        text code UK
        text name
        text contact_person
        text phone
        text email
        text payment_terms
        int is_active
    }
    recipes {
        int id PK
        int product_id FK
        int variant_id FK
        text name
        int is_active
    }
    recipe_versions {
        int id PK
        int recipe_id FK
        int version_number
        text effective_from
        text status
        int created_by
    }
    recipe_items {
        int id PK
        int recipe_version_id FK
        int ingredient_id FK
        real quantity
        int unit_id FK
        real quantity_in_base_unit
    }

    categories ||--o{ products : "berisi"
    products ||--o{ product_variants : "memiliki varian"
    products ||--o{ product_modifiers : "memiliki modifier"
    modifiers ||--o{ product_modifiers : "dipasang pada"
    products ||--o{ product_price_histories : "riwayat harga"
    product_variants ||--o{ product_price_histories : "riwayat varian"

    units ||--o{ unit_conversions : "dari satuan"
    units ||--o{ unit_conversions : "ke satuan"
    units ||--o{ ingredients : "satuan dasar"

    products ||--o{ recipes : "memiliki resep"
    product_variants ||--o{ recipes : "resep varian"
    recipes ||--o{ recipe_versions : "memiliki versi"
    recipe_versions ||--o{ recipe_items : "berisi bahan"
    ingredients ||--o{ recipe_items : "dipakai"
    units ||--o{ recipe_items : "satuan takar"
```

---

### Modul 3 — Operasional POS, Shift, Persediaan & Pembelian (13 Tabel)

```mermaid
erDiagram
    cash_sessions {
        int id PK
        text session_code UK
        int user_id FK
        text status
        int opening_cash_idr
        int expected_cash_idr
        int actual_cash_idr
        int discrepancy_idr
        text opened_at
        int closed_by FK
        text closed_at
    }
    sales {
        int id PK
        text receipt_number UK
        text client_request_id UK
        int cash_session_id FK
        int cashier_id FK
        text customer_name
        text status
        int subtotal_idr
        int discount_idr
        int tax_idr
        int service_charge_idr
        int total_idr
        int total_hpp_milli_idr
        text created_at
    }
    sale_items {
        int id PK
        int sale_id FK
        int product_id FK
        int variant_id FK
        int quantity
        int unit_price_idr
        int modifier_total_idr
        int line_total_idr
        int recipe_version_id FK
        int hpp_total_milli_idr
    }
    payments {
        int id PK
        int sale_id FK
        int cash_session_id FK
        text method
        int cash_account_id FK
        int amount_idr
        int cash_received_idr
        int change_idr
        text paid_at
    }
    refunds {
        int id PK
        int sale_id FK
        int refund_cash_session_id FK
        text refund_type
        int amount_idr
        text method
        int cash_account_id FK
        text reason
        int authorized_by FK
        text created_at
    }
    stock_movements {
        int id PK
        int ingredient_id FK
        text movement_type
        real quantity_delta_base
        real stock_before
        real stock_after
        int total_cost_milli_idr
        text reference_type
        text reference_id
        int actor_id FK
        text created_at
    }
    stock_opnames {
        int id PK
        text opname_number UK
        text status
        int item_count
        int total_variance_items
        int actor_id FK
        text created_at
    }
    stock_opname_items {
        int id PK
        int opname_id FK
        int ingredient_id FK
        real system_stock
        real physical_stock
        real discrepancy
        text reason
        int cost_milli_idr
    }
    purchases {
        int id PK
        text po_number UK
        int supplier_id FK
        text status
        int total_idr
        int paid_amount_idr
        text payment_status
        int created_by FK
        text created_at
    }
    purchase_items {
        int id PK
        int purchase_id FK
        int ingredient_id FK
        real quantity_ordered
        real quantity_received
        int unit_id FK
        real quantity_in_base_ordered
        int unit_price_idr
        int line_total_idr
    }
    goods_receipts {
        int id PK
        text receipt_number UK
        int purchase_id FK
        int supplier_id FK
        int total_received_idr
        int received_by FK
        text created_at
    }
    goods_receipt_items {
        int id PK
        int receipt_id FK
        int purchase_item_id FK
        int ingredient_id FK
        real quantity_received
        int unit_id FK
        real quantity_in_base_unit
        int effective_cost_per_base_milli_idr
    }
    cost_histories {
        int id PK
        int ingredient_id FK
        text source_type
        int prev_avg_cost_milli_idr
        int new_avg_cost_milli_idr
        real quantity_base_added
        int created_by FK
        text created_at
    }

    cash_sessions ||--o{ sales : "berisi transaksi"
    cash_sessions ||--o{ payments : "penerimaan shift"
    cash_sessions ||--o{ refunds : "refund pada shift"
    sales ||--|{ sale_items : "detail item"
    sales ||--o{ payments : "pembayaran"
    sales ||--o{ refunds : "void atau refund"

    stock_opnames ||--|{ stock_opname_items : "detail opname"
    purchases ||--|{ purchase_items : "detail PO"
    purchases ||--o{ goods_receipts : "penerimaan barang"
    goods_receipts ||--|{ goods_receipt_items : "detail terima"
    purchase_items ||--o{ goods_receipt_items : "realisasi item PO"
```

*(Catatan: `ingredient_id` pada `stock_movements`, `stock_opname_items`, `purchase_items`, `goods_receipt_items`, dan `cost_histories` merujuk ke `ingredients(id)`; `supplier_id` merujuk ke `suppliers(id)`; `user_id`/`cashier_id`/`authorized_by`/`actor_id`/`created_by`/`received_by` merujuk ke `users(id)`; `product_id`/`variant_id`/`recipe_version_id` merujuk ke tabel Modul 2; dan `cash_account_id` merujuk ke `cash_accounts(id)` di Modul 4.)*

---

### Modul 4 — Keuangan, HPP & Akuntansi *Double-Entry* (5 Tabel)

```mermaid
erDiagram
    accounts {
        int id PK
        text code UK
        text name
        text account_type
        text normal_balance
        int parent_id FK
        int is_system
        int is_active
    }
    cash_accounts {
        int id PK
        text code UK
        text name
        text account_type
        int coa_account_id FK
        text account_number
        text bank_name
        int is_default
        int is_active
    }
    journal_entries {
        int id PK
        text journal_number UK
        text entry_date
        text description
        text source_type
        text source_id
        text source_ref
        text status
        int reversed_by_journal_id FK
        int reverses_journal_id FK
        int total_debit_idr
        int total_credit_idr
        int created_by FK
        text created_at
    }
    journal_lines {
        int id PK
        int journal_id FK
        int account_id FK
        int debit_idr
        int credit_idr
        text description
    }
    hpp_snapshots {
        int id PK
        text snapshot_code UK
        int product_id FK
        int variant_id FK
        int recipe_version_id FK
        int selling_price_idr
        int hpp_milli_idr
        int hpp_idr
        int gross_profit_idr
        real margin_percent
        int created_by FK
        text created_at
    }

    accounts ||--o{ accounts : "sub-akun hierarki"
    accounts ||--o{ cash_accounts : "akun buku besar"
    journal_entries ||--o| journal_entries : "jurnal pembalik"
    journal_entries ||--|{ journal_lines : "memiliki baris"
    accounts ||--o{ journal_lines : "dicatat pada akun"
```

---

## 3. Ringkasan Kardinalitas & Aturan Integritas Utama

| Relasi | Kardinalitas | Tujuan Bisnis / Integritas Data |
| --- | :---: | --- |
| `roles` → `users` & `user_roles` | `1 : N` / `N : M` | Mendukung 5 peran sistem (`owner`, `admin`, `manager`, `kasir`, `inventory_staff`), multi-role, dan *override* izin per pengguna (`user_permissions`). |
| `users` → `cash_sessions` | `1 : N` (maks. 1 *open*) | Mencegah 1 akun membuka dua shift kasir aktif sekaligus lintas perangkat (dijaga *partial unique index*). |
| `cash_sessions` → `sales` → `sale_items` | `1 : N` → `1 : N` | Setiap penjualan terikat pada shift aktif, memiliki `client_request_id` unik untuk mencegah transaksi ganda (*idempotency*). |
| `products` → `recipes` → `recipe_versions` → `recipe_items` | `1 : N` berjenjang | Menyimpan riwayat versi resep agar perhitungan HPP dan mutasi stok transaksi lama tetap akurat saat resep berubah. |
| `suppliers` → `purchases` → `goods_receipts` | `1 : N` → `1 : N` | Mendukung penerimaan barang parsial (*partial receive*) dan pembaruan harga rata-rata tertimbang (*Weighted Average*) di `cost_histories`. |
| `journal_entries` → `journal_lines` | `1 : N` | Menjaga prinsip akuntansi *double-entry* (`total_debit_idr = total_credit_idr`) dengan mekanisme jurnal pembalik (`reverses_journal_id`). |
| `audit_logs` & `settings` | Mandiri | Mencatat jejak audit perubahan data sensitif (*before/after*) dan menyimpan konfigurasi outlet/struk/pajak. |
