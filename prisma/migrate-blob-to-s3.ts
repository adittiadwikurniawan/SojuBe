import 'dotenv/config';
import prisma from '../src/utils/database';
import { isS3Configured, uploadProductImage } from '../src/services/storageService';

/**
 * Memindahkan seluruh foto produk lama yang masih tersimpan di kolom BLOB MySQL (`gambar_data`)
 * ke Supabase S3 / S3-compatible object storage, lalu mengosongkan `gambar_data` dan `gambar_mime`
 * agar database & dump SQL bersih dari byte biner mentah.
 */
async function main() {
  if (!isS3Configured()) {
    console.error(
      '[migrate-blob-to-s3] S3 belum dikonfigurasi di .env (S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY).'
    );
    process.exit(1);
  }

  const legacyRows = await prisma.produk.findMany({
    where: { gambarData: { not: null } },
    select: {
      id: true,
      kode: true,
      namaBarang: true,
      gambarData: true,
      gambarMime: true,
      gambarUrl: true,
    },
  });

  if (legacyRows.length === 0) {
    console.log('[migrate-blob-to-s3] Tidak ada baris produk dengan gambar_data BLOB. Database sudah bersih.');
    return;
  }

  console.log(`[migrate-blob-to-s3] Ditemukan ${legacyRows.length} produk dengan gambar_data BLOB...`);
  let migrated = 0;
  let clearedOnly = 0;

  for (const row of legacyRows) {
    if (row.gambarUrl && /^https?:\/\//i.test(row.gambarUrl)) {
      await prisma.produk.update({
        where: { id: row.id },
        data: { gambarData: null, gambarMime: null, gambar: row.gambarUrl },
      });
      clearedOnly += 1;
      console.log(`  - #${row.id} (${row.namaBarang}): sudah punya gambarUrl S3, BLOB dibersihkan.`);
      continue;
    }

    const mime = (row.gambarMime || 'image/png').trim().toLowerCase();
    const buffer = Buffer.from(row.gambarData!);
    const uploaded = await uploadProductImage({
      productId: row.id,
      data: buffer,
      mime,
    });

    await prisma.produk.update({
      where: { id: row.id },
      data: {
        gambarUrl: uploaded.url,
        gambar: uploaded.url,
        gambarData: null,
        gambarMime: null,
      },
    });
    migrated += 1;
    console.log(`  - #${row.id} (${row.namaBarang}): dipindahkan ke S3 -> ${uploaded.url}`);
  }

  console.log(
    `[migrate-blob-to-s3] Selesai: ${migrated} diunggah ke S3, ${clearedOnly} dibersihkan BLOB duplikatnya.`
  );
}

main()
  .catch((err) => {
    console.error('[migrate-blob-to-s3] Gagal:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
