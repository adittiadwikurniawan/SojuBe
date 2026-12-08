import { Router, Response } from 'express';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';
import { notifyCustomer } from '../services/notificationService';
import { syncPendingMidtransOrders } from '../services/midtransPollerService';

const STATUS_NOTIF_COPY: Record<string, { judul: string; pesan: (kode: string) => string }> = {
  MENUNGGU_KONFIRMASI: {
    judul: 'Menunggu Konfirmasi',
    pesan: (kode) => `Pesanan #${kode} menunggu konfirmasi dapur SOJU.`,
  },
  DIPROSES: {
    judul: 'Pesanan Sedang Diproses',
    pesan: (kode) => `Pesanan #${kode} telah dikonfirmasi dan sedang disiapkan oleh dapur SOJU.`,
  },
  SELESAI: {
    judul: 'Pesanan Selesai',
    pesan: (kode) => `Pesanan #${kode} telah selesai. Terima kasih telah berbelanja di SOJU!`,
  },
  DIBATALKAN: {
    judul: 'Pesanan Dibatalkan',
    pesan: (kode) => `Pesanan #${kode} dibatalkan. Hubungi admin SOJU jika memerlukan bantuan.`,
  },
};

const router = Router();
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

router.get('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const shouldSync = req.query.sync === '1' || req.query.sync === 'true';
    const validStatuses = ['MENUNGGU_KONFIRMASI', 'DIPROSES', 'SELESAI', 'DIBATALKAN'];
    if (status && !validStatuses.includes(status)) throw errorResponse('Status pesanan tidak valid');

    if (shouldSync) {
      await syncPendingMidtransOrders({ limit: 10, timeoutMs: 2500 }).catch(() => {});
    }

    const pesanan = await prisma.pesananPelanggan.findMany({
      where: status ? { status: status as any } : undefined,
      include: { pelanggan: { select: { id: true, nama: true, email: true, noTelepon: true } }, item: true },
      orderBy: { dibuatPada: 'desc' },
      take: 200,
    });
    res.json(successResponse(pesanan));
  } catch (error) { next(error); }
});

router.patch('/:id/status', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    const status = req.body?.status;
    const validStatuses = ['MENUNGGU_KONFIRMASI', 'DIPROSES', 'SELESAI', 'DIBATALKAN'];
    if (!Number.isInteger(id) || id < 1 || !validStatuses.includes(status)) throw errorResponse('ID atau status pesanan tidak valid');
    const exists = await prisma.pesananPelanggan.findUnique({
      where: { id },
      select: { id: true, paymentStatus: true, status: true },
    });
    if (!exists) throw errorResponse('Pesanan tidak ditemukan', 404);
    if (status === 'SELESAI' && exists.paymentStatus !== 'PAID') {
      throw errorResponse(
        'Pesanan belum lunas dibayar. Tunggu pembayaran terverifikasi lunas sebelum menandai selesai.',
        409
      );
    }
    const updated = await prisma.pesananPelanggan.update({
      where: { id },
      data: { status },
      include: { pelanggan: { select: { id: true, nama: true, email: true, noTelepon: true } }, item: true },
    });

    if (updated.pelangganId) {
      const copy = STATUS_NOTIF_COPY[status] ?? {
        judul: 'Status Pesanan Diperbarui',
        pesan: (kode: string) => `Status pesanan #${kode} diperbarui menjadi ${status}.`,
      };
      void notifyCustomer(updated.pelangganId, {
        tipe: 'STATUS_PESANAN',
        judul: `${copy.judul} #${updated.kode}`,
        pesan: copy.pesan(updated.kode),
        actionUrl: `/dashboard-customer/pesanan?kode=${encodeURIComponent(updated.kode)}`,
        meta: { pesananId: updated.id, kode: updated.kode, status },
      });
    }

    res.json(successResponse(updated, 'Status pesanan diperbarui'));
  } catch (error) { next(error); }
});

export default router;
