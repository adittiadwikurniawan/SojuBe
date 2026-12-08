-- Persist refresh-token sessions for separate admin and customer authentication.
CREATE TABLE `refresh_session` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `token_hash` VARCHAR(64) NOT NULL,
  `target_type` ENUM('ADMIN', 'CUSTOMER') NOT NULL,
  `pengguna_id` INTEGER NULL,
  `pelanggan_id` INTEGER NULL,
  `user_agent` VARCHAR(255) NULL,
  `ip_address` VARCHAR(64) NULL,
  `expires_at` DATETIME(0) NOT NULL,
  `revoked_at` DATETIME(0) NULL,
  `created_at` DATETIME(0) NOT NULL DEFAULT CURRENT_TIMESTAMP(0),
  UNIQUE INDEX `refresh_session_token_hash_key` (`token_hash`),
  INDEX `refresh_session_target_type_expires_at_idx` (`target_type`, `expires_at`),
  INDEX `refresh_session_pengguna_id_revoked_at_idx` (`pengguna_id`, `revoked_at`),
  INDEX `refresh_session_pelanggan_id_revoked_at_idx` (`pelanggan_id`, `revoked_at`),
  PRIMARY KEY (`id`),
  CONSTRAINT `refresh_session_pengguna_id_fkey`
    FOREIGN KEY (`pengguna_id`) REFERENCES `pengguna` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `refresh_session_pelanggan_id_fkey`
    FOREIGN KEY (`pelanggan_id`) REFERENCES `pelanggan` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
