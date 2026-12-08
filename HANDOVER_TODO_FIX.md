# Panduan Handover, Daftar Error & TODO Tim — Backend (`-1Backend-kakdea-FnB`)

Dokumen ini merangkum status terbaru branch `main` (hasil stabilisasi **SOJU FnB v3.1**) serta daftar **error/bug nyata yang masih perlu diperbaiki** dan **fitur lanjutan** khusus untuk repositori **Backend**.

---

## Status Terakhir (SOJU FnB v3.2 — Production Ready)
- `npx prisma validate` & `npx prisma migrate deploy` (`20261207030000_stabilize_cleanup_schema`): **OK**
- `npm run prisma:migrate-s3`: **OK (0 baris legacy BLOB tersisa — semua foto di Supabase S3)**
- `npm run build`: **0 error**
- `npm test`: **25/25 suite, 262/262 test PASS**
- `npm run test:rag`: **1/1 suite, 18/18 test PASS**
- Sudah tersedia:
  - Pemisahan sesi Admin vs Pelanggan (`soju_admin_access` vs `soju_customer_access`), rate limiter gagal login, validasi sandi kuat, dan `POST /api/v1/auth/unified-forgot-password`.
  - Background poller Midtrans 15 detik (`src/services/midtransPollerService.ts`), parameter `?sync=1`, per-order mutex & atomic conditional claim di `applyMidtransPaymentUpdate`, guard `409 Conflict` larangan status `SELESAI` sebelum `PAID`.
  - AI RAG anti-halusinasi 3 lapis, kanal Broadcast WhatsApp (`/api/v1/customer-campaigns/:id/whatsapp-queue`), payload Web Push lengkap dengan `meta` (`pesananId`, `kode`), serta endpoint `POST /api/v1/notifications/test-push` & `POST /api/customer/notifications/test-push`.

---

## 1. Status Perbaikan Bug Prioritas Tinggi

### `[BUG-BE-1]` ✅ SELESAI — Endpoint `POST /api/customer/pesanan/:id/sync-payment` Anti-500 & Concurrency Safe
- **Perbaikan yang diterapkan:**
  1. `src/services/midtransService.ts`: Menambahkan mutex per-order (`inFlightOrderUpdates`), klaim atomik bersyarat (`updateMany` where `paymentStatus != PAID`), dan penanganan idempoten `P2002` saat membuat `transaksi`.
  2. `src/routes/customer.ts`: Mendukung flag `silent`, menangani error non-404 `MidtransServiceError` secara ramah tanpa crash 500, serta membaca ulang status pesanan bila terjadi race (mengembalikan 200 bila sudah `PAID`).
  3. `tests/midtrans-webhook.test.ts`: Menambahkan unit test concurrency atomic claim.

### `[BUG-BE-2]` ✅ SELESAI — Payload Web Push Menyertakan `meta` (`pesananId`, `kode`)
- **Perbaikan yang diterapkan:**
  - `src/services/notificationService.ts`: `dispatchWebPush` meneruskan `meta` (`pesananId`, `kode`, dll.) dari `notifyStaffUser` dan `notifyCustomer` ke payload JSON Web Push sehingga Service Worker Web bisa memasang tombol aksi cepat.

---

## 2. Catatan Sinkronisasi dengan Repo Mobile & Web

### `[SYNC-BE-1]` Endpoint Komplain Sudah Dihapus di Backend
- Route `src/routes/complaintsAdmin.ts` (`/api/v1/complaints`) dan tabel komplain di Prisma **sudah dihapus** pada migrasi `20261207030000_stabilize_cleanup_schema`.
- **Perhatian tim Mobile:** Mobile (`sojuFe`) masih memiliki tab Komplain yang memanggil `/api/v1/complaints` (akan menghasilkan `404`). Jangan membuat ulang endpoint ini — hapus sisa UI Komplain di repo Mobile (lihat `HANDOVER_TODO_FIX.md` di repo `sojuFe`).

### `[SYNC-BE-2]` Tolakan Token Lintas Peran (`401: Token customer tidak dapat digunakan untuk admin`)
- Middleware `src/middleware/auth.ts` (baris 25–27) secara sengaja menolak JWT bertipe `customer` yang masuk ke endpoint `/api/v1/*`.
- Ini **bukan bug Backend** — error yang muncul di layar Notifikasi Mobile berasal dari bug routing/state peran di Flutter (`sojuFe`, lihat `[BUG-MOB-1]`).

---

## 3. Fitur Lanjutan / Backlog Backend (Opsional)

1. **`[TODO-BE-1]` Push Background Mobile via Firebase Cloud Messaging (FCM):**
   - Saat ini tabel `PushSubscription` hanya menyimpan langganan Web Push (`endpoint`, `p256dh`, `auth`).
   - Jika ingin notifikasi tetap masuk ke HP Android/iOS saat aplikasi Flutter ditutup total, tambahkan kolom/tabel device token FCM + integrasi `firebase-admin` di `src/services/notificationService.ts`.
2. **`[TODO-BE-2]` Endpoint Preferensi Notifikasi Pengguna:**
   - Saat ini layar preferensi notifikasi di Mobile masih mock lokal. Tambahkan endpoint `GET/PATCH` preferensi notifikasi agar pengguna bisa memilih jenis notifikasi yang ingin diterima.

---

## 4. Checklist Jalankan di Mesin Tim
1. Pastikan file `.env` lokal sudah terisi (jangan pernah commit `.env`): `DATABASE_URL`, `JWT_SECRET`, `MIDTRANS_SERVER_KEY`, `MIDTRANS_CLIENT_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
2. Jalankan migrasi terbaru sebelum menyalakan server:
   ```bash
   npx prisma generate
   npx prisma migrate deploy
   ```
3. Jalankan server:
   ```bash
   npm run dev
   ```
   *(Jika memakai mode produksi `npm start`, wajib jalankan `npm run build` lalu restart proses server).*
