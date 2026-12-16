import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusPembayaran, StatusPesananPelanggan } from '@prisma/client';
import prisma from '../src/utils/database';
import {
  applyMidtransPaymentUpdate,
  createSnapTransaction,
  fetchMidtransTransactionStatus,
  getMidtransNotificationUrl,
  MidtransServiceError,
} from '../src/services/midtransService';

describe('Midtrans Hardening (Notification URL, 403, grossAmount, Voucher Rollback)', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.MIDTRANS_SERVER_KEY = 'SB-Mid-server-test-key-12345';
    process.env.MIDTRANS_MOCK_MODE = 'false';
    process.env.MIDTRANS_IS_PRODUCTION = 'false';
    delete process.env.MIDTRANS_NOTIFICATION_URL;
    delete process.env.PUBLIC_API_BASE_URL;
    delete process.env.RENDER_EXTERNAL_URL;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('resolves notification URL from MIDTRANS_NOTIFICATION_URL -> PUBLIC_API_BASE_URL -> RENDER_EXTERNAL_URL', () => {
    expect(getMidtransNotificationUrl()).toBe('');

    process.env.RENDER_EXTERNAL_URL = 'https://soju-api.onrender.com/';
    expect(getMidtransNotificationUrl()).toBe(
      'https://soju-api.onrender.com/api/webhooks/midtrans'
    );

    process.env.PUBLIC_API_BASE_URL = 'https://api.soju.id/api/v1/';
    expect(getMidtransNotificationUrl()).toBe(
      'https://api.soju.id/api/webhooks/midtrans'
    );

    process.env.MIDTRANS_NOTIFICATION_URL = 'https://custom.soju.id/hook/';
    expect(getMidtransNotificationUrl()).toBe('https://custom.soju.id/hook');
  });

  it('injects X-Override-Notification header into createSnapTransaction when notification URL is resolved', async () => {
    process.env.RENDER_EXTERNAL_URL = 'https://soju-api.onrender.com';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          token: 'snap-tok-123',
          redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/snap-tok-123',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const snap = await createSnapTransaction({
      orderId: 'PSN-HARDEN-1',
      grossAmount: 50000,
      customer: {
        firstName: 'Budi',
        email: 'budi@example.com',
        phone: '081234567890',
      },
      items: [{ id: '1', name: 'Dimsum', price: 50000, quantity: 1 }],
    });

    expect(snap.token).toBe('snap-tok-123');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const callInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = callInit?.headers as Record<string, string>;
    expect(headers['X-Override-Notification']).toBe(
      'https://soju-api.onrender.com/api/webhooks/midtrans'
    );
  });

  it('preserves HTTP 403 status on Midtrans Status API access denied', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Access denied' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(fetchMidtransTransactionStatus('PSN-403')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('rejects PAID update when Midtrans grossAmount mismatches order.total', async () => {
    vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
      id: 77,
      kode: 'PSN-MISMATCH',
      pelangganId: 10,
      namaPenerima: 'Budi',
      total: 85000,
      status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
      paymentStatus: StatusPembayaran.PENDING,
      paymentMethod: null,
      paidAt: null,
    } as any);

    await expect(
      applyMidtransPaymentUpdate({
        orderId: 'PSN-MISMATCH',
        transactionStatus: 'settlement',
        paymentType: 'qris',
        grossAmount: '1000.00',
      })
    ).rejects.toBeInstanceOf(MidtransServiceError);
  });

  it('rolls back voucher terpakai quota when PENDING order transitions to EXPIRED', async () => {
    vi.spyOn(prisma.pesananPelanggan, 'findFirst').mockResolvedValueOnce({
      id: 88,
      kode: 'PSN-EXPIRE-VOUCHER',
      pelangganId: 10,
      namaPenerima: 'Siti',
      total: 40000,
      status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
      paymentStatus: StatusPembayaran.PENDING,
      paymentMethod: null,
      paidAt: null,
    } as any);

    const voucherDeleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const voucherUpdateMany = vi.fn().mockResolvedValue({ count: 1 });

    vi.spyOn(prisma, '$transaction').mockImplementationOnce(async (cb: any) => {
      const tx = {
        pesananPelanggan: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findUnique: vi.fn(),
        },
        voucherPakai: {
          findMany: vi.fn().mockResolvedValue([{ id: 1, voucherId: 5 }]),
          deleteMany: voucherDeleteMany,
        },
        voucher: {
          updateMany: voucherUpdateMany,
        },
      };
      return cb(tx);
    });

    const result = await applyMidtransPaymentUpdate({
      orderId: 'PSN-EXPIRE-VOUCHER',
      transactionStatus: 'expire',
      paymentType: 'qris',
    });

    expect(result.paymentStatus).toBe(StatusPembayaran.EXPIRED);
    expect(result.status).toBe(StatusPesananPelanggan.DIBATALKAN);
    expect(voucherDeleteMany).toHaveBeenCalledWith({ where: { pesananId: 88 } });
    expect(voucherUpdateMany).toHaveBeenCalledWith({
      where: { id: 5, terpakai: { gte: 1 } },
      data: { terpakai: { decrement: 1 } },
    });
  });
});
