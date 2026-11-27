# Release Notes — SOJU FnB Backend (`v2.1.0`)

**Tanggal Rilis:** 27 November 2026  
**Branch:** `feat/midtrans-openrouter-ai-email`

---

## Ringkasan Perubahan

### 1. Integrasi Pembayaran Midtrans Snap + Webhook SHA-512
- Menambahkan enum `StatusPembayaran` dan field Midtrans (`paymentStatus`, `midtransOrderId`, `snapToken`, `snapRedirectUrl`, `paymentType`, `paidAt`, `paymentExpiredAt`) pada model `PesananPelanggan` (`prisma/schema.prisma` + migrasi SQL `20261127000000_midtrans_payment_fields`).
- Menambahkan `src/services/midtransService.ts` untuk pembuatan transaksi Snap (Sandbox & Production) dan validasi signature SHA-512.
- Menambahkan endpoint webhook `POST /api/webhooks/midtrans` (`src/routes/midtransWebhook.ts`) dengan verifikasi `signature_key` otomatis untuk pembaruan status pembayaran real-time (`SETTLEMENT`, `PENDING`, `EXPIRE`, `CANCEL`, `FAILURE`).
- Memperbaiki validasi multi-varian produk di `src/routes/customer.ts` agar pilihan varian dipisah koma (mis. `"pedas, enak"`) tervalidasi per item secara akurat.
- Menambahkan suite pengujian `tests/midtrans-webhook.test.ts`.

### 2. Hybrid RAG Soju AI — Support OpenRouter & Action Draft Tambah Barang
- Menambahkan dukungan multi-provider AI pada `src/services/ai/geminiClient.ts` (`AI_PROVIDER=auto|openrouter|gemini`):
  - Mendukung OpenRouter Chat Completions (`OPENROUTER_MODEL`, default `google/gemini-2.5-flash`) dan OpenRouter Embeddings (`OPENROUTER_EMBEDDING_MODEL`, default `openai/text-embedding-3-small`) dengan fallback otomatis ke Gemini SDK.
- Menambahkan intent **`CREATE_PRODUCT`** di `src/services/ai/actionDraftService.ts`:
  - Mendukung perintah natural maupun slash command (`tambah barang ...`, `/add produk ...`, `buat menu baru ...`) untuk menghasilkan *Action Draft* produk (`POST /api/v1/products`) dengan konfirmasi manual admin.
- Menambahkan skrip seeding basis pengetahuan AI (`prisma/seed-ai.ts` / `npm run prisma:seed-ai`) berisi dokumen SOP & FAQ SOJU bebas PII serta reindexing otomatis seluruh produk aktif & konten CMS.

### 3. Template Email Branded ("Buku Kita / SOJU FnB")
- Memperbarui `src/services/emailService.ts` dengan template HTML responsif berbasis tabel + inline CSS untuk:
  - Email **Lupa Password** (Admin & Customer)
  - Email **Verifikasi Akun**
  - Email **Undangan Akun Admin**
- Mempertahankan standar keamanan *anti-account enumeration* pada endpoint lupa password dan mekanisme pengiriman Gmail SMTP / Resend / console fallback.

### 4. CI/CD & Konfigurasi Environment
- Memperbarui `.github/workflows/ci-cd.yml` agar pipeline CI/CD (Prisma validate, TypeScript build, Vitest 212 tests, Hybrid RAG golden eval, dan Docker GHCR build) berjalan otomatis pada branch `feat/**`, `main`, dan `BeSojuV3`.
- Memperbarui `.env.example` dengan variabel placeholder untuk Midtrans Snap dan OpenRouter AI (tanpa menyertakan secret).
- Menambahkan log startup `[Midtrans]` dan `[AI]` di `src/index.ts`.

---

## Verifikasi
- `npm run build` (`tsc`): **0 errors**
- `npm test` (Vitest): **17/17 test files, 212/212 tests passed**
- `npm run test:rag`: **18/18 golden RAG evaluation cases passed**
