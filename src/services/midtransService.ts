import crypto from 'crypto';
import {
  AksiLog,
  Prisma,
  StatusPembayaran,
  StatusPesananPelanggan,
  SumberInput,
} from '@prisma/client';
import prisma from '../utils/database';
import { generateReadableTransactionCode } from '../utils/transactionCode';
import { notifyAllStaff, notifyCustomer } from './notificationService';

const MIDTRANS_SANDBOX_SNAP_URL = 'https://app.sandbox.midtrans.com/snap/v1/transactions';
const MIDTRANS_PRODUCTION_SNAP_URL = 'https://app.midtrans.com/snap/v1/transactions';
const MIDTRANS_SANDBOX_API_BASE = 'https://api.sandbox.midtrans.com';
const MIDTRANS_PRODUCTION_API_BASE = 'https://api.midtrans.com';
const DEFAULT_EXPIRY_MINUTES = 15;
const REQUEST_TIMEOUT_MS = 10_000;

export class MidtransServiceError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = 'MidtransServiceError';
    this.status = status;
  }
}

export interface SnapItemDetail {
  id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface CreateSnapTransactionParams {
  orderId: string;
  grossAmount: number;
  customer: {
    firstName: string;
    email: string;
    phone: string;
  };
  items: SnapItemDetail[];
  expiryMinutes?: number;
  enabledPayments?: string[];
  callbackFinishUrl?: string;
}

export interface SnapTransactionResult {
  token: string;
  redirectUrl: string;
  expiredAt: Date;
  mock: boolean;
}

export interface MidtransRemoteStatus {
  orderId: string;
  statusCode: string;
  transactionStatus: string;
  fraudStatus?: string;
  paymentType: string;
  grossAmount: string;
}

export const getMidtransServerKey = (): string =>
  (process.env.MIDTRANS_SERVER_KEY || '').trim();

export const getMidtransClientKey = (): string =>
  (process.env.MIDTRANS_CLIENT_KEY || '').trim();

export const isMidtransProduction = (): boolean =>
  process.env.MIDTRANS_IS_PRODUCTION === 'true';

export const isMidtransMockMode = (): boolean =>
  process.env.MIDTRANS_MOCK_MODE === 'true' || !getMidtransServerKey();

export const getMidtransSnapEndpoint = (): string =>
  isMidtransProduction() ? MIDTRANS_PRODUCTION_SNAP_URL : MIDTRANS_SANDBOX_SNAP_URL;

export const getMidtransApiBaseUrl = (): string =>
  isMidtransProduction() ? MIDTRANS_PRODUCTION_API_BASE : MIDTRANS_SANDBOX_API_BASE;

export const getMidtransStatusEndpoint = (orderId: string): string =>
  `${getMidtransApiBaseUrl()}/v2/${encodeURIComponent(orderId)}/status`;

export const getMidtransEnabledPayments = (): string[] | undefined => {
  const raw = (process.env.MIDTRANS_ENABLED_PAYMENTS || '').trim();
  if (!raw) return undefined;
  const list = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : undefined;
};

export const getMidtransCallbackFinishUrl = (orderCode?: string): string | undefined => {
  const explicit = (process.env.MIDTRANS_FINISH_URL || '').trim();
  if (explicit) return explicit;
  const webAppUrl = (process.env.WEB_APP_URL || '').trim().replace(/\/+$/, '');
  if (!webAppUrl || !/^https?:\/\//i.test(webAppUrl)) return undefined;
  if (orderCode && orderCode.trim()) {
    return `${webAppUrl}/customer/pembayaran/${encodeURIComponent(orderCode.trim())}`;
  }
  return `${webAppUrl}/dashboard-customer/pesanan`;
};

export const getMidtransMobileCallbackFinishUrl = (): string | undefined => {
  const explicit = (process.env.MIDTRANS_MOBILE_FINISH_URL || '').trim();
  if (explicit) return explicit;
  const webAppUrl = (process.env.WEB_APP_URL || '').trim().replace(/\/+$/, '');
  if (!webAppUrl || !/^https?:\/\//i.test(webAppUrl)) return undefined;
  return `${webAppUrl}/payment/return`;
};

export const assertMidtransKeyMatchesEnvironment = (serverKey = getMidtransServerKey()): void => {
  const trimmed = serverKey.trim();
  if (!trimmed) return;
  const isProd = isMidtransProduction();
  const isSandboxKey = trimmed.startsWith('SB-');

  if (isProd && isSandboxKey) {
    throw new MidtransServiceError(
      'Konfigurasi Midtrans tidak cocok: MIDTRANS_IS_PRODUCTION=true tetapi MIDTRANS_SERVER_KEY masih menggunakan Sandbox Key (SB-...). Ganti dengan Production Server Key (Mid-server-...) dari Midtrans Dashboard Production.',
      500
    );
  }
  if (!isProd && trimmed.startsWith('Mid-server-')) {
    throw new MidtransServiceError(
      'Konfigurasi Midtrans tidak cocok: MIDTRANS_IS_PRODUCTION=false tetapi MIDTRANS_SERVER_KEY adalah Production Key (Mid-server-...). Ubah MIDTRANS_IS_PRODUCTION=true atau gunakan Sandbox Key (SB-Mid-server-...).',
      500
    );
  }
};

export const computeMidtransSignature = (params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  serverKey: string;
}): string => {
  const payload = `${params.orderId}${params.statusCode}${params.grossAmount}${params.serverKey}`;
  return crypto.createHash('sha512').update(payload).digest('hex');
};

export const verifyMidtransSignature = (params: {
  orderId: string;
  statusCode: string;
  grossAmount: string;
  signatureKey: string;
  serverKeyOverride?: string;
}): boolean => {
  const serverKey = (params.serverKeyOverride ?? getMidtransServerKey()).trim();
  if (!serverKey) return false;
  if (!params.orderId || !params.statusCode || !params.grossAmount || !params.signatureKey) {
    return false;
  }

  const expectedHex = computeMidtransSignature({
    orderId: params.orderId,
    statusCode: params.statusCode,
    grossAmount: params.grossAmount,
    serverKey,
  });

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const actualBuf = Buffer.from(params.signatureKey.trim().toLowerCase(), 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
};

export const mapMidtransStatus = (
  transactionStatus: string,
  fraudStatus?: string
): StatusPembayaran | null => {
  const status = (transactionStatus || '').trim().toLowerCase();
  const fraud = (fraudStatus || '').trim().toLowerCase();

  if (status === 'settlement') return StatusPembayaran.PAID;
  if (status === 'capture') {
    return fraud === 'challenge' ? StatusPembayaran.PENDING : StatusPembayaran.PAID;
  }
  if (status === 'pending') return StatusPembayaran.PENDING;
  if (status === 'expire') return StatusPembayaran.EXPIRED;
  if (status === 'cancel' || status === 'deny' || status === 'failure') {
    return StatusPembayaran.FAILED;
  }
  return null;
};

export const getMidtransNotificationUrl = (): string => {
  const explicit = (process.env.MIDTRANS_NOTIFICATION_URL || '').trim();
  if (explicit && /^https:\/\//i.test(explicit)) {
    return explicit.replace(/\/+$/, '');
  }
  const baseCandidate = (
    process.env.PUBLIC_API_BASE_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    ''
  ).trim();
  if (baseCandidate && /^https:\/\//i.test(baseCandidate)) {
    const cleanOrigin = baseCandidate
      .replace(/\/+$/, '')
      .replace(/\/api\/v1$/i, '');
    return `${cleanOrigin}/api/webhooks/midtrans`;
  }
  return '';
};

export const createSnapTransaction = async (
  params: CreateSnapTransactionParams
): Promise<SnapTransactionResult> => {
  const grossAmount = Math.round(Number(params.grossAmount));
  if (!params.orderId || !Number.isFinite(grossAmount) || grossAmount <= 0) {
    throw new MidtransServiceError('Data nominal atau ID pesanan Midtrans tidak valid', 400);
  }

  const expiryMinutes = params.expiryMinutes ?? DEFAULT_EXPIRY_MINUTES;
  const expiredAt = new Date(Date.now() + expiryMinutes * 60 * 1000);

  if (isMidtransMockMode()) {
    const token = `mock-snap-${crypto.randomBytes(6).toString('hex')}`;
    return {
      token,
      redirectUrl: `https://app.sandbox.midtrans.com/snap/v2/vtweb/${token}`,
      expiredAt,
      mock: true,
    };
  }

  const serverKey = getMidtransServerKey();
  assertMidtransKeyMatchesEnvironment(serverKey);

  const authHeader = `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;
  const finishUrl = params.callbackFinishUrl?.trim() || getMidtransCallbackFinishUrl();
  const enabledPayments = params.enabledPayments ?? getMidtransEnabledPayments();
  const notificationOverrideUrl = getMidtransNotificationUrl();

  const body: Record<string, unknown> = {
    transaction_details: {
      order_id: params.orderId,
      gross_amount: grossAmount,
    },
    customer_details: {
      first_name: params.customer.firstName.slice(0, 50),
      email: params.customer.email,
      phone: params.customer.phone,
    },
    item_details: params.items.map((item) => ({
      id: item.id.slice(0, 50),
      name: item.name.slice(0, 50),
      price: Math.round(item.price),
      quantity: item.quantity,
    })),
    expiry: {
      unit: 'minute',
      duration: expiryMinutes,
    },
  };

  if (enabledPayments && enabledPayments.length > 0) {
    body.enabled_payments = enabledPayments;
  }

  if (finishUrl) {
    body.callbacks = {
      finish: finishUrl,
      error: finishUrl,
      pending: finishUrl,
    };
    body.gopay = {
      enable_callback: true,
      callback_url: finishUrl,
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Authorization: authHeader,
  };
  if (notificationOverrideUrl && /^https:\/\//i.test(notificationOverrideUrl)) {
    headers['X-Override-Notification'] = notificationOverrideUrl;
  }

  let response: Response;
  try {
    response = await fetch(getMidtransSnapEndpoint(), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: any) {
    throw new MidtransServiceError(
      `Gagal menghubungi Midtrans Snap API: ${error?.message || 'timeout/network error'}`,
      502
    );
  }

  const rawText = await response.text();
  let parsed: any = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok || !parsed?.token || !parsed?.redirect_url) {
    const detail =
      Array.isArray(parsed?.error_messages) && parsed.error_messages.length
        ? parsed.error_messages.join('; ')
        : parsed?.message || `HTTP ${response.status}`;
    throw new MidtransServiceError(`Midtrans menolak pembuatan transaksi: ${detail}`, 502);
  }

  return {
    token: String(parsed.token),
    redirectUrl: String(parsed.redirect_url),
    expiredAt,
    mock: false,
  };
};

export const fetchMidtransTransactionStatus = async (
  orderId: string
): Promise<MidtransRemoteStatus> => {
  const normalizedOrderId = orderId.trim();
  if (!normalizedOrderId) {
    throw new MidtransServiceError('Order ID Midtrans tidak valid', 400);
  }

  if (isMidtransMockMode()) {
    // Jangan pernah auto-settlement pada mode mock agar layar pembayaran selalu menunggu verifikasi nyata.
    return {
      orderId: normalizedOrderId,
      statusCode: '201',
      transactionStatus: 'pending',
      fraudStatus: 'accept',
      paymentType: 'midtrans_sandbox',
      grossAmount: '0.00',
    };
  }

  const serverKey = getMidtransServerKey();
  assertMidtransKeyMatchesEnvironment(serverKey);
  const authHeader = `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;

  let response: Response;
  try {
    response = await fetch(getMidtransStatusEndpoint(normalizedOrderId), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: authHeader,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: any) {
    throw new MidtransServiceError(
      `Gagal mengecek status pembayaran ke Midtrans: ${error?.message || 'timeout/network error'}`,
      502
    );
  }

  const rawText = await response.text();
  let parsed: any = null;
  try {
    parsed = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsed = null;
  }

  if (response.status === 404 || parsed?.status_code === '404') {
    throw new MidtransServiceError(
      'Transaksi belum dipilih metodenya di halaman Midtrans. Silakan buka link pembayaran Midtrans dan pilih QRIS/VA terlebih dahulu.',
      404
    );
  }

  if (response.status === 401 || response.status === 403) {
    const detail = parsed?.status_message || parsed?.error || `HTTP ${response.status}`;
    throw new MidtransServiceError(
      `Midtrans menolak akses cek status (${detail}). Periksa kesesuaian MIDTRANS_SERVER_KEY dengan akun Sandbox Midtrans dan pastikan Payment Notification URL mengarah ke /api/webhooks/midtrans.`,
      response.status
    );
  }

  if (!response.ok || !parsed?.transaction_status) {
    const detail = parsed?.status_message || `HTTP ${response.status}`;
    throw new MidtransServiceError(`Gagal membaca status Midtrans: ${detail}`, 502);
  }

  return {
    orderId: String(parsed.order_id || normalizedOrderId),
    statusCode: String(parsed.status_code || response.status),
    transactionStatus: String(parsed.transaction_status),
    fraudStatus: typeof parsed.fraud_status === 'string' ? parsed.fraud_status : undefined,
    paymentType:
      typeof parsed.payment_type === 'string' && parsed.payment_type.trim()
        ? parsed.payment_type.trim().slice(0, 40)
        : 'midtrans',
    grossAmount: String(parsed.gross_amount ?? ''),
  };
};

export interface ApplyMidtransPaymentResult {
  orderId: string;
  paymentStatus: StatusPembayaran;
  status: StatusPesananPelanggan;
  paymentMethod: string | null;
  paidAt: Date | null;
  alreadyProcessed: boolean;
  ignored: boolean;
}

const inFlightOrderUpdates = new Map<string, Promise<ApplyMidtransPaymentResult>>();

const applyMidtransPaymentUpdateInternal = async (params: {
  orderId: string;
  transactionStatus: string;
  fraudStatus?: string;
  paymentType?: string;
  grossAmount?: string | number;
  sourceLabel?: string;
}): Promise<ApplyMidtransPaymentResult> => {
  const mappedPaymentStatus = mapMidtransStatus(params.transactionStatus, params.fraudStatus);
  const paymentType =
    typeof params.paymentType === 'string' && params.paymentType.trim()
      ? params.paymentType.trim().slice(0, 40)
      : 'midtrans';

  if (!mappedPaymentStatus) {
    return {
      orderId: params.orderId,
      paymentStatus: StatusPembayaran.PENDING,
      status: StatusPesananPelanggan.MENUNGGU_KONFIRMASI,
      paymentMethod: paymentType,
      paidAt: null,
      alreadyProcessed: false,
      ignored: true,
    };
  }

  const order = await prisma.pesananPelanggan.findFirst({
    where: {
      OR: [{ midtransOrderId: params.orderId }, { kode: params.orderId }],
    },
  });

  if (!order) {
    throw new MidtransServiceError('Pesanan tidak ditemukan untuk order_id tersebut', 404);
  }

  if (order.paymentStatus === StatusPembayaran.PAID) {
    return {
      orderId: order.kode,
      paymentStatus: order.paymentStatus,
      status: order.status,
      paymentMethod: order.paymentMethod,
      paidAt: order.paidAt,
      alreadyProcessed: true,
      ignored: false,
    };
  }

  if (
    mappedPaymentStatus === StatusPembayaran.PAID &&
    params.grossAmount !== undefined &&
    String(params.grossAmount).trim() !== ''
  ) {
    const reported = Number(params.grossAmount);
    const expected = Math.round(Number(order.total));
    if (
      Number.isFinite(reported) &&
      reported > 0 &&
      Number.isFinite(expected) &&
      expected > 0 &&
      Math.round(reported) !== expected
    ) {
      throw new MidtransServiceError(
        `Nominal pembayaran Midtrans (${Math.round(reported)}) tidak sesuai total pesanan (${expected})`,
        400
      );
    }
  }

  const now = new Date();
  const sourceLabel = params.sourceLabel || 'Webhook Midtrans';

  let alreadyProcessedInTx = false;

  const updatedOrder = await prisma.$transaction(async (tx) => {
    // Saat Midtrans lunas (PAID), status pesanan tetap MENUNGGU_KONFIRMASI agar dapur/admin
    // mengonfirmasi pesanan secara manual sebelum mulai diproses.
    const nextOrderStatus: StatusPesananPelanggan =
      (mappedPaymentStatus === StatusPembayaran.EXPIRED ||
        mappedPaymentStatus === StatusPembayaran.FAILED) &&
      order.status === StatusPesananPelanggan.MENUNGGU_KONFIRMASI
        ? StatusPesananPelanggan.DIBATALKAN
        : order.status;

    const updatePayload = {
      paymentStatus: mappedPaymentStatus,
      paymentMethod: paymentType,
      status: nextOrderStatus,
      paidAt: mappedPaymentStatus === StatusPembayaran.PAID ? now : order.paidAt,
    };

    let updated: {
      id: number;
      kode: string;
      paymentStatus: StatusPembayaran;
      status: StatusPesananPelanggan;
      paymentMethod: string | null;
      paidAt: Date | null;
    };

    if (
      mappedPaymentStatus === StatusPembayaran.PAID &&
      typeof tx.pesananPelanggan.updateMany === 'function'
    ) {
      // Klaim atomik: mencegah duplikasi transaksi & P2002 jika sync-payment + poller/webhook bersamaan.
      const claimed = await tx.pesananPelanggan.updateMany({
        where: {
          id: order.id,
          paymentStatus: { not: StatusPembayaran.PAID },
        },
        data: updatePayload,
      });

      if (claimed.count === 0) {
        alreadyProcessedInTx = true;
        const latest =
          typeof tx.pesananPelanggan.findUnique === 'function'
            ? await tx.pesananPelanggan.findUnique({ where: { id: order.id } })
            : null;
        return (
          latest ?? {
            id: order.id,
            kode: order.kode,
            paymentStatus: StatusPembayaran.PAID,
            status: order.status,
            paymentMethod: paymentType,
            paidAt: order.paidAt ?? now,
          }
        );
      }

      updated = {
        id: order.id,
        kode: order.kode,
        paymentStatus: StatusPembayaran.PAID,
        status: nextOrderStatus,
        paymentMethod: paymentType,
        paidAt: now,
      };
    } else if (
      (mappedPaymentStatus === StatusPembayaran.EXPIRED ||
        mappedPaymentStatus === StatusPembayaran.FAILED) &&
      typeof tx.pesananPelanggan.updateMany === 'function'
    ) {
      const claimed = await tx.pesananPelanggan.updateMany({
        where: {
          id: order.id,
          paymentStatus: StatusPembayaran.PENDING,
        },
        data: updatePayload,
      });

      if (claimed.count === 0) {
        alreadyProcessedInTx = true;
        const latest =
          typeof tx.pesananPelanggan.findUnique === 'function'
            ? await tx.pesananPelanggan.findUnique({ where: { id: order.id } })
            : null;
        return (
          latest ?? {
            id: order.id,
            kode: order.kode,
            paymentStatus: order.paymentStatus,
            status: order.status,
            paymentMethod: order.paymentMethod,
            paidAt: order.paidAt,
          }
        );
      }

      if (
        typeof (tx as any).voucherPakai?.findMany === 'function' &&
        typeof (tx as any).voucherPakai?.deleteMany === 'function' &&
        typeof (tx as any).voucher?.updateMany === 'function'
      ) {
        const usages: Array<{ id: number; voucherId: number }> =
          await (tx as any).voucherPakai.findMany({
            where: { pesananId: order.id },
            select: { id: true, voucherId: true },
          });
        if (usages.length > 0) {
          await (tx as any).voucherPakai.deleteMany({
            where: { pesananId: order.id },
          });
          const counts = new Map<number, number>();
          for (const u of usages) {
            counts.set(u.voucherId, (counts.get(u.voucherId) ?? 0) + 1);
          }
          for (const [voucherId, count] of counts.entries()) {
            await (tx as any).voucher.updateMany({
              where: { id: voucherId, terpakai: { gte: count } },
              data: { terpakai: { decrement: count } },
            });
          }
        }
      }

      updated = {
        id: order.id,
        kode: order.kode,
        paymentStatus: mappedPaymentStatus,
        status: nextOrderStatus,
        paymentMethod: paymentType,
        paidAt: order.paidAt,
      };
    } else {
      updated = await tx.pesananPelanggan.update({
        where: { id: order.id },
        data: updatePayload,
      });
    }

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
        const baseTxKode = await generateReadableTransactionCode(tx, 'PEMASUKAN', now, order.kode);
        let txKode = baseTxKode;
        let createdTx: { id: number; kode: string };
        try {
          createdTx = await tx.transaksi.create({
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
                midtransOrderId: params.orderId,
                paymentType,
                pesananKode: order.kode,
              } as Prisma.InputJsonValue,
            },
          });
        } catch (txErr: any) {
          if (txErr?.code === 'P2002') {
            txKode = `${baseTxKode}-${order.id}`.slice(0, 30);
            createdTx = await tx.transaksi.create({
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
                  midtransOrderId: params.orderId,
                  paymentType,
                  pesananKode: order.kode,
                } as Prisma.InputJsonValue,
              },
            });
          } else {
            throw txErr;
          }
        }

        await tx.logAudit.create({
          data: {
            penggunaId: systemActor.id,
            tabelTarget: 'transaksi',
            targetId: createdTx.id,
            aksi: AksiLog.TAMBAH,
            sumber: SumberInput.MANUAL,
            labelRecord: txKode,
            detail: `${sourceLabel} settlement #${order.kode} (${paymentType})`,
            dataSebelum: JSON.stringify({
              paymentStatus: order.paymentStatus,
              status: order.status,
            }),
            dataSesudah: JSON.stringify({
              paymentStatus: StatusPembayaran.PAID,
              status: nextOrderStatus,
              paymentMethod: paymentType,
            }),
          },
        });
      }
    }

    return updated;
  });

  if (alreadyProcessedInTx) {
    return {
      orderId: updatedOrder.kode,
      paymentStatus: updatedOrder.paymentStatus,
      status: updatedOrder.status,
      paymentMethod: updatedOrder.paymentMethod,
      paidAt: updatedOrder.paidAt,
      alreadyProcessed: true,
      ignored: false,
    };
  }

  if (mappedPaymentStatus === StatusPembayaran.PAID) {
    const formattedTotal = `Rp ${Number(order.total).toLocaleString('id-ID')}`;
    void notifyAllStaff({
      tipe: 'PEMBAYARAN_LUNAS',
      judul: `Pembayaran Lunas #${order.kode}`,
      pesan: `Pembayaran ${formattedTotal} dari ${order.namaPenerima} (${paymentType}) telah masuk. Silakan konfirmasi pesanan.`,
      actionUrl: `/dashboard/orders?kode=${encodeURIComponent(order.kode)}`,
      meta: { pesananId: order.id, kode: order.kode, paymentMethod: paymentType },
    });
    if (order.pelangganId) {
      void notifyCustomer(order.pelangganId, {
        tipe: 'PEMBAYARAN_LUNAS',
        judul: `Pembayaran Lunas #${order.kode}`,
        pesan: `Pembayaran ${formattedTotal} berhasil diterima. Pesanan Anda sedang menunggu konfirmasi dapur SOJU.`,
        actionUrl: `/dashboard-customer/pesanan?kode=${encodeURIComponent(order.kode)}`,
        meta: { pesananId: order.id, kode: order.kode, paymentMethod: paymentType },
      });
    }
  }

  return {
    orderId: updatedOrder.kode,
    paymentStatus: updatedOrder.paymentStatus,
    status: updatedOrder.status,
    paymentMethod: updatedOrder.paymentMethod,
    paidAt: updatedOrder.paidAt,
    alreadyProcessed: false,
    ignored: false,
  };
};

export const applyMidtransPaymentUpdate = async (params: {
  orderId: string;
  transactionStatus: string;
  fraudStatus?: string;
  paymentType?: string;
  grossAmount?: string | number;
  sourceLabel?: string;
}): Promise<ApplyMidtransPaymentResult> => {
  const lockKey = params.orderId.trim().toLowerCase();
  const existingFlight = inFlightOrderUpdates.get(lockKey);
  if (existingFlight) {
    return existingFlight;
  }

  const run = applyMidtransPaymentUpdateInternal(params).finally(() => {
    inFlightOrderUpdates.delete(lockKey);
  });
  inFlightOrderUpdates.set(lockKey, run);
  return run;
};
