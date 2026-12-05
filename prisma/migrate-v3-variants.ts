import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * Migrasi idempoten Produk.varian (string koma) -> tabel produk_varian (Tahap 3).
 * Aman dijalankan berkali-kali tanpa menimpa varian atau stok yang sudah ada.
 */
async function main() {
  const products = await prisma.produk.findMany({
    include: { varianList: true },
    orderBy: { id: 'asc' },
  });

  let created = 0;
  for (const product of products) {
    if (product.varianList.length > 0) continue;

    const rawParts = (product.varian || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const names = rawParts.length > 0 ? [...new Set(rawParts)] : ['Reguler'];
    const harga = Number(product.hargaDefault) || 0;
    // Default harga minimum 80% dari harga jual (bisa diatur ulang oleh Super Admin)
    const hargaMinimum = Math.max(0, Math.round(harga * 0.8));

    for (const namaVarian of names) {
      await prisma.produkVarian.upsert({
        where: {
          produkId_namaVarian: {
            produkId: product.id,
            namaVarian,
          },
        },
        update: {},
        create: {
          produkId: product.id,
          namaVarian,
          harga,
          hargaMinimum,
          stok: 20,
          stokMinimum: 5,
          aktif: product.aktif,
        },
      });
      created += 1;
    }
  }

  console.log(`[v3-variants-sync] Produk diperiksa=${products.length}, varian baru dibuat=${created}`);
}

main()
  .catch((err) => {
    console.error('[v3-variants-sync] gagal:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
