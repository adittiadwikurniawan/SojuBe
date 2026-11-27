import { Router, Request, Response } from 'express';
import { AksiLog, Prisma, StatusPembayaran, StatusPesananPelanggan, SumberInput } from '@prisma/client';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';
import { mapMidtransStatus, verifyMidtransSignature } from '../services/midtransService';

const router = Router();

// POST /api/webhooks/midtrans
// Publik untuk callback server Midtrans — autentikasi wajib via signature SHA-512.
router.post('/', async (req: Request, res: Response, next) => {
  try {
    const orderId = typeof req.body?.order_id === 'string' ? req.body.order_id.trim() : '';
    const statusCode = typeof req.body?.status_code === 'string' ? req.body.status_code.trim() : String(req.body?.status_code ?? '').trim();
    const grossAmount = typeof req.body?.gross_amount === 'string' ? req.body.gross_amount.trim() : String(req.body?.gross_amount ?? '').trim();
    const signatureKey = typeof req.body?.signature_key === 'string' ? req.body.signature_key.trim() : '';
    const transactionStatus = typeof req.body?.transaction_status === 'string' ? req.body.transaction_status.trim() : '';
    const fraudStatus = typeof req.body?.fraud_status === 'string' ? req.body.fraud_status.trim() : undefined;
    const paymentType = typeof req.body?.payment_type === 'string' ? req.body.payment_type.trim().slice(0, 40) : 'midtrans';

    if (!orderId || !statusCode || !grossAmount || !signatureKey || !transactionStatus) {
      throw errorResponse('Payload notifikasi Midtrans tidak lengkap', 400);
    }

    const isSignatureValid = verifyMidtransSignature({
      orderId,
      statusCode,
      grossAmount,
      signatureKey,
    });

    if (!isSignatureValid) {
      throw errorResponse('Signature webhook Midtrans tidak valid', 403);
    }

    const mappedPaymentStatus = mapMidtransStatus(transactionStatus, fraudStatus);
    if (!mappedPaymentStatus) {
      res.status(200).json(
        successResponse({ ignored: true, transactionStatus }, 'Status Midtrans diabaikan')
      );
      return;
    }

    const order = await prisma.pesananPelanggan.findFirst({
      where: {
        OR: [{ midtransOrderId: orderId }, { kode: orderId }],
      },
    });

    if (!order) {
      throw errorResponse('Pesanan tidak ditemukan untuk order_id tersebut', 404);
    }

    // Idempotensi: jika pesanan sudah PAID, jangan duplikasi transaksi pemasukan.
    if (order.paymentStatus === StatusPembayaran.PAID) {
      res.status(200).json(
        successResponse(
          { orderId: order.kode, paymentStatus: order.paymentStatus, alreadyProcessed: true },
          'Notifikasi sudah diproses sebelumnya'
        )
      );
      return;
    }

    const now = new Date();
    const updatedOrder = await prisma.$transaction(async (tx) => {
      const nextOrderStatus: StatusPesananPelanggan =
        mappedPaymentStatus === StatusPembayaran.PAID &&
        order.status === StatusPesananPelanggan.MENUNGGU_KONFIRMASI
          ? StatusPesananPelanggan.DIPROSES
          : (mappedPaymentStatus === StatusPembayaran.EXPIRED ||
              mappedPaymentStatus === StatusPembayaran.FAILED) &&
            order.status === StatusPesananPelanggan.MENUNGGU_KONFIRMASI
          ? StatusPesananPelanggan.DIBATALKAN
          : order.status;

      const updated = await tx.pesananPelanggan.update({
        where: { id: order.id },
        data: {
          paymentStatus: mappedPaymentStatus,
          paymentMethod: paymentType,
          status: nextOrderStatus,
          paidAt: mappedPaymentStatus === StatusPembayaran.PAID ? now : order.paidAt,
        },
      });

      if (mappedPaymentStatus === StatusPembayaran.PAID) {
        const [jenisPemasukan, systemActor] = await Promise.all([
          tx.jenisTransaksi.findFirst({
            where: { aktif: true, arah: 'PEMASUKAN' },
            orderBy: [{ isBawaan: 'desc' }, { id: 'asc' }],
          }),
          tx.pengguna.findFirst({
            where: { aktif: true },
            orderBy: [{ peran: 'desc' }, { id: 'asc' }],
          }),
        ]);

        if (jenisPemasukan && systemActor) {
          const txKode = `${jenisPemasukan.kode}MT-${String(Date.now()).slice(-6)}`;
          const createdTx = await tx.transaksi.create({
            data: {
              kode: txKode,
              tanggal: now,
              unitBisnis: jenisPemasukan.unitBisnis || 'Storefront',
              jenisTransaksiId: jenisPemasukan.id,
              namaTransaksi: jenisPemasukan.namaTransaksi,
              detail: `Pembayaran Midtrans (${paymentType}) Pesanan #${order.kode} - ${order.namaPenerima}`,
              jenisKas: `Midtrans (${paymentType})`,
              nominal: order.total,
              sumberInput: SumberInput.MANUAL,
              dibuatOleh: systemActor.id,
              customData: {
                midtransOrderId: orderId,
                paymentType,
                pesananKode: order.kode,
              } as Prisma.InputJsonValue,
            },
          });

          await tx.logAudit.create({
            data: {
              penggunaId: systemActor.id,
              tabelTarget: 'transaksi',
              targetId: createdTx.id,
              aksi: AksiLog.TAMBAH,
              sumber: SumberInput.MANUAL,
              labelRecord: txKode,
              detail: `Webhook Midtrans settlement #${order.kode} (${paymentType})`,
              dataSebelum: JSON.stringify({ paymentStatus: order.paymentStatus, status: order.status }),
              dataSesudah: JSON.stringify({ paymentStatus: StatusPembayaran.PAID, status: nextOrderStatus, paymentMethod: paymentType }),
            },
          });
        }
      }

      return updated;
    });

    res.status(200).json(
      successResponse(
        {
          orderId: updatedOrder.kode,
          paymentStatus: updatedOrder.paymentStatus,
          status: updatedOrder.status,
          paymentMethod: updatedOrder.paymentMethod,
        },
        'Notifikasi Midtrans berhasil diproses'
      )
    );
  } catch (error) {
    next(error);
  }
});

export default router;
