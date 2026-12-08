import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusPembayaran, StatusPesananPelanggan } from '@prisma/client';
import app from '../src/index';
import prisma from '../src/utils/database';
import {
  assertMidtransKeyMatchesEnvironment,
  computeMidtransSignature,
  createSnapTransaction,
  fetchMidtransTransactionStatus,
  getMidtransCallbackFinishUrl,
  getMidtransSnapEndpoint,
  getMidtransStatusEndpoint,
  mapMidtransStatus,
  MidtransServiceError,
  verifyMidtransSignature,
} from '../src/services/midtransService';

describe('Midtrans Snap Service & Webhook SHA-512', () => {
  const TEST_SERVER_KEY = 'SB-Mid-server-unit-test-key-12345';
  const originalServerKey = process.env.MIDTRANS_SERVER_KEY;
  const originalMockMode = process.env.MIDTRANS_MOCK_MODE;

  beforeEach(() => {
    process.env.MIDTRANS_SERVER_KEY = TEST_SERVER_KEY;
    process.env.MIDTRANS_MOCK_MODE = 'true';
  });

  afterEach(() => {
    process.env.MIDTRANS_SERVER_KEY = originalServerKey;
    process.env.MIDTRANS_MOCK_MODE = originalMockMode;
    vi.restoreAllMocks();
  });

  describe('midtransService unit logic', () => {
    it('verifies valid SHA-512 signature and rejects tampered gross_amount or key', () => {
      const sig = computeMidtransSignature({
        orderId: 'PSN-1001',
        statusCode: '200',
        grossAmount: '86000.00',
        serverKey: TEST_SERVER_KEY,
      });

      expect(
        verifyMidtransSignature({
          orderId: 'PSN-1001',
          statusCode: '200',
          grossAmount: '86000.00',
          signatureKey: sig,
        })
      ).toBe(true);

      expect(
        verifyMidtransSignature({
          orderId: 'PSN-1001',
          statusCode: '200',
          grossAmount: '1000.00', // tampered
          signatureKey: sig,
        })
      ).toBe(false);

      expect(
        verifyMidtransSignature({
          orderId: 'PSN-1001',
          statusCode: '200',
          grossAmount: '86000.00',
          signatureKey: 'invalid-signature',
        })
      ).toBe(false);
    });

    it('maps Midtrans transaction_status & fraud_status accurately', () => {
      expect(mapMidtransStatus('settlement')).toBe(StatusPembayaran.PAID);
      expect(mapMidtransStatus('capture', 'accept')).toBe(StatusPembayaran.PAID);
      expect(mapMidtransStatus('capture', 'challenge')).toBe(StatusPembayaran.PENDING);
      expect(mapMidtransStatus('pending')).toBe(StatusPembayaran.PENDING);
      expect(mapMidtransStatus('expire')).toBe(StatusPembayaran.EXPIRED);
      expect(mapMidtransStatus('cancel')).toBe(StatusPembayaran.FAILED);
      expect(mapMidtransStatus('deny')).toBe(StatusPembayaran.FAILED);
      expect(mapMidtransStatus('unknown_event')).toBeNull();
    });

    it('creates mock Snap transaction in mock mode and rejects non-positive amount', async () => {
      const snap = await createSnapTransaction({
        orderId: 'PSN-MOCK-001',
        grossAmount: 68000,
        customer: { firstName: 'Nadia', email: 'nadia@example.com', phone: '081234567890' },
        items: [{ id: '1', name: 'Dimsum', price: 34000, quantity: 2 }],
      });

      expect(snap.mock).toBe(true);
      expect(snap.token).toMatch(/^mock-snap-/);
      expect(snap.redirectUrl).toContain('app.sandbox.midtrans.com/snap/v2/vtweb/');
      expect(snap.expiredAt.getTime()).toBeGreaterThan(Date.now());

      await expect(
        createSnapTransaction({
          orderId: 'PSN-BAD',
          grossAmount: 0,
          customer: { firstName: 'Nadia', email: 'nadia@example.com', phone: '081234567890' },
          items: [],
        })
      ).rejects.toBeInstanceOf(MidtransServiceError);
    });

    it('switches Snap & Status endpoints for production and guards against sandbox/production key mismatch', () => {
      const prevProd = process.env.MIDTRANS_IS_PRODUCTION;
      try {
        process.env.MIDTRANS_IS_PRODUCTION = 'false';
        expect(getMidtransSnapEndpoint()).toBe('https://app.sandbox.midtrans.com/snap/v1/transactions');
        expect(getMidtransStatusEndpoint('PSN-99')).toBe('https://api.sandbox.midtrans.com/v2/PSN-99/status');
        expect(() => assertMidtransKeyMatchesEnvironment('SB-Mid-server-abc')).not.toThrow();
        expect(() => assertMidtransKeyMatchesEnvironment('Mid-server-prod-abc')).toThrow(MidtransServiceError);

        process.env.MIDTRANS_IS_PRODUCTION = 'true';
        expect(getMidtransSnapEndpoint()).toBe('https://app.midtrans.com/snap/v1/transactions');
        expect(getMidtransStatusEndpoint('PSN-99')).toBe('https://api.midtrans.com/v2/PSN-99/status');
        expect(() => assertMidtransKeyMatchesEnvironment('Mid-server-prod-abc')).not.toThrow();
        expect(() => assertMidtransKeyMatchesEnvironment('SB-Mid-server-abc')).toThrow(MidtransServiceError);
      } finally {
        if (prevProd === undefined) delete process.env.MIDTRANS_IS_PRODUCTION;
        else process.env.MIDTRANS_IS_PRODUCTION = prevProd;
      }
    });

    it('never auto-settles in mock mode and routes web callbackFinishUrl to dedicated payment verification page', async () => {
      const status = await fetchMidtransTransactionStatus('PSN-MOCK-PENDING');
      expect(status.transactionStatus).toBe('pending');
      expect(mapMidtransStatus(status.transactionStatus, status.fraudStatus)).toBe(
        StatusPembayaran.PENDING
      );

      const prevWebUrl = process.env.WEB_APP_URL;
      const prevFinishUrl = process.env.MIDTRANS_FINISH_URL;
      try {
        delete process.env.MIDTRANS_FINISH_URL;
        process.env.WEB_APP_URL = 'https://soju-web.vercel.app';
        expect(getMidtransCallbackFinishUrl('PSN-123')).toBe(
          'https://soju-web.vercel.app/customer/pembayaran/PSN-123'
        );
      } finally {
        if (prevWebUrl === undefined) delete process.env.WEB_APP_URL;
        else process.env.WEB_APP_URL = prevWebUrl;
        if (prevFinishUrl === undefined) delete process.env.MIDTRANS_FINISH_URL;
        else process.env.MIDTRANS_FINISH_URL = prevFinishUrl;
      }
    });
  });

  describe('POST /api/webhooks/midtrans', () => {
    it('returns 400 when required payload fields are missing', async () => {
      const res = await request(app).post('/api/webhooks/midtrans').send({ order_id: 'PSN-1' });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('returns 403 when SHA-512 signature_key is invalid', async () => {
      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-1001',
        status_code: '200',
        gross_amount: '86000.00',
        signature_key: 'deadbeef',
        transaction_status: 'settlement',
        payment_type: 'qris',
      });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
    });

    it('returns 404 when order_id does not exist in database', async () => {
      vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce(null);
      const sig = computeMidtransSignature({
        orderId: 'PSN-MISSING',
        statusCode: '200',
        grossAmount: '50000.00',
        serverKey: TEST_SERVER_KEY,
      });

      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-MISSING',
        status_code: '200',
        gross_amount: '50000.00',
        signature_key: sig,
        transaction_status: 'settlement',
        payment_type: 'qris',
      });
      expect(res.status).toBe(404);
    });

    it('skips duplicate processing idempotently if order is already PAID', async () => {
      vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
        id: 10,
        kode: 'PSN-PAID-1',
        paymentStatus: StatusPembayaran.PAID,
        status: StatusPesananPelanggan.DIPROSES,
      } as never);
      const txSpy = vi.spyOn(prisma, '$transaction');

      const sig = computeMidtransSignature({
        orderId: 'PSN-PAID-1',
        statusCode: '200',
        grossAmount: '86000.00',
        serverKey: TEST_SERVER_KEY,
      });

      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-PAID-1',
        status_code: '200',
        gross_amount: '86000.00',
        signature_key: sig,
        transaction_status: 'settlement',
        payment_type: 'qris',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.alreadyProcessed).toBe(true);
      expect(txSpy).not.toHaveBeenCalled();
    });

    it('processes valid settlement webhook: marks PAID while keeping status MENUNGGU_KONFIRMASI and records transaksi + log_audit', async () => {
      vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
        id: 21,
        kode: 'PSN-LIVE-21',
        namaPenerima: 'Nadia Putri',
        total: 86000,
        paymentStatus: StatusPembayaran.PENDING,
        status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
        paidAt: null,
      } as never);

      const updateOrderMock = vi.fn().mockResolvedValue({
        id: 21,
        kode: 'PSN-LIVE-21',
        paymentStatus: StatusPembayaran.PAID,
        status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
        paymentMethod: 'qris',
      });
      const createTxMock = vi.fn().mockResolvedValue({ id: 99, kode: 'DO1MT-123456' });
      const createAuditMock = vi.fn().mockResolvedValue({ id: 500 });

      vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: any) =>
        fn({
          pesananPelanggan: { update: updateOrderMock },
          jenisTransaksi: {
            findFirst: vi.fn().mockResolvedValue({
              id: 1,
              kode: 'DO1',
              namaTransaksi: 'Pendapatan Frozen',
              unitBisnis: 'Frozen Food',
            }),
          },
          pengguna: {
            findFirst: vi.fn().mockResolvedValue({ id: 1, peran: 'SUPER_ADMIN' }),
          },
          transaksi: { create: createTxMock },
          logAudit: { create: createAuditMock },
        })
      );

      const sig = computeMidtransSignature({
        orderId: 'PSN-LIVE-21',
        statusCode: '200',
        grossAmount: '86000.00',
        serverKey: TEST_SERVER_KEY,
      });

      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-LIVE-21',
        status_code: '200',
        gross_amount: '86000.00',
        signature_key: sig,
        transaction_status: 'settlement',
        payment_type: 'qris',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.paymentStatus).toBe(StatusPembayaran.PAID);
      expect(res.body.data.status).toBe(StatusPesananPelanggan.MENUNGGU_KONFIRMASI);
      expect(updateOrderMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            paymentStatus: StatusPembayaran.PAID,
            status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
          }),
        })
      );
      expect(updateOrderMock).toHaveBeenCalledTimes(1);
      expect(createTxMock).toHaveBeenCalledTimes(1);
      expect(createAuditMock).toHaveBeenCalledTimes(1);
    });

    it('marks order EXPIRED & DIBATALKAN when Midtrans sends expire notification', async () => {
      vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
        id: 22,
        kode: 'PSN-EXP-22',
        namaPenerima: 'Budi',
        total: 34000,
        paymentStatus: StatusPembayaran.PENDING,
        status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
        paidAt: null,
      } as never);

      const updateOrderMock = vi.fn().mockResolvedValue({
        id: 22,
        kode: 'PSN-EXP-22',
        paymentStatus: StatusPembayaran.EXPIRED,
        status: StatusPesananPelanggan.DIBATALKAN,
        paymentMethod: 'bank_transfer',
      });

      vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: any) =>
        fn({
          pesananPelanggan: { update: updateOrderMock },
        })
      );

      const sig = computeMidtransSignature({
        orderId: 'PSN-EXP-22',
        statusCode: '202',
        grossAmount: '34000.00',
        serverKey: TEST_SERVER_KEY,
      });

      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-EXP-22',
        status_code: '202',
        gross_amount: '34000.00',
        signature_key: sig,
        transaction_status: 'expire',
        payment_type: 'bank_transfer',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.paymentStatus).toBe(StatusPembayaran.EXPIRED);
      expect(res.body.data.status).toBe(StatusPesananPelanggan.DIBATALKAN);
    });

    it('handles concurrent PAID settlement atomically without duplicate transaksi creation', async () => {
      vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
        id: 23,
        kode: 'PSN-RACE-23',
        namaPenerima: 'Sinta',
        total: 50000,
        paymentStatus: StatusPembayaran.PENDING,
        status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
        paidAt: null,
      } as never);

      const updateManyMock = vi.fn().mockResolvedValue({ count: 0 });
      const findUniqueMock = vi.fn().mockResolvedValue({
        id: 23,
        kode: 'PSN-RACE-23',
        paymentStatus: StatusPembayaran.PAID,
        status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
        paymentMethod: 'qris',
        paidAt: new Date(),
      });
      const createTxMock = vi.fn();

      vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (fn: any) =>
        fn({
          pesananPelanggan: { updateMany: updateManyMock, findUnique: findUniqueMock },
          transaksi: { create: createTxMock },
        })
      );

      const sig = computeMidtransSignature({
        orderId: 'PSN-RACE-23',
        statusCode: '200',
        grossAmount: '50000.00',
        serverKey: TEST_SERVER_KEY,
      });

      const res = await request(app).post('/api/webhooks/midtrans').send({
        order_id: 'PSN-RACE-23',
        status_code: '200',
        gross_amount: '50000.00',
        signature_key: sig,
        transaction_status: 'settlement',
        payment_type: 'qris',
      });

      expect(res.status).toBe(200);
      expect(res.body.data.alreadyProcessed).toBe(true);
      expect(updateManyMock).toHaveBeenCalledTimes(1);
      expect(createTxMock).not.toHaveBeenCalled();
    });
  });
});
