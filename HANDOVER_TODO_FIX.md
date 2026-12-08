# Panduan Handover, Daftar Error & TODO Tim — Backend (`-1Backend-kakdea-FnB`)

Dokumen ini merangkum status terbaru branch `main` (hasil stabilisasi **SOJU FnB v3.1**) serta daftar **error/bug nyata yang masih perlu diperbaiki** dan **fitur lanjutan** khusus untuk repositori **Backend**.

---

## Status Terakhir Sebelum Handover
- `npx prisma validate` & `npx prisma migrate deploy` (`20261207030000_stabilize_cleanup_schema`): **OK**
- `npm run build`: **0 error**
- `npm test`: **25/25 suite, 261/261 test PASS**
- Sudah tersedia:
  - Pemisahan sesi Admin vs Pelanggan (`soju_admin_access` vs `soju_customer_access`), rate limiter gagal login, validasi sandi kuat.
  - Background poller Midtrans 15 detik (`src/services/midtransPollerService.ts`), parameter `?sync=1`, dan guard `409 Conflict` larangan status `SELESAI` sebelum `PAID`.
  - AI RAG anti-halusinasi 3 lapis, kanal Broadcast WhatsApp (`/api/v1/customer-campaigns/:id/whatsapp-queue`), serta endpoint `POST /api/v1/notifications/test-push` & `POST /api/customer/notifications/test-push`.

---

## 1. Error / Bug Nyata yang Perlu Diperbaiki (Prioritas Tinggi)

### `[BUG-BE-1]` Endpoint `POST /api/customer/pesanan/:id/sync-payment` Mengembalikan HTTP 500
- **Lokasi:**
  - `src/routes/customer.ts` (baris 530–612)
  - `src/services/midtransService.ts` (`fetchMidtransTransactionStatus`, `applyMidtransPaymentUpdate`)
- **Gejala:**
  - Di halaman pembayaran Web (`PSN-1796711007030-924520`), saat pelanggan klik **"Saya Sudah Bayar · Cek Status"** atau saat sinkronisasi status berjalan, server membalas HTTP 500 sehingga UI menampilkan *"Kendala pembayaran — Terjadi gangguan pada server kami."*
- **Penyebab & Langkah Perbaikan:**
  1. Cek log error terminal Backend saat `POST /api/customer/pesanan/:id/sync-payment` dipanggil.
  2. Di `src/routes/customer.ts` baris 569–581, hanya `MidtransServiceError` dengan `status === 404` yang ditangani secara halus; error lain dari Midtrans API (mis. 401 karena `MIDTRANS_SERVER_KEY` salah/kadaluwarsa, timeout, atau 400/412 dari Midtrans Sandbox) langsung dilempar ke `mapServiceError(error)` menjadi 500. Tangani error Midtrans secara spesifik dan kembalikan pesan yang jelas tanpa crash 500.
  3. Periksa kemungkinan race condition di `applyMidtransPaymentUpdate()` saat `sync-payment` dari pelanggan berjalan bersamaan dengan background poller `src/services/midtransPollerService.ts` (mis. duplikat update status/transaksi kas otomatis). Pastikan proses update bersifat idempoten dan aman terhadap concurrency.

### `[BUG-BE-2]` Payload Web Push Belum Menyertakan `meta` (`pesananId`, `kode`) untuk Aksi Cepat
- **Lokasi:**
  - `src/services/notificationService.ts` (`dispatchWebPush`, baris 148–217; `notifyStaffUser`, baris 219–254)
- **Gejala:**
  - Saat ini Web Push hanya mengirim `{ title, body, url, tipe }`, belum mengirim `meta` (`pesananId`, `kode`) sehingga Service Worker Web belum bisa memasang tombol aksi **"Konfirmasi / Proses Pesanan"** langsung dari popup notifikasi OS.
- **Langkah Perbaikan:**
  1. Teruskan field `meta` (minimal `pesananId` dan `kode`) ke `pushPayload` di `dispatchWebPush`.
  2. Pastikan `notifyAllStaff` untuk event `PESANAN_BARU` dan `PEMBAYARAN_LUNAS` selalu mengisi `meta: { pesananId, kode }` secara konsisten.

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
