# SOJU Backend API (`-1Backend-kakdea-FnB`) — Agent & Developer Guide

## 1. Arsitektur & Stack
- **Runtime:** Node.js + Express v5 + TypeScript (`src/index.ts`)
- **ORM & DB:** Prisma (`prisma/schema.prisma`) + MySQL
- **Testing:** Vitest + Supertest (`tests/*.test.ts`)
- **Keamanan:** Helmet, CORS allowlist, Rate Limiter (`authRateLimiter`, `aiRateLimiter`), HttpOnly cookies + Bearer JWT, Refresh Token rotation (`refresh_session`).

## 2. Endpoint Penting (Tahap 1–2)
- **Unified Login:** `POST /api/v1/auth/unified-login` — cek `pengguna` (staff) terlebih dahulu, lalu `pelanggan` (customer); mengembalikan `{ portal: 'ADMIN' | 'CUSTOMER', role, token, refreshToken, user | customer }`. Endpoint lama `/api/v1/auth/login` dan `/api/customer/auth/masuk` tetap dipertahankan.
- **Notifikasi & Push (Gratis):**
  - Staff: `/api/v1/notifications` (`GET /`, `GET /stream` SSE, `GET /vapid-public-key`, `POST /subscribe`, `DELETE /subscribe`, `PATCH /read-all`, `PATCH /:id/read`).
  - Customer: `/api/customer/notifications` (rute identik, terisolasi oleh `authenticateCustomer`).
  - Trigger otomatis terpasang di `POST /api/customer/checkout`, `applyMidtransPaymentUpdate` (saat `PAID`), dan `PATCH /api/v1/customer-orders/:id/status`.
- **Transaksi:** `GET /api/v1/transactions` mendukung filter `arah=PEMASUKAN|PENGELUARAN`, `jenis_transaksi_id`, `tanggal_mulai`, `tanggal_selesai`, `search`, `page`, `limit`. Kode transaksi memakai `src/utils/transactionCode.ts` (`INV-YYYYMMDD-NNN`, `EXP-YYYYMMDD-NNN`).
- **Midtrans (`src/services/midtransService.ts`):**
  - `POST /api/customer/checkout` menerima `clientSource: 'web' | 'mobile'` untuk memilih callback URL (`MIDTRANS_FINISH_URL` vs `MIDTRANS_MOBILE_FINISH_URL` / `${WEB_APP_URL}/payment/return`).
  - **Invarian Bisnis:** Saat `PAID`, `pesanan_pelanggan.status` **tetap `MENUNGGU_KONFIRMASI`** hingga dikonfirmasi staff secara manual.

## 3. Aturan RBAC v3.0
- `POST /api/v1/products`, `DELETE /api/v1/products/:id`: `SUPER_ADMIN` only.
- `PUT /api/v1/products/:id`: `ADMIN` & `SUPER_ADMIN`, namun `ADMIN` **diblokir (`403`)** jika mengubah `hargaDefault`.
- `/api/v1/cms/*`: `ADMIN` & `SUPER_ADMIN`.
- `/api/v1/customers`: `GET` untuk `ADMIN` & `SUPER_ADMIN`; `PATCH /:id/status` khusus `SUPER_ADMIN`.
- `/api/v1/customer-campaigns/*`, `/api/v1/audit-log/*`, `/api/v1/users/*`, `/api/v1/reports/laba-rugi`: khusus `SUPER_ADMIN`.
- `/api/v1/reports/export/*`: `ADMIN` & `SUPER_ADMIN`.

## 4. Email & Push Env Vars
- **Brevo API (Prioritas #1):** `BREVO_API_KEY`, `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`.
- **Web Push VAPID (Opsional, Gratis):** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (buat sekali via `npx web-push generate-vapid-keys`).

## 5. Perintah Wajib
```bash
npx prisma validate && npx prisma generate
npx prisma migrate deploy   # saat MySQL lokal/server aktif
npm run build
npm test
```
