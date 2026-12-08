-- Remove legacy tables that are not represented in the current Prisma schema
-- or used by the application. This migration also removes the three legacy
-- transaction references that would otherwise prevent dropping their tables.
-- Back up the target database before applying this destructive migration.

-- Drop legacy foreign keys only when they still exist. This supports both
-- databases that still have the original schema and databases cleaned manually.
SET @legacy_fk_sql = IF(
  (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND CONSTRAINT_NAME = 'transaksi_pemasok_id_fkey') > 0,
  'ALTER TABLE `transaksi` DROP FOREIGN KEY `transaksi_pemasok_id_fkey`',
  'SELECT 1'
);
PREPARE legacy_fk_stmt FROM @legacy_fk_sql;
EXECUTE legacy_fk_stmt;
DEALLOCATE PREPARE legacy_fk_stmt;

SET @legacy_fk_sql = IF(
  (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND CONSTRAINT_NAME = 'transaksi_hutang_id_fkey') > 0,
  'ALTER TABLE `transaksi` DROP FOREIGN KEY `transaksi_hutang_id_fkey`',
  'SELECT 1'
);
PREPARE legacy_fk_stmt FROM @legacy_fk_sql;
EXECUTE legacy_fk_stmt;
DEALLOCATE PREPARE legacy_fk_stmt;

SET @legacy_fk_sql = IF(
  (SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS
   WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND CONSTRAINT_NAME = 'transaksi_pelanggan_id_fkey') > 0,
  'ALTER TABLE `transaksi` DROP FOREIGN KEY `transaksi_pelanggan_id_fkey`',
  'SELECT 1'
);
PREPARE legacy_fk_stmt FROM @legacy_fk_sql;
EXECUTE legacy_fk_stmt;
DEALLOCATE PREPARE legacy_fk_stmt;

-- Remove columns that only referenced the legacy tables. Check first because
-- some local databases may already have had these columns removed manually.
SET @legacy_column_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND COLUMN_NAME = 'pemasok_id') > 0,
  'ALTER TABLE `transaksi` DROP COLUMN `pemasok_id`',
  'SELECT 1'
);
PREPARE legacy_column_stmt FROM @legacy_column_sql;
EXECUTE legacy_column_stmt;
DEALLOCATE PREPARE legacy_column_stmt;

SET @legacy_column_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND COLUMN_NAME = 'hutang_id') > 0,
  'ALTER TABLE `transaksi` DROP COLUMN `hutang_id`',
  'SELECT 1'
);
PREPARE legacy_column_stmt FROM @legacy_column_sql;
EXECUTE legacy_column_stmt;
DEALLOCATE PREPARE legacy_column_stmt;

SET @legacy_column_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transaksi'
     AND COLUMN_NAME = 'pelanggan_id') > 0,
  'ALTER TABLE `transaksi` DROP COLUMN `pelanggan_id`',
  'SELECT 1'
);
PREPARE legacy_column_stmt FROM @legacy_column_sql;
EXECUTE legacy_column_stmt;
DEALLOCATE PREPARE legacy_column_stmt;

-- These tables are absent from the current schema and application code.
DROP TABLE IF EXISTS `data_pelanggan`, `data_pemasok`, `hutang`, `jenis_akun`;
