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
    title: 'Profil, Jam Operasional, dan Ekosistem Buku Dapur SOJU',
    content: [
      'SOJU (Buku Dapur SOJU) adalah platform manajemen usaha Food and Beverage (FnB) terpadu yang mencakup etalase pemesanan pelanggan (Web & Mobile), pembayaran digital otomatis melalui Midtrans Snap, pencatatan transaksi kas harian, pendataan operasional, manajemen pelanggan CRM, dan asisten Soju AI berbasis Google Gemini.',
      'Jam operasional layanan dapur dan pemesanan SOJU adalah setiap hari pukul 08.00 sampai 21.00 WIB. Pesanan yang masuk di atas jam tutup dapur akan dijadwalkan untuk diproses pada hari operasional berikutnya setelah konfirmasi admin.',
      'Peran pengguna di ekosistem SOJU terdiri dari tiga tingkat: Pelanggan (Customer / Tamu) yang dapat menjelajah katalog menu unggulan, memilih varian produk, dan melakukan checkout digital; Admin yang bertugas memproses pesanan pelanggan, mencatat transaksi kas, dan mengelola pendataan operasional; serta Super Admin yang memiliki akses penuh terhadap katalog produk CMS, kampanye CRM, akun pengelola, basis pengetahuan Soju AI, dan audit log.',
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
  {
    sourceType: 'MANUAL' as const,
    sourceRef: 'seed:panduan-asisten-ai',
    roleScope: 'ALL_ADMIN' as const,
    title: 'Panduan Pencatatan Cepat (/add) dan Tanya Data di Soju AI',
    content: [
      'Admin dan Super Admin dapat menggunakan Soju AI untuk dua fungsi utama: menanyakan laporan/pengetahuan operasional dan membuat draf pencatatan transaksi cepat.',
      'Untuk menanyakan data penjualan, omzet, atau pengeluaran, ketik langsung pertanyaan dengan tanggal atau rentang waktu, misalnya: "berapa penjualan di tanggal 28 november", "ringkasan penjualan dan pengeluaran 7 hari terakhir", atau "total pengeluaran bahan baku bulan ini".',
      'Untuk mencatat transaksi cepat tanpa membuka formulir manual, awali pesan dengan perintah /add, misalnya: "/add jual 3 bakso pedas 45rb" atau "/add beli gas elpiji 22000".',
      'Demi keamanan pembukuan (Human-in-the-Loop), setiap draf transaksi yang dibuat oleh Soju AI TIDAK langsung masuk ke database. Admin wajib memeriksa rincian item, nominal, dan kategori pada kartu draf lalu menekan tombol Simpan & Posting untuk mengonfirmasi secara manual.',
    ].join('\n\n'),
  },
  {
    sourceType: 'SOP' as const,
    sourceRef: 'seed:sop-pengemasan-retur',
    roleScope: 'ALL_ADMIN' as const,
    title: 'SOP Pengemasan Produk Frozen/FnB, Retur, dan Penanganan Komplain',
    content: [
      'SOP Pengemasan dan Kualitas Produk SOJU:',
      '1. Semua produk makanan siap saji dan frozen food SOJU wajib dicek tanggal produksi, keutuhan segel kemasan, dan kesesuaian varian sebelum diserahkan ke kurir atau pelanggan.',
      '2. Produk frozen food disarankan disimpan pada suhu freezer minimal -18 derajat Celsius dan dikirim dengan kemasan rapat untuk menjaga kualitas rasa.',
      '3. Apabila pelanggan melaporkan kekurangan item, salah varian, atau kemasan rusak saat diterima, Admin wajib meminta foto bukti kemasan dan nomor kode pesanan (format PSN-...) maksimal 1x24 jam setelah pesanan diterima.',
      '4. Jika kesalahan terbukti berasal dari pihak dapur atau pengemasan SOJU, Admin dapat mengajukan penggantian produk (resend) atau pengembalian dana (refund) dengan persetujuan Super Admin.',
      '5. Setiap kejadian komplain dan penggantian wajib dicatat pada log pengeluaran atau catatan operasional agar stok dan kas tetap seimbang.',
    ].join('\n\n'),
  },
  {
    sourceType: 'MANUAL' as const,
    sourceRef: 'seed:panduan-super-admin',
    roleScope: 'SUPER_ADMIN' as const,
    title: 'Panduan Khusus Super Admin: CMS Katalog, CRM, dan Pelatihan Soju AI',
    content: [
      'Super Admin memiliki kewenangan penuh atas tata kelola sistem SOJU:',
      '1. Katalog Produk & CMS: Super Admin dapat menambah/mengubah produk, menentukan Menu Unggulan beranda, dan mengunggah foto menu langsung ke Cloud Object Storage.',
      '2. Pelatihan Basis Pengetahuan Soju AI: Super Admin dapat mengunggah dokumen SOP/FAQ/Manual baru, menghapus dokumen lama, mengatur Persona & Instruksi Khusus AI, serta menjalankan Reindex Pengetahuan agar seluruh perubahan produk dan CMS terbaru tersinkron ke vektor Gemini.',
      '3. Manajemen Akun & Keamanan: Super Admin dapat menambah akun Admin/Super Admin, mereset kata sandi, menonaktifkan akun (dengan proteksi anti-self-disable dan proteksi Super Admin aktif terakhir), serta memantau seluruh aktivitas lewat Audit Log.',
      '4. Pelanggan & CRM: Super Admin dapat mengelola status akun pelanggan dan menyusun draf kampanye promosi bagi pelanggan yang memberikan izin promo.',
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

  console.log(`[seed-ai] ${SEED_DOCUMENTS.length} dokumen dasar SOP/FAQ/Manual SOJU disiapkan. Memulai reindexAll()...`);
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
