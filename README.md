# SOJU FnB — Backend API (`v3.5.0`)

REST API Backend untuk ekosistem **SOJU FnB** (Web Storefront Next.js & Mobile App Flutter), dibangun menggunakan **Express 5**, **TypeScript**, **Prisma ORM**, dan **MySQL**.

---

## Tech Stack

- **Runtime & Framework:** Node.js, Express 5, TypeScript
- **Database & ORM:** MySQL 8 (Aiven Cloud / Lokal) + Prisma ORM
- **Autentikasi & Keamanan:** JWT Access + HttpOnly Refresh Token, `bcrypt`, `helmet`, `express-rate-limit`, CORS allowlist
- **Pembayaran:** Midtrans Snap (Sandbox Demo) dengan `Idempotency-Key`, verifikasi `gross_amount`, dan rollback kuota voucher otomatis
- **Object Storage:** Cloudflare R2 / S3-compatible (`@aws-sdk/client-s3`) untuk foto produk, banner CMS, & avatar
- **Email & Notifikasi:** Brevo HTTP API / SMTP, Web Push (VAPID `web-push`), dan Server-Sent Events (SSE)
- **Asisten AI SOJU:** Hybrid RAG 3 jalur (SQL terstruktur + Vector Embedding + Full-Text) via Google Gemini & OpenRouter

---

## URL Produksi

- **API Origin (Render):** `https://1backend-kakdea-fnb.onrender.com`
- **Health Check:** `https://1backend-kakdea-fnb.onrender.com/api/health`
- **Web Storefront (Vercel):** `https://1-web-f-kakdea-fn-b.vercel.app`

---

## Struktur Folder

```text
.
├── prisma/
│   ├── schema.prisma          # Skema database Prisma (MySQL)
│   ├── migrations/            # Riwayat migrasi SQL
│   └── seed*.ts               # Seeder produk, CMS, AI knowledge, & super admin
├── src/
│   ├── index.ts               # Entry point server Express
│   ├── middleware/            # Auth JWT, RBAC, CORS, security, & rate limit
│   ├── routes/                # Route handler REST API (/api/v1 & /api/public)
│   ├── services/              # Business logic (pricing, Midtrans, AI RAG, R2, email, push)
│   └── utils/                 # Helper validasi, timezone WIB, & formatter
├── tests/                     # Unit, integration, & RAG evaluation tests (Vitest)
├── .env.example               # Template environment variables
├── Dockerfile                 # Image produksi
└── render.yaml                # Blueprint deploy Render
```

---

## Endpoint Utama

| Prefix | Deskripsi |
| :--- | :--- |
| `/api/health` | Status kesehatan server & koneksi database |
| `/api/v1/auth` | Register (auto-verify customer), login, refresh token, lupa sandi, profil & avatar R2 |
| `/api/public/products` | Katalog produk publik aktif, harga promo/grosir, & media R2 |
| `/api/v1/products` | CRUD katalog produk, varian, & upload foto R2 (Admin/Super Admin) |
| `/api/v1/orders` | Checkout (`Idempotency-Key`), Snap token Midtrans, webhook notifikasi, & status pesanan |
| `/api/v1/promos` | Manajemen promo publik, flash sale, grosir, & kode voucher |
| `/api/v1/customers` | CRM 360° daftar pelanggan aktif, riwayat transaksi, & keluhan |
| `/api/v1/customer-campaigns` | Broadcast promo via Email (Brevo) & tautan WhatsApp |
| `/api/v1/notifications` | Notifikasi real-time SSE, daftar notifikasi, & tandai semua dibaca |
| `/api/v1/ai` | Asisten AI SOJU Hybrid RAG + draf pendataan kas (konfirmasi manual) |
| `/api/v1/dashboard` | Ringkasan arus kas, analitik, ekspor Excel, & log aktivitas audit/stok |

---

## Instalasi & Menjalankan Lokal

1. **Install dependencies & generate Prisma Client:**
   ```bash
   npm install
   npm run prisma:generate
   ```

2. **Siapkan environment variables:**
   Salin `.env.example` menjadi `.env`, lalu isi kredensial database, JWT, Midtrans, R2/S3, Brevo, VAPID, dan Gemini/OpenRouter.
   ```bash
   cp .env.example .env
   ```

3. **Sinkronkan database & jalankan seeder:**
   ```bash
   npm run db:bootstrap:prod
   ```

4. **Jalankan server development:**
   ```bash
   npm run dev
   ```

---

## Perintah Build & Pengujian

```bash
npm run build        # Kompilasi TypeScript ke dist/
npm start            # Menjalankan server produksi (dist/index.js)
npm test             # Menjalankan seluruh unit & integration test (Vitest)
npm run test:rag     # Menjalankan suite evaluasi Hybrid RAG
```

---

## Dokumentasi Rilis & Lisensi

- [CHANGELOG.md](./CHANGELOG.md) — Riwayat perubahan versi
- [RELEASE_NOTES.md](./RELEASE_NOTES.md) — Catatan rilis `v3.5.0`
- [LICENSE](./LICENSE) — Lisensi MIT
