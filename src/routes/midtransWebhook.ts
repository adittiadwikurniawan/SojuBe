import { Router, Request, Response } from 'express';
import { errorResponse, successResponse } from '../utils/response';
import {
  applyMidtransPaymentUpdate,
  MidtransServiceError,
  verifyMidtransSignature,
} from '../services/midtransService';

const router = Router();

// POST /api/webhooks/midtrans
// Publik untuk callback server Midtrans — autentikasi wajib via signature SHA-512.
router.post('/', async (req: Request, res: Response, next) => {
  try {
    const orderId = typeof req.body?.order_id === 'string' ? req.body.order_id.trim() : '';
    const statusCode =
      typeof req.body?.status_code === 'string'
        ? req.body.status_code.trim()
        : String(req.body?.status_code ?? '').trim();
    const grossAmount =
      typeof req.body?.gross_amount === 'string'
        ? req.body.gross_amount.trim()
        : String(req.body?.gross_amount ?? '').trim();
    const signatureKey =
      typeof req.body?.signature_key === 'string' ? req.body.signature_key.trim() : '';
    const transactionStatus =
      typeof req.body?.transaction_status === 'string'
        ? req.body.transaction_status.trim()
        : '';
    const fraudStatus =
      typeof req.body?.fraud_status === 'string' ? req.body.fraud_status.trim() : undefined;
    const paymentType =
      typeof req.body?.payment_type === 'string'
        ? req.body.payment_type.trim().slice(0, 40)
        : 'midtrans';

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

    const result = await applyMidtransPaymentUpdate({
      orderId,
      transactionStatus,
      fraudStatus,
      paymentType,
      grossAmount,
      sourceLabel: 'Webhook Midtrans',
    });

    if (result.ignored) {
      res.status(200).json(
        successResponse({ ignored: true, transactionStatus }, 'Status Midtrans diabaikan')
      );
      return;
    }

    if (result.alreadyProcessed) {
      res.status(200).json(
        successResponse(
          {
            orderId: result.orderId,
            paymentStatus: result.paymentStatus,
            alreadyProcessed: true,
          },
          'Notifikasi sudah diproses sebelumnya'
        )
      );
      return;
    }

    res.status(200).json(
      successResponse(
        {
          orderId: result.orderId,
          paymentStatus: result.paymentStatus,
          status: result.status,
          paymentMethod: result.paymentMethod,
        },
        'Notifikasi Midtrans berhasil diproses'
      )
    );
  } catch (error) {
    if (error instanceof MidtransServiceError) {
      next(errorResponse(error.message, error.status));
      return;
    }
    next(error);
  }
});

export default router;
