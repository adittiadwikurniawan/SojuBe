import crypto from 'crypto';
import { StatusPembayaran } from '@prisma/client';

const MIDTRANS_SANDBOX_SNAP_URL = 'https://app.sandbox.midtrans.com/snap/v1/transactions';
const MIDTRANS_PRODUCTION_SNAP_URL = 'https://app.midtrans.com/snap/v1/transactions';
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
}

export interface SnapTransactionResult {
  token: string;
  redirectUrl: string;
  expiredAt: Date;
  mock: boolean;
}

export const getMidtransServerKey = (): string =>
  (process.env.MIDTRANS_SERVER_KEY || '').trim();

export const isMidtransProduction = (): boolean =>
  process.env.MIDTRANS_IS_PRODUCTION === 'true';

export const isMidtransMockMode = (): boolean =>
  process.env.MIDTRANS_MOCK_MODE === 'true' || !getMidtransServerKey();

export const getMidtransSnapEndpoint = (): string =>
  isMidtransProduction() ? MIDTRANS_PRODUCTION_SNAP_URL : MIDTRANS_SANDBOX_SNAP_URL;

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
  const authHeader = `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`;

  const body = {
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

  let response: Response;
  try {
    response = await fetch(getMidtransSnapEndpoint(), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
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
