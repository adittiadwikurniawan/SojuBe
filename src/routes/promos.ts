import { Router, Request, Response } from 'express';
import { AksiLog, TipeAturanHarga, TipePotongan } from '@prisma/client';
import prisma from '../utils/database';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { errorResponse, successResponse } from '../utils/response';
import { logManualAction } from '../services/auditLogService';
import {
  evaluateMarketplacePricing,
  PricingItemInput,
  PricingRuleInput,
  VoucherInput,
} from '../services/pricingEngineService';

const VALID_RULE_TYPES = new Set<string>(['PROMO_PUBLIK', 'FLASH_SALE', 'GROSIR']);
const VALID_DISCOUNT_KINDS = new Set<string>(['NOMINAL', 'PERSEN']);
const MAX_NOMINAL_IDR = 999_999_999;
const MAX_CLOCK_SKEW_MS = 12 * 60 * 60 * 1000;

/**
 * Menormalkan jendela waktu promo/voucher terhadap clock-skew perangkat dan string ISO
 * tanpa offset timezone (mis. waktu lokal WIB yang diparse server sebagai UTC +7 jam).
 */
function normalizeEffectivePromoWindow(
  rawMulai: unknown,
  rawSampai: unknown,
  defaultDurationDays: number
): { berlakuMulai: Date; berlakuSampai: Date } {
  const serverNow = new Date();
  const parsedMulai = rawMulai ? new Date(String(rawMulai)) : serverNow;
  const parsedSampai = rawSampai
    ? new Date(String(rawSampai))
    : new Date(serverNow.getTime() + defaultDurationDays * 24 * 60 * 60 * 1000);

  if (Number.isNaN(parsedMulai.getTime()) || Number.isNaN(parsedSampai.getTime())) {
    throw errorResponse('Format tanggal berlaku tidak valid', 400);
  }
  if (parsedSampai <= parsedMulai) {
    throw errorResponse('Tanggal berakhir harus setelah tanggal mulai', 400);
  }

  const aheadMs = parsedMulai.getTime() - serverNow.getTime();
  if (aheadMs > 0 && aheadMs <= MAX_CLOCK_SKEW_MS) {
    const durationMs = parsedSampai.getTime() - parsedMulai.getTime();
    const effectiveStart = new Date(serverNow.getTime() - 60_000);
    return {
      berlakuMulai: effectiveStart,
      berlakuSampai: new Date(effectiveStart.getTime() + durationMs),
    };
  }

  return { berlakuMulai: parsedMulai, berlakuSampai: parsedSampai };
}

const serializeRule = (r: any) => ({
  id: r.id,
  nama: r.nama,
  tipe: r.tipe,
  tipePotongan: r.tipePotongan,
  nilai: Number(r.nilai),
  minQty: r.minQty,
  produkId: r.produkId,
  produkVarianId: r.produkVarianId,
  berlakuMulai: r.berlakuMulai,
  berlakuSampai: r.berlakuSampai,
  kuotaTotal: r.kuotaTotal,
  terpakai: r.terpakai,
  prioritas: r.prioritas,
  bolehDigabung: r.bolehDigabung,
  aktif: r.aktif,
  produk: r.produk ? { id: r.produk.id, namaBarang: r.produk.namaBarang } : null,
  produkVarian: r.produkVarian
    ? { id: r.produkVarian.id, namaVarian: r.produkVarian.namaVarian }
    : null,
  dibuatPada: r.dibuatPada,
});

const serializeVoucher = (v: any) => ({
  id: v.id,
  kode: v.kode,
  nama: v.nama,
  tipePotongan: v.tipePotongan,
  nilai: Number(v.nilai),
  minBelanja: Number(v.minBelanja),
  maksPotongan: v.maksPotongan !== null && v.maksPotongan !== undefined ? Number(v.maksPotongan) : null,
  berlakuMulai: v.berlakuMulai,
  berlakuSampai: v.berlakuSampai,
  kuotaTotal: v.kuotaTotal,
  terpakai: v.terpakai,
  limitPerUser: v.limitPerUser,
  bolehDigabung: v.bolehDigabung,
  aktif: v.aktif,
  dibuatPada: v.dibuatPada,
});

const toRuleInput = (r: any): PricingRuleInput => ({
  id: r.id,
  nama: r.nama,
  tipe: r.tipe,
  tipePotongan: r.tipePotongan,
  nilai: Number(r.nilai),
  minQty: r.minQty,
  produkId: r.produkId,
  produkVarianId: r.produkVarianId,
  berlakuMulai: new Date(r.berlakuMulai),
  berlakuSampai: new Date(r.berlakuSampai),
  kuotaTotal: r.kuotaTotal,
  terpakai: r.terpakai,
  prioritas: r.prioritas,
  bolehDigabung: Boolean(r.bolehDigabung),
  aktif: Boolean(r.aktif),
});

const toVoucherInput = (v: any): VoucherInput => ({
  id: v.id,
  kode: v.kode,
  nama: v.nama,
  tipePotongan: v.tipePotongan,
  nilai: Number(v.nilai),
  minBelanja: Number(v.minBelanja),
  maksPotongan: v.maksPotongan !== null && v.maksPotongan !== undefined ? Number(v.maksPotongan) : null,
  berlakuMulai: new Date(v.berlakuMulai),
  berlakuSampai: new Date(v.berlakuSampai),
  kuotaTotal: v.kuotaTotal,
  terpakai: v.terpakai,
  bolehDigabung: Boolean(v.bolehDigabung),
  aktif: Boolean(v.aktif),
});

// Public promo router (/api/public/promos) — hanya info promo aktif untuk badge katalog customer
export const publicPromoRoutes = Router();

publicPromoRoutes.get('/', async (_req: Request, res: Response, next) => {
  try {
    const now = new Date();
    const [rules, vouchers] = await Promise.all([
      prisma.aturanHarga.findMany({
        where: {
          aktif: true,
          berlakuMulai: { lte: now },
          berlakuSampai: { gte: now },
        },
        include: {
          produk: { select: { id: true, namaBarang: true } },
          produkVarian: { select: { id: true, namaVarian: true } },
        },
        orderBy: [{ prioritas: 'asc' }, { dibuatPada: 'desc' }],
      }),
      prisma.voucher.findMany({
        where: {
          aktif: true,
          berlakuMulai: { lte: now },
          berlakuSampai: { gte: now },
        },
        orderBy: { dibuatPada: 'desc' },
      }),
    ]);

    res.json(
      successResponse({
        rules: rules.map(serializeRule),
        vouchers: vouchers.map(serializeVoucher),
      })
    );
  } catch (error) {
    next(error);
  }
});

// Admin & Super Admin Promo Router (/api/v1/promos)
const router = Router();
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

// GET /api/v1/promos — daftar semua aturan harga & voucher (ADMIN boleh lihat untuk POS/kasir)
router.get('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const tipe = typeof req.query.tipe === 'string' ? req.query.tipe.toUpperCase() : undefined;
    const ruleWhere: any = {};
    if (tipe && VALID_RULE_TYPES.has(tipe)) {
      ruleWhere.tipe = tipe as TipeAturanHarga;
    }

    const [rules, vouchers] = await Promise.all([
      prisma.aturanHarga.findMany({
        where: ruleWhere,
        include: {
          produk: { select: { id: true, namaBarang: true } },
          produkVarian: { select: { id: true, namaVarian: true } },
        },
        orderBy: [{ aktif: 'desc' }, { prioritas: 'asc' }, { dibuatPada: 'desc' }],
      }),
      prisma.voucher.findMany({
        orderBy: [{ aktif: 'desc' }, { dibuatPada: 'desc' }],
      }),
    ]);

    res.json(
      successResponse({
        rules: rules.map(serializeRule),
        vouchers: vouchers.map(serializeVoucher),
      })
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/promos/simulate — simulator harga live untuk Studio Promo & POS Kasir
router.post('/simulate', async (req: AuthRequest, res: Response, next) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      throw errorResponse('Minimal 1 item diperlukan untuk simulasi harga', 400);
    }

    const voucherCode =
      typeof req.body?.voucherKode === 'string'
        ? req.body.voucherKode.trim().toUpperCase()
        : '';

    const productIds: number[] = [
      ...new Set<number>(
        rawItems
          .map((it: any) => Number(it?.produkId))
          .filter((id: number) => Number.isInteger(id) && id > 0)
      ),
    ];

    const products = productIds.length
      ? await prisma.produk.findMany({
          where: { id: { in: productIds } },
          include: { varianList: true },
        })
      : [];
    const productMap = new Map(products.map((p) => [p.id, p]));

    const items: PricingItemInput[] = rawItems.map((it: any) => {
      const qty = Math.max(1, Math.min(999, Math.floor(Number(it?.qty) || 1)));
      const produkId = Number(it?.produkId) || 0;
      const produkVarianId = it?.produkVarianId ? Number(it.produkVarianId) : null;
      const prod = productMap.get(produkId);
      const variant = prod?.varianList.find((v) => v.id === produkVarianId);

      const hargaNormal =
        it?.hargaNormal !== undefined && Number.isFinite(Number(it.hargaNormal))
          ? Number(it.hargaNormal)
          : variant
            ? Number(variant.harga)
            : Number(prod?.hargaDefault ?? 0);

      const hargaMinimum =
        it?.hargaMinimum !== undefined && Number.isFinite(Number(it.hargaMinimum))
          ? Number(it.hargaMinimum)
          : variant
            ? Number(variant.hargaMinimum)
            : 0;

      return {
        produkId,
        produkVarianId,
        nama:
          typeof it?.nama === 'string' && it.nama.trim()
            ? it.nama.trim()
            : prod
              ? `${prod.namaBarang}${variant ? ` (${variant.namaVarian})` : ''}`
              : 'Item Simulasi',
        qty,
        hargaNormal,
        hargaMinimum,
      };
    });

    const dbRules = await prisma.aturanHarga.findMany({
      where: { aktif: true },
    });

    const extraRules: PricingRuleInput[] = Array.isArray(req.body?.previewRules)
      ? req.body.previewRules.map((r: any, idx: number) => ({
          id: Number(r.id) || -(idx + 1),
          nama: String(r.nama || 'Pratinjau Promo'),
          tipe: VALID_RULE_TYPES.has(String(r.tipe)) ? r.tipe : 'PROMO_PUBLIK',
          tipePotongan: VALID_DISCOUNT_KINDS.has(String(r.tipePotongan)) ? r.tipePotongan : 'PERSEN',
          nilai: Number(r.nilai) || 0,
          minQty: Number(r.minQty) || 1,
          produkId: r.produkId ? Number(r.produkId) : null,
          produkVarianId: r.produkVarianId ? Number(r.produkVarianId) : null,
          berlakuMulai: r.berlakuMulai ? new Date(r.berlakuMulai) : new Date(Date.now() - 60_000),
          berlakuSampai: r.berlakuSampai
            ? new Date(r.berlakuSampai)
            : new Date(Date.now() + 86_400_000),
          bolehDigabung: Boolean(r.bolehDigabung),
          aktif: true,
        }))
      : [];

    let voucher: VoucherInput | null = null;
    let unknownVoucherReason: string | null = null;

    if (req.body?.previewVoucher && typeof req.body.previewVoucher === 'object') {
      const pv = req.body.previewVoucher;
      voucher = {
        id: -1,
        kode: String(pv.kode || 'PREVIEW').toUpperCase(),
        nama: String(pv.nama || 'Pratinjau Voucher'),
        tipePotongan: VALID_DISCOUNT_KINDS.has(String(pv.tipePotongan)) ? pv.tipePotongan : 'NOMINAL',
        nilai: Number(pv.nilai) || 0,
        minBelanja: Number(pv.minBelanja) || 0,
        maksPotongan: pv.maksPotongan ? Number(pv.maksPotongan) : null,
        berlakuMulai: pv.berlakuMulai ? new Date(pv.berlakuMulai) : new Date(Date.now() - 60_000),
        berlakuSampai: pv.berlakuSampai
          ? new Date(pv.berlakuSampai)
          : new Date(Date.now() + 86_400_000),
        bolehDigabung: Boolean(pv.bolehDigabung),
        aktif: true,
      };
    } else if (voucherCode) {
      const found = await prisma.voucher.findUnique({ where: { kode: voucherCode } });
      if (found) {
        voucher = toVoucherInput(found);
      } else {
        unknownVoucherReason = `Kode voucher "${voucherCode}" tidak ditemukan.`;
      }
    }

    const simulation = evaluateMarketplacePricing({
      items,
      rules: [...dbRules.map(toRuleInput), ...extraRules],
      voucher,
    });

    res.json(
      successResponse({
        ...simulation,
        alasanVoucherDitolak: simulation.alasanVoucherDitolak || unknownVoucherReason,
      })
    );
  } catch (error) {
    next(error);
  }
});

// --- CRUD ATURAN HARGA (KHUSUS SUPER_ADMIN per RBAC v3.0) ---

router.post('/rules', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const nama = typeof req.body?.nama === 'string' ? req.body.nama.trim() : '';
    const tipe = typeof req.body?.tipe === 'string' ? req.body.tipe.toUpperCase() : '';
    const tipePotongan =
      typeof req.body?.tipePotongan === 'string' ? req.body.tipePotongan.toUpperCase() : '';
    const nilai = Number(req.body?.nilai);

    if (!nama) throw errorResponse('Nama promo wajib diisi.', 400);
    if (!VALID_RULE_TYPES.has(tipe)) throw errorResponse('Jenis promo tidak valid.', 400);
    if (!VALID_DISCOUNT_KINDS.has(tipePotongan)) throw errorResponse('Bentuk potongan tidak valid.', 400);
    if (!Number.isFinite(nilai) || nilai <= 0) throw errorResponse('Besar potongan harus lebih dari 0.', 400);
    if (tipePotongan === 'PERSEN' && nilai > 100) {
      throw errorResponse('Potongan persen harus antara 1% hingga 100%.', 400);
    }
    if (tipePotongan === 'NOMINAL' && nilai > MAX_NOMINAL_IDR) {
      throw errorResponse('Potongan nominal maksimal Rp 999.999.999.', 400);
    }

    const { berlakuMulai, berlakuSampai } = normalizeEffectivePromoWindow(
      req.body?.berlakuMulai,
      req.body?.berlakuSampai,
      30
    );

    const targetProdukId = req.body?.produkId ? Number(req.body.produkId) : null;
    if (
      targetProdukId &&
      prisma.produk &&
      typeof prisma.produk.findUnique === 'function'
    ) {
      const targetProd = await prisma.produk.findUnique({
        where: { id: targetProdukId },
        select: { id: true, aktif: true },
      });
      if (!targetProd || !targetProd.aktif) {
        throw errorResponse('Menu yang dipilih sudah dihapus atau tidak aktif.', 400);
      }
    }

    const created = await prisma.aturanHarga.create({
      data: {
        nama,
        tipe: tipe as TipeAturanHarga,
        tipePotongan: tipePotongan as TipePotongan,
        nilai,
        minQty: Math.max(1, Math.floor(Number(req.body?.minQty) || 1)),
        produkId: targetProdukId,
        produkVarianId: req.body?.produkVarianId ? Number(req.body.produkVarianId) : null,
        berlakuMulai,
        berlakuSampai,
        kuotaTotal: req.body?.kuotaTotal ? Math.max(1, Math.floor(Number(req.body.kuotaTotal))) : null,
        prioritas: Number.isFinite(Number(req.body?.prioritas))
          ? Math.floor(Number(req.body.prioritas))
          : 10,
        bolehDigabung: req.body?.bolehDigabung === true,
        aktif: req.body?.aktif !== false,
        dibuatOleh: req.user!.id,
      },
      include: {
        produk: { select: { id: true, namaBarang: true } },
        produkVarian: { select: { id: true, namaVarian: true } },
      },
    });

    await logManualAction(
      req.user!.id,
      'aturan_harga',
      AksiLog.TAMBAH,
      created.nama,
      `Promo dibuat: ${created.nama} (${created.tipe})`,
      created.id
    );

    res.status(201).json(successResponse(serializeRule(created)));
  } catch (error) {
    next(error);
  }
});

router.put('/rules/:id', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id), 10);
    const existing = await prisma.aturanHarga.findUnique({ where: { id } });
    if (!existing) throw errorResponse('Aturan promo tidak ditemukan', 404);

    const data: any = {};
    if (typeof req.body?.nama === 'string' && req.body.nama.trim()) data.nama = req.body.nama.trim();
    if (typeof req.body?.tipe === 'string' && VALID_RULE_TYPES.has(req.body.tipe.toUpperCase())) {
      data.tipe = req.body.tipe.toUpperCase();
    }
    if (
      typeof req.body?.tipePotongan === 'string' &&
      VALID_DISCOUNT_KINDS.has(req.body.tipePotongan.toUpperCase())
    ) {
      data.tipePotongan = req.body.tipePotongan.toUpperCase();
    }
    if (req.body?.nilai !== undefined) {
      const nilai = Number(req.body.nilai);
      const effectiveKind = (data.tipePotongan ?? existing.tipePotongan) as string;
      if (!Number.isFinite(nilai) || nilai <= 0) {
        throw errorResponse('Besar potongan harus lebih dari 0.', 400);
      }
      if (effectiveKind === 'PERSEN' && nilai > 100) {
        throw errorResponse('Potongan persen harus antara 1% hingga 100%.', 400);
      }
      if (effectiveKind === 'NOMINAL' && nilai > MAX_NOMINAL_IDR) {
        throw errorResponse('Potongan nominal maksimal Rp 999.999.999.', 400);
      }
      data.nilai = nilai;
    }
    if (req.body?.minQty !== undefined) data.minQty = Math.max(1, Math.floor(Number(req.body.minQty) || 1));
    if (req.body?.produkId !== undefined) {
      const nextProdukId = req.body.produkId ? Number(req.body.produkId) : null;
      if (
        nextProdukId &&
        prisma.produk &&
        typeof prisma.produk.findUnique === 'function'
      ) {
        const targetProd = await prisma.produk.findUnique({
          where: { id: nextProdukId },
          select: { id: true, aktif: true },
        });
        if (!targetProd || !targetProd.aktif) {
          throw errorResponse('Menu yang dipilih sudah dihapus atau tidak aktif.', 400);
        }
      }
      data.produkId = nextProdukId;
    }
    if (req.body?.produkVarianId !== undefined) {
      data.produkVarianId = req.body.produkVarianId ? Number(req.body.produkVarianId) : null;
    }
    if (req.body?.berlakuMulai || req.body?.berlakuSampai) {
      const normalizedWindow = normalizeEffectivePromoWindow(
        req.body?.berlakuMulai ?? existing.berlakuMulai,
        req.body?.berlakuSampai ?? existing.berlakuSampai,
        30
      );
      if (req.body?.berlakuMulai) data.berlakuMulai = normalizedWindow.berlakuMulai;
      if (req.body?.berlakuSampai) data.berlakuSampai = normalizedWindow.berlakuSampai;
    }
    if (req.body?.kuotaTotal !== undefined) {
      data.kuotaTotal = req.body.kuotaTotal ? Math.max(1, Math.floor(Number(req.body.kuotaTotal))) : null;
    }
    if (req.body?.prioritas !== undefined) data.prioritas = Math.floor(Number(req.body.prioritas) || 10);
    if (req.body?.bolehDigabung !== undefined) data.bolehDigabung = Boolean(req.body.bolehDigabung);
    if (req.body?.aktif !== undefined) data.aktif = Boolean(req.body.aktif);

    const updated = await prisma.aturanHarga.update({
      where: { id },
      data,
      include: {
        produk: { select: { id: true, namaBarang: true } },
        produkVarian: { select: { id: true, namaVarian: true } },
      },
    });

    await logManualAction(
      req.user!.id,
      'aturan_harga',
      AksiLog.UBAH,
      updated.nama,
      `Promo diperbarui: ${updated.nama}`,
      updated.id
    );

    res.json(successResponse(serializeRule(updated)));
  } catch (error) {
    next(error);
  }
});

router.delete('/rules/:id', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id), 10);
    const deleted = await prisma.aturanHarga.delete({ where: { id } });

    await logManualAction(
      req.user!.id,
      'aturan_harga',
      AksiLog.HAPUS,
      deleted.nama,
      `Promo dihapus: ${deleted.nama}`,
      deleted.id
    );

    res.json(successResponse({ message: 'Promo berhasil dihapus' }));
  } catch (error) {
    next(error);
  }
});

// --- CRUD VOUCHER TOKO (KHUSUS SUPER_ADMIN per RBAC v3.0) ---

router.post('/vouchers', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const kode = typeof req.body?.kode === 'string' ? req.body.kode.trim().toUpperCase().replace(/\s+/g, '') : '';
    const nama = typeof req.body?.nama === 'string' ? req.body.nama.trim() : '';
    const tipePotongan =
      typeof req.body?.tipePotongan === 'string' ? req.body.tipePotongan.toUpperCase() : '';
    const nilai = Number(req.body?.nilai);

    if (!kode || kode.length < 3) throw errorResponse('Kode voucher minimal 3 karakter.', 400);
    if (!nama) throw errorResponse('Nama voucher wajib diisi.', 400);
    if (!VALID_DISCOUNT_KINDS.has(tipePotongan)) throw errorResponse('Bentuk potongan tidak valid.', 400);
    if (!Number.isFinite(nilai) || nilai <= 0) throw errorResponse('Nilai voucher harus lebih dari 0.', 400);
    if (tipePotongan === 'PERSEN' && nilai > 100) throw errorResponse('Potongan persen harus antara 1% hingga 100%.', 400);
    if (tipePotongan === 'NOMINAL' && nilai > MAX_NOMINAL_IDR) {
      throw errorResponse('Nilai voucher maksimal Rp 999.999.999.', 400);
    }
    const minBelanja = Math.max(0, Number(req.body?.minBelanja) || 0);
    if (minBelanja > MAX_NOMINAL_IDR) {
      throw errorResponse('Minimal belanja maksimal Rp 999.999.999.', 400);
    }

    const { berlakuMulai, berlakuSampai } = normalizeEffectivePromoWindow(
      req.body?.berlakuMulai,
      req.body?.berlakuSampai,
      30
    );

    const created = await prisma.voucher.create({
      data: {
        kode,
        nama,
        tipePotongan: tipePotongan as TipePotongan,
        nilai,
        minBelanja: Math.max(0, Number(req.body?.minBelanja) || 0),
        maksPotongan: req.body?.maksPotongan ? Math.max(0, Number(req.body.maksPotongan)) : null,
        berlakuMulai,
        berlakuSampai,
        kuotaTotal: req.body?.kuotaTotal ? Math.max(1, Math.floor(Number(req.body.kuotaTotal))) : null,
        limitPerUser: Math.max(1, Math.floor(Number(req.body?.limitPerUser) || 1)),
        bolehDigabung: req.body?.bolehDigabung === true,
        aktif: req.body?.aktif !== false,
        dibuatOleh: req.user!.id,
      },
    });

    await logManualAction(
      req.user!.id,
      'voucher',
      AksiLog.TAMBAH,
      created.kode,
      `Voucher toko dibuat: ${created.kode}`,
      created.id
    );

    res.status(201).json(successResponse(serializeVoucher(created)));
  } catch (error) {
    next(error);
  }
});

router.put('/vouchers/:id', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id), 10);
    const existing = await prisma.voucher.findUnique({ where: { id } });
    if (!existing) throw errorResponse('Voucher tidak ditemukan', 404);

    const data: any = {};
    if (typeof req.body?.nama === 'string' && req.body.nama.trim()) data.nama = req.body.nama.trim();
    if (
      typeof req.body?.tipePotongan === 'string' &&
      VALID_DISCOUNT_KINDS.has(req.body.tipePotongan.toUpperCase())
    ) {
      data.tipePotongan = req.body.tipePotongan.toUpperCase();
    }
    if (req.body?.nilai !== undefined) {
      const nilai = Number(req.body.nilai);
      const effectiveKind = (data.tipePotongan ?? existing.tipePotongan) as string;
      if (!Number.isFinite(nilai) || nilai <= 0) {
        throw errorResponse('Nilai voucher harus lebih dari 0.', 400);
      }
      if (effectiveKind === 'PERSEN' && nilai > 100) {
        throw errorResponse('Potongan persen harus antara 1% hingga 100%.', 400);
      }
      if (effectiveKind === 'NOMINAL' && nilai > MAX_NOMINAL_IDR) {
        throw errorResponse('Nilai voucher maksimal Rp 999.999.999.', 400);
      }
      data.nilai = nilai;
    }
    if (req.body?.minBelanja !== undefined) {
      const mb = Math.max(0, Number(req.body.minBelanja) || 0);
      if (mb > MAX_NOMINAL_IDR) {
        throw errorResponse('Minimal belanja maksimal Rp 999.999.999.', 400);
      }
      data.minBelanja = mb;
    }
    if (req.body?.maksPotongan !== undefined) {
      data.maksPotongan = req.body.maksPotongan ? Math.max(0, Number(req.body.maksPotongan)) : null;
    }
    if (req.body?.berlakuMulai || req.body?.berlakuSampai) {
      const normalizedWindow = normalizeEffectivePromoWindow(
        req.body?.berlakuMulai ?? existing.berlakuMulai,
        req.body?.berlakuSampai ?? existing.berlakuSampai,
        30
      );
      if (req.body?.berlakuMulai) data.berlakuMulai = normalizedWindow.berlakuMulai;
      if (req.body?.berlakuSampai) data.berlakuSampai = normalizedWindow.berlakuSampai;
    }
    if (req.body?.kuotaTotal !== undefined) {
      data.kuotaTotal = req.body.kuotaTotal ? Math.max(1, Math.floor(Number(req.body.kuotaTotal))) : null;
    }
    if (req.body?.limitPerUser !== undefined) {
      data.limitPerUser = Math.max(1, Math.floor(Number(req.body.limitPerUser) || 1));
    }
    if (req.body?.bolehDigabung !== undefined) data.bolehDigabung = Boolean(req.body.bolehDigabung);
    if (req.body?.aktif !== undefined) data.aktif = Boolean(req.body.aktif);

    const updated = await prisma.voucher.update({ where: { id }, data });

    await logManualAction(
      req.user!.id,
      'voucher',
      AksiLog.UBAH,
      updated.kode,
      `Voucher diperbarui: ${updated.kode}`,
      updated.id
    );

    res.json(successResponse(serializeVoucher(updated)));
  } catch (error) {
    next(error);
  }
});

router.delete('/vouchers/:id', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id), 10);
    const deleted = await prisma.voucher.delete({ where: { id } });

    await logManualAction(
      req.user!.id,
      'voucher',
      AksiLog.HAPUS,
      deleted.kode,
      `Voucher dihapus: ${deleted.kode}`,
      deleted.id
    );

    res.json(successResponse({ message: 'Voucher berhasil dihapus' }));
  } catch (error) {
    next(error);
  }
});

export default router;
