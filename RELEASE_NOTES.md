# Release Notes — SOJU FnB Backend `v3.5.0`

**Tanggal Rilis:** 17 Desember 2026  
**Target Produksi:** `https://1backend-kakdea-fnb.onrender.com`

---

## Ringkasan Rilis

Rilis `v3.5.0` berfokus pada **stabilitas pembayaran Midtrans Sandbox**, **kelancaran alur registrasi customer**, **dukungan penuh endpoint profil & avatar Cloudflare R2**, serta **sinkronisasi promo/CRM** untuk mendukung Web Frontend (`Vercel`) dan Mobile App (`Flutter APK Release`).

---

## Fitur & Peningkatan Utama

1. **Hardening Pembayaran Midtrans:**
   - Dukungan `Idempotency-Key` pada checkout untuk mencegah duplikasi transaksi akibat klik ganda atau koneksi tidak stabil.
   - Validasi nominal `gross_amount` pada sinkronisasi dan webhook Midtrans.
   - Rollback kuota voucher otomatis jika pembuatan transaksi gagal atau dibatalkan.
   - Injeksi header `X-Override-Notification` otomatis ke Midtrans Snap.
2. **Endpoint Profil & Avatar Cloudflare R2:**
   - Menambahkan `POST /api/v1/auth/me/avatar` dan `DELETE /api/v1/auth/me/avatar`.
3. **Registrasi Customer Tanpa Hambatan:**
   - Akun customer baru langsung berstatus aktif setelah mendaftar dan dapat langsung mengakses katalog serta checkout.
4. **Detail Aktor pada Log Aktivitas:**
   - Aktivitas dashboard kini menampilkan peran (`Admin` / `Super Admin`) dan rincian aksi audit/stok.

---

## Perbaikan Bug Kritis

- Memperbaiki perbedaan zona waktu UTC vs WIB (+7 jam) pada jadwal mulai/selesai promo agar promo baru langsung tampil di katalog.
- Memperbaiki perhitungan diskon promo per-item dan voucher spesifik menu.
- Memperbaiki deteksi pelanggan aktif pada modul CRM 360° dan broadcast kampanye.
- Penanganan respons `401`/`403` Midtrans saat verifikasi status pembayaran.

---

## Catatan Migrasi Database

- Pastikan migrasi `20261214000000_add_pengguna_profile_fields` sudah diterapkan pada MySQL produksi (`npm run db:bootstrap:prod`).

---

## Verifikasi Kualitas

- `npx tsc --noEmit`: **0 error**
- `npm test` (Vitest): **26/26 file test, 271/271 test kasus lulus**
