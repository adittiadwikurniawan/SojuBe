-- CreateTable: notifikasi
CREATE TABLE `notifikasi` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `target_type` ENUM('ADMIN', 'CUSTOMER') NOT NULL,
    `pengguna_id` INTEGER NULL,
    `pelanggan_id` INTEGER NULL,
    `tipe` VARCHAR(40) NOT NULL,
    `judul` VARCHAR(160) NOT NULL,
    `pesan` TEXT NOT NULL,
    `action_url` VARCHAR(255) NULL,
    `meta` JSON NULL,
    `dibaca_pada` DATETIME(0) NULL,
    `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    INDEX `notifikasi_target_type_pengguna_id_dibaca_pada_dibuat_pada_idx`(`target_type`, `pengguna_id`, `dibaca_pada`, `dibuat_pada`),
    INDEX `notifikasi_target_type_pelanggan_id_dibaca_pada_dibuat_pada_idx`(`target_type`, `pelanggan_id`, `dibaca_pada`, `dibuat_pada`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable: push_subscription
CREATE TABLE `push_subscription` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `target_type` ENUM('ADMIN', 'CUSTOMER') NOT NULL,
    `pengguna_id` INTEGER NULL,
    `pelanggan_id` INTEGER NULL,
    `platform` VARCHAR(20) NOT NULL DEFAULT 'web',
    `endpoint` VARCHAR(500) NULL,
    `p256dh` VARCHAR(255) NULL,
    `auth` VARCHAR(255) NULL,
    `fcm_token` VARCHAR(255) NULL,
    `user_agent` VARCHAR(255) NULL,
    `dibuat_pada` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),

    UNIQUE INDEX `push_subscription_fcm_token_key`(`fcm_token`),
    INDEX `push_subscription_target_type_pengguna_id_idx`(`target_type`, `pengguna_id`),
    INDEX `push_subscription_target_type_pelanggan_id_idx`(`target_type`, `pelanggan_id`),
    INDEX `push_subscription_endpoint_idx`(`endpoint`(191)),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `notifikasi` ADD CONSTRAINT `notifikasi_pengguna_id_fkey` FOREIGN KEY (`pengguna_id`) REFERENCES `pengguna`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifikasi` ADD CONSTRAINT `notifikasi_pelanggan_id_fkey` FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `push_subscription` ADD CONSTRAINT `push_subscription_pengguna_id_fkey` FOREIGN KEY (`pengguna_id`) REFERENCES `pengguna`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `push_subscription` ADD CONSTRAINT `push_subscription_pelanggan_id_fkey` FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
