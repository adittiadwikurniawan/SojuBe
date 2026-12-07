-- SOJU FnB v3.1 Stabilization & Cleanup Schema Migration
-- 1. Drop unused KomplainPelanggan table
DROP TABLE IF EXISTS `komplain_pelanggan`;

-- 2. Remove unused Pelanggan.tanggal_lahir
ALTER TABLE `pelanggan` DROP COLUMN `tanggal_lahir`;

-- 3. Remove unused AturanHarga.limit_per_user & MEMBER promo type
DELETE FROM `aturan_harga` WHERE `tipe` = 'MEMBER';
ALTER TABLE `aturan_harga`
  DROP COLUMN `limit_per_user`,
  MODIFY `tipe` ENUM('PROMO_PUBLIK', 'FLASH_SALE', 'GROSIR') NOT NULL;

-- 4. Remove unused ProdukVarian stock/sku/weight/expiry fields (status now uses aktif = Tersedia/Habis)
DROP INDEX `produk_varian_stok_stok_minimum_idx` ON `produk_varian`;
DROP INDEX `produk_varian_sku_key` ON `produk_varian`;
ALTER TABLE `produk_varian`
  DROP COLUMN `sku`,
  DROP COLUMN `stok`,
  DROP COLUMN `stok_minimum`,
  DROP COLUMN `berat_gram`,
  DROP COLUMN `expired_pada`;

-- 5. Simplify SegmenKampanyePelanggan to 3-pill CRM & add WHATSAPP channel
ALTER TABLE `kampanye_pelanggan`
  MODIFY `segmen` ENUM('SEMUA_BERIZIN', 'BELUM_PERNAH_MEMESAN', 'TIDAK_MEMESAN_LAGI', 'PELANGGAN_SETIA', 'LANGGANAN_RUTIN', 'BY_TAG', 'PELANGGAN_AKTIF', 'PERLU_FOLLOW_UP') NOT NULL;

UPDATE `kampanye_pelanggan` SET `segmen` = 'PELANGGAN_AKTIF' WHERE `segmen` IN ('PELANGGAN_SETIA', 'LANGGANAN_RUTIN');
UPDATE `kampanye_pelanggan` SET `segmen` = 'PERLU_FOLLOW_UP' WHERE `segmen` IN ('BELUM_PERNAH_MEMESAN', 'TIDAK_MEMESAN_LAGI');
UPDATE `kampanye_pelanggan` SET `segmen` = 'SEMUA_BERIZIN' WHERE `segmen` = 'BY_TAG';

ALTER TABLE `kampanye_pelanggan`
  MODIFY `segmen` ENUM('SEMUA_BERIZIN', 'PELANGGAN_AKTIF', 'PERLU_FOLLOW_UP') NOT NULL,
  MODIFY `channel` ENUM('EMAIL', 'PUSH', 'EMAIL_DAN_PUSH', 'WHATSAPP') NOT NULL DEFAULT 'EMAIL';

ALTER TABLE `log_pengiriman_kampanye`
  MODIFY `channel` ENUM('EMAIL', 'PUSH', 'EMAIL_DAN_PUSH', 'WHATSAPP') NOT NULL;
