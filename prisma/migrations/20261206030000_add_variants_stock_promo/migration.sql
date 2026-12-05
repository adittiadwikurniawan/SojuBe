-- CreateTable: produk_varian (Tahap 3: Varian produk, harga minimum & stok freezer)
CREATE TABLE `produk_varian` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `produk_id` INTEGER NOT NULL,
    `nama_varian` VARCHAR(100) NOT NULL,
    `sku` VARCHAR(40) NULL,
    `harga` DECIMAL(15, 2) NOT NULL,
    `harga_minimum` DECIMAL(15, 2) NOT NULL,
    `stok` INTEGER NOT NULL DEFAULT 0,
    `stok_minimum` INTEGER NOT NULL DEFAULT 5,
    `berat_gram` INTEGER NULL,
    `expired_pada` DATETIME(0) NULL,
    `aktif` BOOLEAN NOT NULL DEFAULT true,
    `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `diubah_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0) ON UPDATE CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `produk_varian_sku_key`(`sku`),
    UNIQUE INDEX `produk_varian_produk_id_nama_varian_key`(`produk_id`, `nama_varian`),
    INDEX `produk_varian_produk_id_aktif_idx`(`produk_id`, `aktif`),
    INDEX `produk_varian_stok_stok_minimum_idx`(`stok`, `stok_minimum`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: aturan_harga (Tahap 3: Promo Publik, Flash Sale, Grosir, Diskon Member)
CREATE TABLE `aturan_harga` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `nama` VARCHAR(150) NOT NULL,
    `tipe` ENUM('PROMO_PUBLIK', 'FLASH_SALE', 'GROSIR', 'MEMBER') NOT NULL,
    `tipe_potongan` ENUM('NOMINAL', 'PERSEN') NOT NULL,
    `nilai` DECIMAL(15, 2) NOT NULL,
    `min_qty` INTEGER NOT NULL DEFAULT 1,
    `produk_id` INTEGER NULL,
    `produk_varian_id` INTEGER NULL,
    `berlaku_mulai` DATETIME(0) NOT NULL,
    `berlaku_sampai` DATETIME(0) NOT NULL,
    `kuota_total` INTEGER NULL,
    `terpakai` INTEGER NOT NULL DEFAULT 0,
    `limit_per_user` INTEGER NULL,
    `prioritas` INTEGER NOT NULL DEFAULT 10,
    `boleh_digabung` BOOLEAN NOT NULL DEFAULT false,
    `aktif` BOOLEAN NOT NULL DEFAULT true,
    `dibuat_oleh` INTEGER NULL,
    `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `diubah_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0) ON UPDATE CURRENT_TIMESTAMP(0),

    INDEX `aturan_harga_aktif_tipe_berlaku_mulai_berlaku_sampai_idx`(`aktif`, `tipe`, `berlaku_mulai`, `berlaku_sampai`),
    INDEX `aturan_harga_produk_id_idx`(`produk_id`),
    INDEX `aturan_harga_produk_varian_id_idx`(`produk_varian_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: voucher (Tahap 3: Voucher Toko Shopee-style)
CREATE TABLE `voucher` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `kode` VARCHAR(40) NOT NULL,
    `nama` VARCHAR(150) NOT NULL,
    `tipe_potongan` ENUM('NOMINAL', 'PERSEN') NOT NULL,
    `nilai` DECIMAL(15, 2) NOT NULL,
    `min_belanja` DECIMAL(15, 2) NOT NULL DEFAULT 0.00,
    `maks_potongan` DECIMAL(15, 2) NULL,
    `berlaku_mulai` DATETIME(0) NOT NULL,
    `berlaku_sampai` DATETIME(0) NOT NULL,
    `kuota_total` INTEGER NULL,
    `terpakai` INTEGER NOT NULL DEFAULT 0,
    `limit_per_user` INTEGER NOT NULL DEFAULT 1,
    `boleh_digabung` BOOLEAN NOT NULL DEFAULT false,
    `aktif` BOOLEAN NOT NULL DEFAULT true,
    `dibuat_oleh` INTEGER NULL,
    `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
    `diubah_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0) ON UPDATE CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `voucher_kode_key`(`kode`),
    INDEX `voucher_aktif_berlaku_mulai_berlaku_sampai_idx`(`aktif`, `berlaku_mulai`, `berlaku_sampai`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: voucher_pakai
CREATE TABLE `voucher_pakai` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `voucher_id` INTEGER NOT NULL,
    `pelanggan_id` INTEGER NOT NULL,
    `pesanan_id` INTEGER NULL,
    `potongan` DECIMAL(15, 2) NOT NULL,
    `dipakai_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    INDEX `voucher_pakai_voucher_id_pelanggan_id_idx`(`voucher_id`, `pelanggan_id`),
    INDEX `voucher_pakai_pesanan_id_idx`(`pesanan_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `produk_varian` ADD CONSTRAINT `produk_varian_produk_id_fkey` FOREIGN KEY (`produk_id`) REFERENCES `produk`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `aturan_harga` ADD CONSTRAINT `aturan_harga_produk_id_fkey` FOREIGN KEY (`produk_id`) REFERENCES `produk`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `aturan_harga` ADD CONSTRAINT `aturan_harga_produk_varian_id_fkey` FOREIGN KEY (`produk_varian_id`) REFERENCES `produk_varian`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `aturan_harga` ADD CONSTRAINT `aturan_harga_dibuat_oleh_fkey` FOREIGN KEY (`dibuat_oleh`) REFERENCES `pengguna`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `voucher` ADD CONSTRAINT `voucher_dibuat_oleh_fkey` FOREIGN KEY (`dibuat_oleh`) REFERENCES `pengguna`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `voucher_pakai` ADD CONSTRAINT `voucher_pakai_voucher_id_fkey` FOREIGN KEY (`voucher_id`) REFERENCES `voucher`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `voucher_pakai` ADD CONSTRAINT `voucher_pakai_pelanggan_id_fkey` FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `voucher_pakai` ADD CONSTRAINT `voucher_pakai_pesanan_id_fkey` FOREIGN KEY (`pesanan_id`) REFERENCES `pesanan_pelanggan`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
