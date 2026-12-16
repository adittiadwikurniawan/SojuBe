# Changelog

Semua perubahan penting pada proyek **SOJU FnB Backend API** didokumentasikan di file ini.
Format mengacu pada [Keep a Changelog](https://keepachangelog.com/id-ID/1.0.0/) dan [Semantic Versioning](https://semver.org/).

## [3.5.0] - 2026-12-17

### Added
- **Midtrans Idempotency & Security:** Dukungan header `Idempotency-Key` pada endpoint checkout untuk mencegah pesanan ganda, verifikasi ketat `gross_amount` pada webhook/sync, serta rollback kuota voucher otomatis saat checkout gagal/dibatalkan.
- **Profil & Avatar R2:** Endpoint `POST /api/v1/auth/me/avatar` dan `DELETE /api/v1/auth/me/avatar` untuk unggah/hapus foto profil ke Cloudflare R2 serta penyimpanan nomor telepon pada tabel `pengguna`.
- **Audit Detail Aktor:** Log aktivitas terbaru pada dashboard kini menyertakan peran (`role`) dan detail perubahan aktor.

### Changed
- **Registrasi Customer Langsung Aktif:** Pendaftaran customer baru otomatis terverifikasi sehingga pengguna langsung masuk ke halaman utama tanpa tertahan verifikasi email; alur OTP email difokuskan untuk fitur lupa kata sandi.
- **Kebersihan Repo & Standar Rilis:** Penghapusan file internal sementara, untrack `.DS_Store`/`.postman`, pembaruan `README.md`, `CHANGELOG.md`, `RELEASE_NOTES.md`, dan `LICENSE`.

### Fixed
- **Midtrans Webhook URL Override:** Injeksi otomatis header `X-Override-Notification` agar callback webhook mengarah ke server backend aktif serta penanganan bersih status `401`/`403` dari Midtrans.

---

## [3.4.0] - 2026-12-12

### Added
- Penentuan status produk aktif secara default agar katalog sinkron di Web dan Mobile.

### Fixed
- Perhitungan diskon promo & voucher per-item pada `pricingEngineService` dan `customerPricingService`.
- Penyesuaian jendela waktu promo (`normalizeEffectivePromoWindow`) agar tidak meleset +7 jam karena perbedaan zona waktu server UTC vs WIB.
- Deteksi pelanggan aktif & pengiriman broadcast pada modul CRM (`customers` & `customer-campaigns`).

---

## [3.3.0] - 2026-12-08

### Added
- Migrasi media produk/CMS ke Cloudflare R2 (`S3`), manajemen voucher/banner, dan opsi pelunasan manual untuk antisipasi kendala Midtrans Sandbox.

---

## [3.2.0] - 2026-12-05

### Added
- Hero Carousel CMS + Flash Sale, penguatan konkurensi `sync-payment` Midtrans, metadata Web Push VAPID, serta skrip migrasi BLOB ke S3/R2.

---

## [3.0.0] - 2026-11-28

### Added
- Rilis awal arsitektur lengkap SOJU FnB Backend: Autentikasi JWT + HttpOnly Cookie, Katalog Produk & Varian, Checkout Midtrans Snap, CRM 360° & Broadcast Brevo/WA, Notifikasi SSE + Web Push, Analitik & Ekspor Excel, serta Asisten AI Hybrid RAG 3 jalur dengan konfirmasi draf manual (*Zero Auto-Commit*).
