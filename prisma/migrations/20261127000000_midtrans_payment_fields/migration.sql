-- Migration: Add Midtrans Snap payment fields to pesanan_pelanggan (additive & backward-compatible)
ALTER TABLE `pesanan_pelanggan`
  ADD COLUMN IF NOT EXISTS `payment_status` ENUM('PENDING', 'PAID', 'EXPIRED', 'FAILED') NOT NULL DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS `payment_method` VARCHAR(40) NULL,
  ADD COLUMN IF NOT EXISTS `midtrans_order_id` VARCHAR(100) NULL,
  ADD COLUMN IF NOT EXISTS `snap_token` VARCHAR(255) NULL,
  ADD COLUMN IF NOT EXISTS `snap_redirect_url` TEXT NULL,
  ADD COLUMN IF NOT EXISTS `payment_expired_at` DATETIME(0) NULL,
  ADD COLUMN IF NOT EXISTS `paid_at` DATETIME(0) NULL;

CREATE UNIQUE INDEX IF NOT EXISTS `pesanan_pelanggan_midtrans_order_id_key`
  ON `pesanan_pelanggan` (`midtrans_order_id`);
