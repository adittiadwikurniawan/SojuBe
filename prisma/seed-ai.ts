import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { reindexAll } from '../src/services/ai/ingestionService';

dotenv.config({ override: true });

const prisma = new PrismaClient();

const SEED_DOCUMENTS = [
  {
    sourceType: 'FAQ' as const,
    sourceRef: 'seed:profil-soju',
    roleScope: 'ALL_ADMIN' as const,
    title: 'Profil dan Layanan Buku Dapur SOJU',
    content: [
      'SOJU (Buku Dapur SOJU) adalah platform manajemen usaha Food and Beverage (FnB) terpadu yang mencakup etalase pemesanan pelanggan, pembayaran digital otomatis melalui Midtrans Snap, pencatatan transaksi kas harian, pendataan operasional, dan asisten Soju AI.',
      'Peran pengguna di ekosistem SOJU terdiri dari tiga tingkat: Pelanggan (Customer / Tamu) yang dapat menjelajah katalog menu unggulan, memilih varian produk, dan melakukan checkout digital; Admin yang bertugas memproses pesanan pelanggan, mencatat transaksi kas, dan mengelola pendataan operasional; serta Super Admin yang memiliki akses penuh terhadap katalog produk CMS, basis pengetahuan Soju AI, dan kontrol akun.',
      'Pelanggan dapat langsung melihat etalase menu tanpa harus login terlebih dahulu, dan baru diminta masuk atau mendaftar saat ingin menyelesaikan pesanan atau melihat riwayat transaksi pribadi.',
    ].join('\n\n'),
  },
  {
    sourceType: 'SOP' as const,
    sourceRef: 'seed:sop-operasional',
    roleScope: 'ALL_ADMIN' as const,
    title: 'SOP Operasional Dapur, Pesanan, dan Pencatatan Kas SOJU',
    content: [
      'SOP Penerimaan dan Pemrosesan Pesanan SOJU:',
      '1. Pesanan baru dari pelanggan masuk ke menu Pesanan dengan status awal Menunggu Konfirmasi.',
      '2. Admin wajib memeriksa status pembayaran Midtrans sebelum mulai memasak atau menyiapkan pesanan. Pesanan dengan status pembayaran Lunas (Settlement) dapat langsung diproses.',
      '3. Admin menekan tombol Proses Pesanan untuk mengubah status menjadi Diproses saat dapur mulai menyiapkan item dan varian sesuai catatan pelanggan.',
      '4. Jika diperlukan koordinasi pengiriman atau konfirmasi detail alamat, Admin dapat menggunakan tombol Konfirmasi WA yang tersedia pada kartu pesanan.',
      '5. Setelah pesanan selesai disiapkan dan diserahkan atau dikirim ke pelanggan, Admin menekan tombol Tandai Selesai agar status berubah menjadi Selesai.',
      '6. Seluruh pemasukan, pengeluaran, dan catatan operasional harian direkap melalui menu Rekap Data (Master, Per Jenis, dan Pendataan) agar laporan arus kas harian selalu akurat dan transparan.',
    ].join('\n\n'),
  },
  {
    sourceType: 'FAQ' as const,
    sourceRef: 'seed:faq-pembayaran',
    roleScope: 'ALL_ADMIN' as const,
    title: 'FAQ Pembayaran Midtrans Snap dan Struk Digital SOJU',
    content: [
      'Semua transaksi pemesanan di SOJU menggunakan pembayaran non-tunai melalui Midtrans Snap dan tidak melayani pembayaran tunai di tempat (COD).',
      'Metode pembayaran yang didukung melalui Midtrans Snap meliputi QRIS, Virtual Account Bank (BCA, BNI, BRI, Mandiri, Permata), GoPay, dan dompet digital lain yang aktif pada halaman checkout.',
      'Setelah pembayaran berhasil diverifikasi otomatis oleh webhook Midtrans, status pembayaran berubah menjadi Lunas secara real-time dan pelanggan dapat melihat Struk Digital langsung dari halaman Riwayat Pesanan.',
      'Apabila tautan pembayaran tidak diselesaikan hingga melewati batas waktu, status pembayaran akan berubah menjadi Kedaluwarsa dan pelanggan perlu membuat pesanan baru dari keranjang.',
    ].join('\n\n'),
  },
];

async function main() {
  for (const doc of SEED_DOCUMENTS) {
    const existing = await prisma.aiDocument.findFirst({
      where: {
        sourceType: doc.sourceType,
        sourceRef: doc.sourceRef,
      },
    });

    if (existing) {
      await prisma.aiDocument.update({
        where: { id: existing.id },
        data: {
          title: doc.title,
          content: doc.content,
          roleScope: doc.roleScope,
          aktif: true,
        },
      });
    } else {
      await prisma.aiDocument.create({
        data: {
          title: doc.title,
          sourceType: doc.sourceType,
          sourceRef: doc.sourceRef,
          roleScope: doc.roleScope,
          content: doc.content,
          aktif: true,
        },
      });
    }
  }

  console.log(`[seed-ai] ${SEED_DOCUMENTS.length} dokumen dasar SOP/FAQ disiapkan. Memulai reindexAll()...`);
  const summary = await reindexAll();
  console.log('[seed-ai] Reindex selesai:', JSON.stringify(summary));
}

main()
  .catch((error) => {
    console.error('[seed-ai] Gagal melakukan seeding/embedding Soju AI:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
