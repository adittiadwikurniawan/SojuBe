import { Router, Response } from 'express';
import { randomInt } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../utils/database';
import { CustomerRequest, authenticateCustomer } from '../middleware/customerAuth';
import { errorResponse, successResponse } from '../utils/response';
import {
  CustomerAuthServiceError,
  changeCustomerPassword,
  loginCustomer,
  publicCustomer,
  registerCustomer,
  requestCustomerPasswordReset,
  resendCustomerVerification,
  resetCustomerPassword,
  verifyCustomerEmail,
} from '../services/customerAuthService';
import {
  applyMidtransPaymentUpdate,
  createSnapTransaction,
  fetchMidtransTransactionStatus,
  getMidtransCallbackFinishUrl,
  getMidtransClientKey,
  getMidtransMobileCallbackFinishUrl,
  isMidtransMockMode,
  isMidtransProduction,
  MidtransServiceError,
} from '../services/midtransService';
import {
  issueRefreshSession,
  revokeRefreshSession,
  rotateRefreshSession,
  SessionServiceError,
  signCustomerAccessToken,
} from '../services/sessionService';
import {
  clearCustomerAuthCookies,
  getCustomerRefreshTokenFromRequest,
  setCustomerAuthCookies,
} from '../utils/authCookies';
import { notifyAllStaff, notifyCustomer } from '../services/notificationService';
import {
  computePublicProductPromo,
  evaluateCustomerCartPricing,
  toPricingRuleInput,
} from '../services/customerPricingService';
import { syncSinglePendingOrderIfNeeded } from '../services/midtransPollerService';

const router = Router();

const mapServiceError = (error: unknown) => {
  if (
    error instanceof CustomerAuthServiceError ||
    error instanceof MidtransServiceError ||
    error instanceof SessionServiceError
  ) {
    return errorResponse(error.message, error.status);
  }
  return error;
};

function varianValid(
  raw: string | null,
  value: string,
  variantNames: string[] = []
) {
  if (!value || !value.trim()) return true;
  const allowed = new Set(
    [
      ...(raw || '').split(','),
      ...variantNames,
    ]
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
  if (allowed.size === 0) return false;
  const selected = value
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return selected.length > 0 && selected.every((v) => allowed.has(v));
}

function cartFromJson(value: Prisma.JsonValue | null): Array<{ productId: number; varian: string; jumlah: number; catatan: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const row = entry as Record<string, Prisma.JsonValue>;
    const productId = Number(row.productId);
    const jumlah = Number(row.jumlah);
    if (!Number.isInteger(productId) || productId < 1 || !Number.isInteger(jumlah) || jumlah < 1 || jumlah > 99) return [];
    return [{ productId, varian: typeof row.varian === 'string' ? row.varian.trim() : '', jumlah, catatan: typeof row.catatan === 'string' ? row.catatan.trim().slice(0, 255) : '' }];
  });
}

async function validCartItems(input: unknown) {
  if (!Array.isArray(input)) throw errorResponse('Isi keranjang tidak valid');
  type CartProductRow = {
    id: number;
    namaBarang: string;
    varian: string | null;
    satuan: string;
    hargaDefault: Prisma.Decimal;
    gambar: string | null;
    varianList: Array<{
      id: number;
      namaVarian: string;
      harga: Prisma.Decimal;
      hargaMinimum: Prisma.Decimal;
    }>;
  };
  const productsById = new Map<number, CartProductRow>();
  const ids = [...new Set(input.map((item: any) => Number(item?.productId)).filter((id: number) => Number.isInteger(id) && id > 0))];
  const products = ids.length ? await prisma.produk.findMany({
    where: { id: { in: ids }, aktif: true },
    select: {
      id: true,
      namaBarang: true,
      varian: true,
      satuan: true,
      hargaDefault: true,
      gambar: true,
      varianList: {
        where: { aktif: true },
        select: {
          id: true,
          namaVarian: true,
          harga: true,
          hargaMinimum: true,
        },
      },
    },
  }) : [];
  for (const product of products) productsById.set(product.id, product);

  const normalized = input.map((raw: any) => {
    const productId = Number(raw?.productId);
    const product = productsById.get(productId);
    const jumlah = Number(raw?.jumlah);
    const varian = typeof raw?.varian === 'string' ? raw.varian.trim() : '';
    const catatan = typeof raw?.catatan === 'string' ? raw.catatan.trim().slice(0, 255) : '';
    if (!product) throw errorResponse(`Produk ${productId || ''} tidak tersedia`, 400);
    if (!Number.isInteger(jumlah) || jumlah < 1 || jumlah > 99) throw errorResponse('Jumlah setiap menu harus antara 1 dan 99');
    const activeVariantNames = product.varianList.map((v) => v.namaVarian);
    if (!varianValid(product.varian, varian, activeVariantNames)) {
      throw errorResponse(`Varian untuk ${product.namaBarang} sudah tidak tersedia`);
    }
    return { product, productId, varian, jumlah, catatan };
  });

  return normalized;
}

// POST /api/customer/auth/daftar
router.post('/auth/daftar', async (req, res, next) => {
  try {
    const clientSource = req.body?.clientSource === 'mobile' ? 'mobile' : 'web';
    const result = await registerCustomer({
      nama: typeof req.body?.nama === 'string' ? req.body.nama : '',
      email: typeof req.body?.email === 'string' ? req.body.email : '',
      noTelepon: typeof req.body?.noTelepon === 'string' ? req.body.noTelepon : '',
      alamat: typeof req.body?.alamat === 'string' ? req.body.alamat : '',
      password: typeof req.body?.password === 'string' ? req.body.password : '',
      promosiDiizinkan: req.body?.promosiDiizinkan !== false,
      clientSource,
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });
    setCustomerAuthCookies(res, {
      accessToken: result.token,
      refreshToken: result.refreshToken,
    });
    res.status(201).json(successResponse(result));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/masuk
router.post('/auth/masuk', async (req, res, next) => {
  try {
    const result = await loginCustomer({
      email: typeof req.body?.email === 'string' ? req.body.email : '',
      password: typeof req.body?.password === 'string' ? req.body.password : '',
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });
    setCustomerAuthCookies(res, {
      accessToken: result.token,
      refreshToken: result.refreshToken,
    });
    res.json(successResponse(result));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/refresh
router.post('/auth/refresh', async (req, res, next) => {
  try {
    const rawRefreshToken = getCustomerRefreshTokenFromRequest(req);
    if (!rawRefreshToken) {
      clearCustomerAuthCookies(res);
      throw errorResponse('Refresh token customer tidak ditemukan. Silakan masuk kembali.', 401);
    }

    const rotated = await rotateRefreshSession({
      rawToken: rawRefreshToken,
      targetType: 'CUSTOMER',
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });

    setCustomerAuthCookies(res, {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
    });

    res.status(200).json(
      successResponse({
        token: rotated.accessToken,
        refreshToken: rotated.refreshToken,
      })
    );
  } catch (error) {
    clearCustomerAuthCookies(res);
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/keluar
router.post('/auth/keluar', async (req, res, next) => {
  try {
    const rawRefreshToken = getCustomerRefreshTokenFromRequest(req);
    await revokeRefreshSession(rawRefreshToken);
    clearCustomerAuthCookies(res);
    res.status(200).json(successResponse(null, 'Berhasil keluar dan sesi customer telah dicabut'));
  } catch (error) {
    clearCustomerAuthCookies(res);
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/verifikasi-email
router.post('/auth/verifikasi-email', async (req, res, next) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const result = await verifyCustomerEmail(token);
    res.status(200).json(successResponse(result.customer, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/kirim-ulang-verifikasi
router.post('/auth/kirim-ulang-verifikasi', async (req, res, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const clientSource = req.body?.clientSource === 'mobile' ? 'mobile' : 'web';
    const result = await resendCustomerVerification(email, clientSource);
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/lupa-password
router.post('/auth/lupa-password', async (req, res, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const result = await requestCustomerPasswordReset(email);
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/auth/reset-password
router.post('/auth/reset-password', async (req, res, next) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const passwordBaru =
      typeof req.body?.passwordBaru === 'string'
        ? req.body.passwordBaru
        : typeof req.body?.newPassword === 'string'
          ? req.body.newPassword
          : typeof req.body?.password === 'string'
            ? req.body.password
            : '';
    const result = await resetCustomerPassword({ token, passwordBaru });
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// GET /api/customer/unsubscribe?token=... — Tautan publik 1-klik berhenti berlangganan email promo
router.get('/unsubscribe', async (req, res, next) => {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const webUrl = (process.env.WEB_APP_URL || 'http://localhost:3000').trim().replace(/\/+$/, '');
    if (!token || token.length < 16) {
      res.status(400).type('html').send(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Tautan Tidak Valid - SOJU FnB</title></head><body style="font-family:sans-serif;background:#FAF8FF;padding:40px 16px;text-align:center;color:#131B2E;"><div style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #E2E7FF;border-radius:24px;padding:32px;"><h2>Tautan Tidak Valid</h2><p style="color:#475569;">Tautan berhenti berlangganan tidak valid atau sudah kedaluwarsa.</p><a href="${webUrl}/customer" style="display:inline-block;margin-top:16px;background:#1E3A8A;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:700;">Kembali ke SOJU FnB</a></div></body></html>`);
      return;
    }

    const customer = await prisma.pelanggan.findFirst({
      where: { unsubscribeToken: token },
      select: { id: true, nama: true, email: true, promosiDiizinkan: true },
    });

    if (!customer) {
      res.status(404).type('html').send(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><title>Akun Tidak Ditemukan - SOJU FnB</title></head><body style="font-family:sans-serif;background:#FAF8FF;padding:40px 16px;text-align:center;color:#131B2E;"><div style="max-width:440px;margin:0 auto;background:#fff;border:1px solid #E2E7FF;border-radius:24px;padding:32px;"><h2>Tautan Tidak Ditemukan</h2><p style="color:#475569;">Preferensi email untuk tautan ini tidak ditemukan.</p><a href="${webUrl}/customer" style="display:inline-block;margin-top:16px;background:#1E3A8A;color:#fff;padding:12px 24px;border-radius:999px;text-decoration:none;font-weight:700;">Kembali ke SOJU FnB</a></div></body></html>`);
      return;
    }

    if (customer.promosiDiizinkan) {
      await prisma.pelanggan.update({
        where: { id: customer.id },
        data: { promosiDiizinkan: false, promosiBerhentiPada: new Date() },
      });
    }

    const safeName = customer.nama.replace(/[<>&"']/g, '');
    res.status(200).type('html').send(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Berhenti Berlangganan - SOJU FnB</title></head><body style="font-family:'Plus Jakarta Sans',sans-serif;background:#FAF8FF;padding:48px 16px;text-align:center;color:#131B2E;"><div style="max-width:460px;margin:0 auto;background:#fff;border:1px solid #D8E2FF;border-radius:24px;padding:36px 28px;"><p style="color:#1565F5;font-weight:800;font-size:22px;margin:0 0 12px;">SOJU FnB</p><h1 style="font-size:22px;margin:0 0 10px;">Berhenti Berlangganan Berhasil</h1><p style="color:#475569;font-size:14.5px;line-height:1.6;">Halo <strong>${safeName}</strong>, Anda tidak akan lagi menerima email broadcast promo dari SOJU FnB. Anda tetap dapat mengaktifkannya kembali kapan saja melalui halaman Profil.</p><a href="${webUrl}/customer" style="display:inline-block;margin-top:20px;background:#1E3A8A;color:#fff;padding:12px 28px;border-radius:999px;text-decoration:none;font-weight:700;font-size:14px;">Kembali ke SOJU FnB</a></div></body></html>`);
  } catch (error) {
    next(error);
  }
});

router.use(authenticateCustomer);

// POST /api/customer/ubah-password
router.post('/ubah-password', async (req: CustomerRequest, res: Response, next) => {
  try {
    const passwordLama =
      typeof req.body?.passwordLama === 'string'
        ? req.body.passwordLama
        : typeof req.body?.currentPassword === 'string'
          ? req.body.currentPassword
          : '';
    const passwordBaru =
      typeof req.body?.passwordBaru === 'string'
        ? req.body.passwordBaru
        : typeof req.body?.newPassword === 'string'
          ? req.body.newPassword
          : '';
    const result = await changeCustomerPassword({
      customerId: req.customer!.id,
      passwordLama,
      passwordBaru,
    });
    const nextAccess = signCustomerAccessToken(req.customer!.id, req.customer!.email);
    const nextSession = await issueRefreshSession({
      targetType: 'CUSTOMER',
      targetId: req.customer!.id,
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });
    setCustomerAuthCookies(res, {
      accessToken: nextAccess,
      refreshToken: nextSession.refreshToken,
    });
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// GET/PATCH /api/customer/profil
router.get('/profil', async (req: CustomerRequest, res: Response, next) => {
  try {
    const customer = await prisma.pelanggan.findUnique({ where: { id: req.customer!.id } });
    if (!customer) throw errorResponse('Akun customer tidak ditemukan', 404);
    res.json(successResponse(publicCustomer(customer)));
  } catch (error) { next(error); }
});

router.patch('/profil', async (req: CustomerRequest, res: Response, next) => {
  try {
    const data: Record<string, string> = {};
    for (const field of ['nama', 'email', 'noTelepon', 'alamat'] as const) {
      if (req.body?.[field] !== undefined) {
        if (typeof req.body[field] !== 'string' || !req.body[field].trim()) throw errorResponse(`${field} wajib berupa teks dan tidak boleh kosong`);
        data[field] = req.body[field].trim();
      }
    }
    if (data.email) {
      data.email = data.email.toLowerCase();
      const duplicate = await prisma.pelanggan.findFirst({ where: { email: data.email, id: { not: req.customer!.id } } });
      if (duplicate) throw errorResponse('Email sudah digunakan akun lain', 409);
    }
    const updateData: Prisma.PelangganUpdateInput = { ...data };
    if (req.body?.promosiDiizinkan !== undefined) {
      if (typeof req.body.promosiDiizinkan !== 'boolean') throw errorResponse('Pilihan promosi tidak valid');
      updateData.promosiDiizinkan = req.body.promosiDiizinkan;
      if (req.body.promosiDiizinkan) {
        updateData.promosiDisetujuiPada = new Date();
        updateData.promosiBerhentiPada = null;
      } else {
        updateData.promosiBerhentiPada = new Date();
      }
    }
    const customer = await prisma.pelanggan.update({ where: { id: req.customer!.id }, data: updateData });
    res.json(successResponse(publicCustomer(customer)));
  } catch (error) { next(error); }
});

// GET/PUT /api/customer/keranjang
router.get('/keranjang', async (req: CustomerRequest, res: Response, next) => {
  try {
    const customer = await prisma.pelanggan.findUnique({ where: { id: req.customer!.id }, select: { keranjang: true } });
    const cart = cartFromJson(customer?.keranjang ?? null);
    const items = await validCartItems(cart);
    const now = new Date();
    const rawRules =
      prisma.aturanHarga && typeof prisma.aturanHarga.findMany === 'function'
        ? await prisma.aturanHarga.findMany({
            where: {
              aktif: true,
              tipe: { in: ['FLASH_SALE', 'PROMO_PUBLIK', 'GROSIR'] },
              berlakuMulai: { lte: now },
              berlakuSampai: { gte: now },
            },
            orderBy: [{ prioritas: 'asc' }, { dibuatPada: 'desc' }],
          })
        : [];
    const ruleInputs = Array.isArray(rawRules) ? rawRules.map(toPricingRuleInput) : [];

    res.json(
      successResponse(
        items.map(({ product, productId, varian, jumlah, catatan }) => {
          const targetVar = varian.trim().toLowerCase();
          const matchedVariant = targetVar
            ? product.varianList.find((v) => v.namaVarian.trim().toLowerCase() === targetVar)
            : product.varianList.length === 1
              ? product.varianList[0]
              : undefined;
          const basePrice = Number(matchedVariant ? matchedVariant.harga : product.hargaDefault);
          const promo = computePublicProductPromo(
            {
              ...product,
              hargaDefault: basePrice,
              varianList: matchedVariant ? [matchedVariant] : product.varianList,
            },
            ruleInputs,
            now
          );
          const effectivePrice =
            promo && promo.hargaPromo > 0 && promo.hargaPromo < basePrice
              ? promo.hargaPromo
              : basePrice;
          return {
            productId,
            nama: product.namaBarang,
            varian,
            jumlah,
            catatan,
            harga: effectivePrice,
            hargaNormal: basePrice,
            promo,
            satuan: product.satuan,
            gambar: product.gambar,
          };
        })
      )
    );
  } catch (error) { next(error); }
});

router.put('/keranjang', async (req: CustomerRequest, res: Response, next) => {
  try {
    const items = await validCartItems(req.body?.items);
    const saved = items.map(({ productId, varian, jumlah, catatan }) => ({ productId, varian, jumlah, catatan }));
    await prisma.pelanggan.update({ where: { id: req.customer!.id }, data: { keranjang: saved as Prisma.InputJsonValue } });
    res.json(successResponse({ jumlahItem: saved.reduce((sum, item) => sum + item.jumlah, 0) }));
  } catch (error) { next(error); }
});

// GET /api/customer/pesanan
router.get('/pesanan', async (req: CustomerRequest, res: Response, next) => {
  try {
    let pesanan = await prisma.pesananPelanggan.findMany({
      where: { pelangganId: req.customer!.id },
      include: { item: true },
      orderBy: { dibuatPada: 'desc' },
    });

    const pendingRecent = pesanan
      .filter((o) => o.paymentStatus === 'PENDING' && o.status !== 'DIBATALKAN')
      .slice(0, 3);
    if (pendingRecent.length > 0 && !isMidtransMockMode()) {
      const results = await Promise.all(
        pendingRecent.map((o) => syncSinglePendingOrderIfNeeded(o))
      );
      if (results.some(Boolean)) {
        pesanan = await prisma.pesananPelanggan.findMany({
          where: { pelangganId: req.customer!.id },
          include: { item: true },
          orderBy: { dibuatPada: 'desc' },
        });
      }
    }

    res.json(successResponse(pesanan));
  } catch (error) { next(error); }
});

router.get('/pesanan/:id', async (req: CustomerRequest, res: Response, next) => {
  try {
    const rawParam = String(req.params.id || '').trim();
    const numericId = Number(rawParam);
    const where: Prisma.PesananPelangganWhereInput =
      Number.isInteger(numericId) && numericId > 0
        ? { id: numericId, pelangganId: req.customer!.id }
        : {
            pelangganId: req.customer!.id,
            OR: [{ kode: rawParam }, { midtransOrderId: rawParam }],
          };
    let pesanan = await prisma.pesananPelanggan.findFirst({
      where,
      include: { item: true },
    });
    if (!pesanan) throw errorResponse('Pesanan tidak ditemukan', 404);

    if (
      pesanan.paymentStatus === 'PENDING' &&
      pesanan.status !== 'DIBATALKAN' &&
      !isMidtransMockMode()
    ) {
      const changed = await syncSinglePendingOrderIfNeeded(pesanan);
      if (changed) {
        const refreshed = await prisma.pesananPelanggan.findFirst({
          where: { id: pesanan.id, pelangganId: req.customer!.id },
          include: { item: true },
        });
        if (refreshed) pesanan = refreshed;
      }
    }

    res.json(successResponse(pesanan));
  } catch (error) { next(error); }
});

// GET /api/customer/payment-config
// Konfigurasi publik Midtrans Snap Client (aman dikirim ke browser/mobile untuk popup Snap.js & link Simulator Sandbox).
router.get('/payment-config', (_req: CustomerRequest, res: Response) => {
  const isProd = isMidtransProduction();
  res.json(
    successResponse({
      clientKey: getMidtransClientKey(),
      isProduction: isProd,
      mockMode: isMidtransMockMode(),
      snapScriptUrl: isProd
        ? 'https://app.midtrans.com/snap/snap.js'
        : 'https://app.sandbox.midtrans.com/snap/snap.js',
      simulatorUrl: isProd ? null : 'https://simulator.sandbox.midtrans.com/',
    })
  );
});

// POST /api/customer/pesanan/:id/sync-payment
// Sinkronisasi aktif status pembayaran langsung ke Midtrans Status API (solusi webhook tertunda / lokal).
// Hanya menandai PAID jika Midtrans benar-benar mengembalikan settlement/capture (tidak pernah auto-lunas).
router.post('/pesanan/:id/sync-payment', async (req: CustomerRequest, res: Response, next) => {
  try {
    const rawParam = String(req.params.id || '').trim();
    const numericId = Number(rawParam);
    if (!rawParam) {
      throw errorResponse('ID pesanan tidak valid', 400);
    }
    const where: Prisma.PesananPelangganWhereInput =
      Number.isInteger(numericId) && numericId > 0
        ? { id: numericId, pelangganId: req.customer!.id }
        : {
            pelangganId: req.customer!.id,
            OR: [{ kode: rawParam }, { midtransOrderId: rawParam }],
          };

    const existing = await prisma.pesananPelanggan.findFirst({
      where,
      include: { item: true },
    });
    if (!existing) throw errorResponse('Pesanan tidak ditemukan', 404);

    if (existing.paymentStatus === 'PAID') {
      res.json(successResponse(existing, 'Pembayaran sudah terverifikasi Lunas via Midtrans.'));
      return;
    }

    if (isMidtransMockMode()) {
      res.json(
        successResponse(
          existing,
          'Menunggu verifikasi Midtrans Sandbox. Pastikan MIDTRANS_SERVER_KEY Sandbox aktif di server untuk menerima status dari Simulator Midtrans.'
        )
      );
      return;
    }

    const silent =
      String(req.query.silent || '').trim().toLowerCase() === 'true' ||
      String(req.query.silent || '').trim() === '1' ||
      req.body?.silent === true;

    const orderKey = existing.midtransOrderId || existing.kode;
    let remoteStatus;
    try {
      remoteStatus = await fetchMidtransTransactionStatus(orderKey);
    } catch (err) {
      if (err instanceof MidtransServiceError && err.status === 404) {
        res.json(
          successResponse(
            existing,
            'Belum terdeteksi transaksi di Midtrans. Buka Pembayaran Midtrans → pilih QRIS atau Virtual Account → lalu selesaikan di Midtrans Sandbox Simulator.'
          )
        );
        return;
      }
      if (err instanceof MidtransServiceError) {
        const isConfigOrAuthError =
          err.status === 401 ||
          err.status === 403 ||
          /server_key|unauthorized|kunci midtrans|access denied/i.test(err.message);
        const friendlyMsg = isConfigOrAuthError
          ? 'Konfigurasi Midtrans server belum sesuai atau kedaluwarsa. Silakan hubungi admin SOJU.'
          : 'Koneksi verifikasi ke Midtrans sedang sibuk. Silakan selesaikan pembayaran lalu coba cek beberapa saat lagi.';
        if (silent) {
          res.json(successResponse(existing, friendlyMsg));
          return;
        }
        res.status(err.status >= 400 && err.status < 600 ? err.status : 502).json({
          success: false,
          message: friendlyMsg,
          data: existing,
        });
        return;
      }
      if (silent) {
        res.json(
          successResponse(
            existing,
            'Menunggu konfirmasi status dari Midtrans. Coba periksa lagi sebentar lagi.'
          )
        );
        return;
      }
      throw err;
    }

    try {
      await applyMidtransPaymentUpdate({
        orderId: orderKey,
        transactionStatus: remoteStatus.transactionStatus,
        fraudStatus: remoteStatus.fraudStatus,
        paymentType: remoteStatus.paymentType,
        grossAmount: remoteStatus.grossAmount,
        sourceLabel: 'Sinkronisasi Status Midtrans',
      });
    } catch (applyErr) {
      const latestAfterRace = await prisma.pesananPelanggan.findFirst({
        where: { id: existing.id, pelangganId: req.customer!.id },
        include: { item: true },
      });
      if (latestAfterRace?.paymentStatus === 'PAID') {
        res.json(
          successResponse(
            latestAfterRace,
            'Pembayaran berhasil terverifikasi Lunas via Midtrans!'
          )
        );
        return;
      }
      if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
        console.error('[sync-payment] Gagal menyimpan update Midtrans:', applyErr);
      }
      if (silent) {
        res.json(
          successResponse(
            latestAfterRace ?? existing,
            'Status pembayaran sedang disinkronkan. Coba lagi sebentar lagi.'
          )
        );
        return;
      }
      res.status(503).json({
        success: false,
        message: 'Sinkronisasi status pembayaran sedang padat. Silakan coba tekan tombol cek lagi.',
        data: latestAfterRace ?? existing,
      });
      return;
    }

    const refreshed = await prisma.pesananPelanggan.findFirst({
      where: { id: existing.id, pelangganId: req.customer!.id },
      include: { item: true },
    });

    const txStatusLower = remoteStatus.transactionStatus.toLowerCase();
    const msg =
      refreshed?.paymentStatus === 'PAID'
        ? 'Pembayaran berhasil terverifikasi Lunas via Midtrans!'
        : txStatusLower === 'pending'
          ? 'Menunggu verifikasi dari Midtrans Sandbox Simulator (status: PENDING). Setelah klik Bayar di Simulator, halaman ini otomatis menjadi Pembayaran Berhasil.'
          : txStatusLower === 'expire'
            ? 'Batas waktu pembayaran Midtrans telah berakhir (Kedaluwarsa).'
            : txStatusLower === 'cancel' || txStatusLower === 'deny' || txStatusLower === 'failure'
              ? 'Pembayaran dibatalkan atau ditolak oleh Midtrans.'
              : `Status pembayaran terbaru: ${remoteStatus.transactionStatus.toUpperCase()}`;

    res.json(successResponse(refreshed ?? existing, msg));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /api/customer/checkout/preview
// Pratinjau rincian diskon promo otomatis, voucher toko, dan guardrail harga minimum di Backend.
router.post('/checkout/preview', async (req: CustomerRequest, res: Response, next) => {
  try {
    const customer = await prisma.pelanggan.findUnique({ where: { id: req.customer!.id } });
    if (!customer) throw errorResponse('Akun customer tidak ditemukan', 404);

    const rawCart =
      Array.isArray(req.body?.items) && req.body.items.length > 0
        ? req.body.items
        : cartFromJson(customer.keranjang);
    const items = await validCartItems(rawCart);
    const voucherKode =
      typeof req.body?.voucherKode === 'string' ? req.body.voucherKode.trim() : '';

    const evaluation = await evaluateCustomerCartPricing({
      customerId: customer.id,
      items,
      voucherKode,
    });

    res.json(successResponse(evaluation.publicSummary));
  } catch (error) {
    next(error);
  }
});

const CHECKOUT_IDEMPOTENCY_TTL_MS = 15 * 60 * 1000;
const checkoutIdempotencyStore = new Map<
  string,
  { expiresAt: number; promise: Promise<{ statusCode: number; body: unknown }> }
>();

const pruneCheckoutIdempotencyStore = (now: number): void => {
  for (const [k, entry] of checkoutIdempotencyStore.entries()) {
    if (entry.expiresAt <= now) {
      checkoutIdempotencyStore.delete(k);
    }
  }
};

// POST /api/customer/checkout; price and product details are read from DB, never trusted from browser.
router.post('/checkout', async (req: CustomerRequest, res: Response, next) => {
  try {
    const rawIdempotencyKey = (req.header('Idempotency-Key') || '').trim().slice(0, 128);
    const cacheKey = rawIdempotencyKey ? `${req.customer!.id}:${rawIdempotencyKey}` : '';
    const nowMs = Date.now();
    if (cacheKey) {
      pruneCheckoutIdempotencyStore(nowMs);
      const existingEntry = checkoutIdempotencyStore.get(cacheKey);
      if (existingEntry && existingEntry.expiresAt > nowMs) {
        const cached = await existingEntry.promise;
        res.status(cached.statusCode).json(cached.body);
        return;
      }
    }

    const executeCheckout = async (): Promise<{ statusCode: number; body: unknown }> => {
    const customer = await prisma.pelanggan.findUnique({ where: { id: req.customer!.id } });
    if (!customer) throw errorResponse('Akun customer tidak ditemukan', 404);
    const items = await validCartItems(cartFromJson(customer.keranjang));
    if (!items.length) throw errorResponse('Keranjang masih kosong', 400);

    const namaPenerima =
      typeof req.body?.namaPenerima === 'string' && req.body.namaPenerima.trim()
        ? req.body.namaPenerima.trim()
        : customer.nama;
    const noTelepon =
      typeof req.body?.noTelepon === 'string' && req.body.noTelepon.trim()
        ? req.body.noTelepon.trim()
        : customer.noTelepon;
    const alamat =
      typeof req.body?.alamat === 'string' && req.body.alamat.trim()
        ? req.body.alamat.trim()
        : customer.alamat;
    const voucherKode =
      typeof req.body?.voucherKode === 'string' ? req.body.voucherKode.trim() : '';

    if (namaPenerima.length < 3) throw errorResponse('Nama penerima minimal 3 karakter', 400);
    if (noTelepon.replace(/[^0-9]/g, '').length < 10) {
      throw errorResponse('Nomor WhatsApp / telepon minimal 10 digit', 400);
    }
    if (alamat.length < 10) throw errorResponse('Alamat pengiriman minimal 10 karakter', 400);

    const evaluation = await evaluateCustomerCartPricing({
      customerId: customer.id,
      items,
      voucherKode,
    });
    if (voucherKode && evaluation.voucherHardError) {
      throw errorResponse(evaluation.voucherHardError, 400);
    }

    const pricing = evaluation.publicSummary;
    const total = new Prisma.Decimal(pricing.totalAkhir);
    const kode = `PSN-${Date.now()}-${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
    const clientSource =
      typeof req.body?.clientSource === 'string' && req.body.clientSource.trim().toLowerCase() === 'mobile'
        ? 'mobile'
        : 'web';
    const callbackFinishUrl =
      clientSource === 'mobile'
        ? getMidtransMobileCallbackFinishUrl()
        : getMidtransCallbackFinishUrl(kode);

    const snapItems = evaluation.resolvedItems.map((item) => ({
      id: String(item.productId),
      name: item.namaBarang,
      price: item.hargaNormal,
      quantity: item.jumlah,
    }));
    if (pricing.diskonPromo > 0) {
      snapItems.push({
        id: 'DISKON-PROMO',
        name: 'Diskon Promo SOJU',
        price: -Math.round(pricing.diskonPromo),
        quantity: 1,
      });
    }
    if (pricing.diskonVoucher > 0) {
      snapItems.push({
        id: 'VOUCHER-SOJU',
        name: `Voucher ${pricing.voucherDipakai?.kode || 'SOJU'}`.slice(0, 50),
        price: -Math.round(pricing.diskonVoucher),
        quantity: 1,
      });
    }

    const snap = await createSnapTransaction({
      orderId: kode,
      grossAmount: Math.round(pricing.totalAkhir),
      callbackFinishUrl,
      customer: {
        firstName: namaPenerima,
        email: customer.email,
        phone: noTelepon,
      },
      items: snapItems,
    });

    const pesanan = await prisma.$transaction(async (tx) => {
      if (evaluation.appliedVoucherId) {
        const voucherWhere: Prisma.VoucherWhereInput = {
          id: evaluation.appliedVoucherId,
          aktif: true,
          ...(evaluation.appliedVoucherKuotaTotal != null
            ? { terpakai: { lt: evaluation.appliedVoucherKuotaTotal } }
            : {}),
        };
        const updatedVoucher = await tx.voucher.updateMany({
          where: voucherWhere,
          data: { terpakai: { increment: 1 } },
        });
        if (updatedVoucher.count === 0) {
          throw errorResponse('Kuota voucher baru saja habis atau tidak aktif lagi', 409);
        }
      }

      const created = await tx.pesananPelanggan.create({
        data: {
          kode,
          pelangganId: customer.id,
          namaPenerima,
          emailPenerima: customer.email,
          noTelepon,
          alamat,
          total,
          status: 'MENUNGGU_KONFIRMASI',
          paymentStatus: 'PENDING',
          midtransOrderId: kode,
          snapToken: snap.token,
          snapRedirectUrl: snap.redirectUrl,
          paymentExpiredAt: snap.expiredAt,
          item: {
            create: evaluation.resolvedItems.map((item) => ({
              produkId: item.productId,
              namaProduk: item.namaBarang,
              varian: item.varian || null,
              satuan: item.satuan,
              harga: new Prisma.Decimal(item.hargaNormal),
              jumlah: item.jumlah,
              catatan: item.catatan || null,
              subtotal: new Prisma.Decimal(item.hargaNormal * item.jumlah),
            })),
          },
        },
        include: { item: true },
      });

      if (evaluation.appliedVoucherId && pricing.voucherDipakai) {
        await tx.voucherPakai.create({
          data: {
            voucherId: evaluation.appliedVoucherId,
            pelangganId: customer.id,
            pesananId: created.id,
            potongan: new Prisma.Decimal(pricing.diskonVoucher),
          },
        });
      }

      if (evaluation.appliedRuleIds.length > 0) {
        await tx.aturanHarga.updateMany({
          where: { id: { in: evaluation.appliedRuleIds } },
          data: { terpakai: { increment: 1 } },
        });
      }

      await tx.pelanggan.update({ where: { id: customer.id }, data: { keranjang: [] } });
      return created;
    });

    const formattedTotal = `Rp ${Number(total).toLocaleString('id-ID')}`;
    const discountNote =
      pricing.totalDiskon > 0
        ? ` (hemat Rp ${Math.round(pricing.totalDiskon).toLocaleString('id-ID')}${pricing.voucherDipakai ? ` · voucher ${pricing.voucherDipakai.kode}` : ''})`
        : '';
    void notifyAllStaff({
      tipe: 'PESANAN_BARU',
      judul: `Pesanan Baru #${pesanan.kode}`,
      pesan: `${namaPenerima} membuat pesanan senilai ${formattedTotal}${discountNote}. Menunggu pembayaran & konfirmasi.`,
      actionUrl: `/dashboard/orders?kode=${encodeURIComponent(pesanan.kode)}`,
      meta: { pesananId: pesanan.id, kode: pesanan.kode, total: Number(total) },
    });
    void notifyCustomer(customer.id, {
      tipe: 'PESANAN_DIBUAT',
      judul: `Pesanan #${pesanan.kode} Dibuat`,
      pesan: `Total ${formattedTotal}${discountNote}. Selesaikan pembayaran melalui Midtrans agar pesanan segera dikonfirmasi dapur.`,
      actionUrl: `/dashboard-customer/pesanan?kode=${encodeURIComponent(pesanan.kode)}`,
      meta: { pesananId: pesanan.id, kode: pesanan.kode, total: Number(total) },
    });

    return {
      statusCode: 201,
      body: successResponse(
        {
          ...pesanan,
          pricing,
        },
        'Pesanan berhasil dibuat, silakan selesaikan pembayaran via Midtrans'
      ),
    };
    };

    if (cacheKey) {
      const promise = executeCheckout().catch((err) => {
        checkoutIdempotencyStore.delete(cacheKey);
        throw err;
      });
      checkoutIdempotencyStore.set(cacheKey, {
        expiresAt: nowMs + CHECKOUT_IDEMPOTENCY_TTL_MS,
        promise,
      });
      const result = await promise;
      res.status(result.statusCode).json(result.body);
      return;
    }

    const result = await executeCheckout();
    res.status(result.statusCode).json(result.body);
  } catch (error) { next(error); }
});

export default router;
