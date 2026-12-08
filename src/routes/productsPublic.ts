import { Router, Request, Response } from 'express';
import { successResponse, errorResponse } from '../utils/response';
import prisma from '../utils/database';
import {
  computePublicProductPromo,
  toPricingRuleInput,
} from '../services/customerPricingService';
import { getProductImageObject } from '../services/storageService';

const router = Router();

const PUBLIC_PRODUCT_SELECT = {
  id: true,
  kode: true,
  namaBarang: true,
  varian: true,
  satuan: true,
  hargaDefault: true,
  gambar: true,
  gambarUrl: true,
  deskripsi: true,
  aktif: true,
  dibuatPada: true,
  varianList: {
    where: { aktif: true },
    orderBy: { id: 'asc' as const },
    select: {
      id: true,
      namaVarian: true,
      harga: true,
      hargaMinimum: true,
      aktif: true,
    },
  },
};

function sanitizePublicProduct(
  product: any,
  promoRules: ReturnType<typeof toPricingRuleInput>[],
  now: Date
) {
  const promo = computePublicProductPromo(product, promoRules, now);
  return {
    ...product,
    varianList: Array.isArray(product.varianList)
      ? product.varianList.map(({ hargaMinimum: _hidden, ...safeVariant }: any) => safeVariant)
      : [],
    promo,
  };
}

async function loadActivePublicPromoRules(now: Date) {
  if (!prisma.aturanHarga || typeof prisma.aturanHarga.findMany !== 'function') {
    return [];
  }
  const activeRules = await prisma.aturanHarga.findMany({
    where: {
      aktif: true,
      tipe: { in: ['FLASH_SALE', 'PROMO_PUBLIK', 'GROSIR'] },
      berlakuMulai: { lte: now },
      berlakuSampai: { gte: now },
    },
    orderBy: [{ prioritas: 'asc' }, { dibuatPada: 'desc' }],
  });
  return Array.isArray(activeRules) ? activeRules.map(toPricingRuleInput) : [];
}

// GET /public/products - Public endpoint to get active products
router.get('/', async (req: Request, res: Response, next) => {
  try {
    const { search } = req.query;

    const where: any = { aktif: true };
    if (search) {
      where.OR = [
        { namaBarang: { contains: search as string } },
        { varian: { contains: search as string } },
        { kode: { contains: search as string } },
      ];
    }

    const now = new Date();
    const [products, ruleInputs] = await Promise.all([
      prisma.produk.findMany({
        where,
        orderBy: { dibuatPada: 'desc' },
        select: PUBLIC_PRODUCT_SELECT,
      }),
      loadActivePublicPromoRules(now),
    ]);

    const enriched = products.map((product) => sanitizePublicProduct(product, ruleInputs, now));

    res.json(successResponse(enriched));
  } catch (error) {
    next(error);
  }
});

// GET /public/products/media/products/:filename - Proxy gambar R2/S3 agar tidak terkena blokir DNS ISP
router.get('/media/products/:filename', async (req: Request, res: Response, next) => {
  try {
    const filename = String(req.params.filename || '').trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      throw errorResponse('Nama file tidak valid', 400);
    }
    const object = await getProductImageObject(`products/${filename}`);
    if (!object) {
      throw errorResponse('Gambar tidak ditemukan', 404);
    }
    res
      .type(object.mime)
      .set('Cache-Control', 'public, max-age=31536000, immutable')
      .send(object.data);
  } catch (error) {
    next(error);
  }
});

// GET /public/products/:id - Public endpoint to get product by ID
router.get('/:id', async (req: Request, res: Response, next) => {
  try {
    const now = new Date();
    const [product, ruleInputs] = await Promise.all([
      prisma.produk.findUnique({
        where: { id: parseInt(String(req.params.id)) },
        select: PUBLIC_PRODUCT_SELECT,
      }),
      loadActivePublicPromoRules(now),
    ]);

    if (!product) {
      throw errorResponse('Product not found', 404);
    }

    if (!product.aktif) {
      throw errorResponse('Product is not available', 404);
    }

    res.json(successResponse(sanitizePublicProduct(product, ruleInputs, now)));
  } catch (error) {
    next(error);
  }
});

// GET /public/products/:id/image
router.get('/:id/image', async (req: Request, res: Response, next) => {
  try {
    const product = await prisma.produk.findUnique({
      where: { id: parseInt(String(req.params.id)) },
      select: { gambarData: true, gambarMime: true, aktif: true },
    });
    if (!product?.gambarData || !product.gambarMime || !product.aktif) {
      throw errorResponse('Gambar tidak ditemukan', 404);
    }
    res.type(product.gambarMime).set('Cache-Control', 'no-cache, must-revalidate').send(Buffer.from(product.gambarData));
  } catch (error) {
    next(error);
  }
});

export default router;
