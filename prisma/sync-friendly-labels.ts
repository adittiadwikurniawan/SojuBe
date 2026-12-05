import { PrismaClient } from '@prisma/client';
import { KODE_JENIS_BAWAAN } from '../src/utils/jenisBawaan';

const prisma = new PrismaClient();

/**
 * Skrip migrasi label ramah owner & penonaktifan entri baru DO2 (Siap Saji).
 * Tidak menghapus data transaksi historis apa pun.
 */
async function main() {
  const updates = [
    {
      kode: KODE_JENIS_BAWAAN.PENDAPATAN_FROZEN,
      namaTransaksi: 'Penjualan Frozen Food',
      jenisAkun: 'Penjualan Frozen Food',
      aktif: true,
    },
    {
      kode: KODE_JENIS_BAWAAN.PENDAPATAN_SIAP_SAJI,
      namaTransaksi: 'Penjualan Siap Saji (Arsip)',
      jenisAkun: 'Arsip Siap Saji',
      aktif: false,
    },
    {
      kode: KODE_JENIS_BAWAAN.PEMBAYARAN_CICILAN_HUTANG,
      namaTransaksi: 'Cicilan & Utang Usaha',
      jenisAkun: 'Utang Usaha',
      aktif: true,
    },
  ];

  for (const item of updates) {
    const res = await prisma.jenisTransaksi.updateMany({
      where: { kode: item.kode },
      data: {
        namaTransaksi: item.namaTransaksi,
        jenisAkun: item.jenisAkun,
        aktif: item.aktif,
      },
    });
    console.log(`[v3-label-sync] ${item.kode} -> "${item.namaTransaksi}" (aktif=${item.aktif}), updated=${res.count}`);
  }
}

main()
  .catch((err) => {
    console.error('[v3-label-sync] gagal:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
