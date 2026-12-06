-- Tahap 4: CRM 360°, Komplain Pelanggan & Broadcast Kampanye Nyata (Brevo Email + Push)

-- 1. Extend Pelanggan with CRM notes, tags, birthday, and unsubscribe token
ALTER TABLE `pelanggan`
  ADD COLUMN `catatan_crm` TEXT NULL,
  ADD COLUMN `tags` JSON NULL,
  ADD COLUMN `tanggal_lahir` DATE NULL,
  ADD COLUMN `unsubscribe_token` VARCHAR(64) NULL;

CREATE UNIQUE INDEX `pelanggan_unsubscribe_token_key` ON `pelanggan`(`unsubscribe_token`);

-- 2. Extend KampanyePelanggan enums and broadcast metadata
ALTER TABLE `kampanye_pelanggan`
  MODIFY COLUMN `segmen` ENUM(
    'SEMUA_BERIZIN',
    'BELUM_PERNAH_MEMESAN',
    'TIDAK_MEMESAN_LAGI',
    'PELANGGAN_SETIA',
    'LANGGANAN_RUTIN',
    'BY_TAG'
  ) NOT NULL,
  MODIFY COLUMN `status` ENUM(
    'DRAF',
    'MENGIRIM',
    'TERKIRIM',
    'SEBAGIAN_GAGAL',
    'GAGAL'
  ) NOT NULL DEFAULT 'DRAF',
  ADD COLUMN `channel` ENUM('EMAIL', 'PUSH', 'EMAIL_DAN_PUSH') NOT NULL DEFAULT 'EMAIL',
  ADD COLUMN `filter_tag` VARCHAR(50) NULL,
  ADD COLUMN `dikirim_pada` DATETIME(0) NULL,
  ADD COLUMN `total_target` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `total_terkirim` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `total_gagal` INTEGER NOT NULL DEFAULT 0;

-- 3. Create LogPengirimanKampanye
CREATE TABLE `log_pengiriman_kampanye` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `kampanye_id` INTEGER NOT NULL,
  `pelanggan_id` INTEGER NOT NULL,
  `channel` ENUM('EMAIL', 'PUSH', 'EMAIL_DAN_PUSH') NOT NULL,
  `status` VARCHAR(20) NOT NULL,
  `message_id` VARCHAR(160) NULL,
  `error_pesan` TEXT NULL,
  `dikirim_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

  INDEX `log_pengiriman_kampanye_kampanye_id_status_idx`(`kampanye_id`, `status`),
  INDEX `log_pengiriman_kampanye_pelanggan_id_idx`(`pelanggan_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `log_pengiriman_kampanye`
  ADD CONSTRAINT `log_pengiriman_kampanye_kampanye_id_fkey`
    FOREIGN KEY (`kampanye_id`) REFERENCES `kampanye_pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `log_pengiriman_kampanye_pelanggan_id_fkey`
    FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Create KomplainPelanggan
CREATE TABLE `komplain_pelanggan` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `kode` VARCHAR(30) NOT NULL,
  `pelanggan_id` INTEGER NOT NULL,
  `pesanan_id` INTEGER NULL,
  `judul` VARCHAR(150) NOT NULL,
  `deskripsi` TEXT NOT NULL,
  `status` ENUM('BARU', 'DIPROSES', 'SELESAI') NOT NULL DEFAULT 'BARU',
  `tanggapan_admin` TEXT NULL,
  `ditangani_oleh` INTEGER NULL,
  `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
  `diubah_pada` DATETIME(0) NOT NULL,
  `diselesaikan_pada` DATETIME(0) NULL,

  UNIQUE INDEX `komplain_pelanggan_kode_key`(`kode`),
  INDEX `komplain_pelanggan_status_dibuat_pada_idx`(`status`, `dibuat_pada`),
  INDEX `komplain_pelanggan_pelanggan_id_dibuat_pada_idx`(`pelanggan_id`, `dibuat_pada`),
  INDEX `komplain_pelanggan_pesanan_id_idx`(`pesanan_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `komplain_pelanggan`
  ADD CONSTRAINT `komplain_pelanggan_pelanggan_id_fkey`
    FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT `komplain_pelanggan_pesanan_id_fkey`
    FOREIGN KEY (`pesanan_id`) REFERENCES `pesanan_pelanggan`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT `komplain_pelanggan_ditangani_oleh_fkey`
    FOREIGN KEY (`ditangani_oleh`) REFERENCES `pengguna`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
