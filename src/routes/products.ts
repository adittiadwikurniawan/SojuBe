import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { successResponse, errorResponse } from '../utils/response';
import prisma from '../utils/database';
import { logManualAction } from '../services/auditLogService';
import {
  MAX_IMAGE_SIZE_BYTES,
  isS3Configured,
  parseImageDataUri,
  uploadProductImage,
  validateImageBuffer,
  warnS3FallbackOnce,
  ParsedImage,
} from '../services/storageService';
import { AksiLog } from '@prisma/client';

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
});

const optionalImageUpload = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  upload.single('gambar')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(errorResponse('Ukuran gambar maksimal 5 MB', 400));
      }
      return next(errorResponse(err.message || 'Upload gambar tidak valid', 400));
    }
    return next(err);
  });
};

const extractIncomingImage = (req: Request, gambar: unknown): { image: ParsedImage | null; fileName?: string } => {
  if (req.file) {
    const validated = validateImageBuffer(req.file.buffer, req.file.mimetype);
    return { image: validated, fileName: req.file.originalname };
  }
  return { image: parseImageDataUri(gambar) };
};

const cleanImageName = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/[\\/]/g, '').slice(0, 255);
  return name || null;
};

const withoutImageData = <T extends { gambarData?: Uint8Array | null; gambarMime?: string | null }>(product: T) => {
  const { gambarData: _data, gambarMime: _mime, ...safeProduct } = product;
  return safeProduct;
};

const PRODUCT_SAFE_SELECT = {
  id: true,
  kode: true,
  namaBarang: true,
  varian: true,
  satuan: true,
  hargaDefault: true,
  gambar: true,
  gambarUrl: true,
  gambarNama: true,
  deskripsi: true,
  aktif: true,
  dibuatPada: true,
  varianList: {
    orderBy: { id: 'asc' as const },
    select: {
      id: true,
      produkId: true,
      namaVarian: true,
      sku: true,
      harga: true,
      hargaMinimum: true,
      stok: true,
      stokMinimum: true,
      beratGram: true,
      expiredPada: true,
      aktif: true,
    },
  },
} as const;

// All routes require authentication (ADMIN and SUPER_ADMIN per PRD Section 2)
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

// GET /products
router.get('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const { search, is_active, aktif } = req.query;
    
    const where: any = {};
    if (search) {
      where.OR = [
        { namaBarang: { contains: search as string } },
        { varian: { contains: search as string } },
        { kode: { contains: search as string } },
      ];
    }
    if (aktif !== undefined) {
      where.aktif = aktif === 'true';
    } else if (is_active !== undefined) {
      where.aktif = is_active === 'true';
    }

    const products = await prisma.produk.findMany({
      where,
      orderBy: { dibuatPada: 'desc' },
      select: PRODUCT_SAFE_SELECT,
    });

    res.json(successResponse(products));
  } catch (error) {
    next(error);
  }
});

// GET /products/:id
router.get('/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const product = await prisma.produk.findUnique({
      where: { id: parseInt(String(req.params.id)) },
      select: PRODUCT_SAFE_SELECT,
    });

    if (!product) {
      throw errorResponse('Product not found', 404);
    }

    res.json(successResponse(product));
  } catch (error) {
    next(error);
  }
});

// Mengirim gambar langsung dari kolom BLOB.
router.get('/:id/image', async (req: Request, res: Response, next) => {
  try {
    const product = await prisma.produk.findUnique({
      where: { id: parseInt(String(req.params.id)) },
      select: { gambarData: true, gambarMime: true, gambar: true },
    });
    if (!product?.gambarData || !product.gambarMime) throw errorResponse('Gambar tidak ditemukan', 404);
    res.type(product.gambarMime).set('Cache-Control', 'no-cache, must-revalidate').send(Buffer.from(product.gambarData));
  } catch (error) {
    next(error);
  }
});

// POST /products (hanya SUPER_ADMIN yang boleh menambah produk baru & menetapkan harga)
router.post('/', authorizeRoles('SUPER_ADMIN'), optionalImageUpload, async (req: AuthRequest, res: Response, next) => {
  try {
    const {
      kode,
      kode_produk,
      nama_barang,
      namaBarang,
      varian,
      satuan,
      harga_default,
      hargaDefault,
      gambar,
      gambarUrl,
      gambarNama,
      deskripsi,
    } = req.body;

    const finalKode = kode || kode_produk || `PRD${Date.now()}`;
    const finalNama = namaBarang || nama_barang;
    const { image, fileName } = extractIncomingImage(req, gambar);
    const s3Enabled = isS3Configured();

    if (!finalNama) {
      throw errorResponse('namaBarang (nama_barang) is required');
    }

    const plainGambar = !image && typeof gambar === 'string' && gambar ? gambar : null;
    const plainGambarUrl =
      !image && typeof gambarUrl === 'string' && gambarUrl
        ? gambarUrl
        : plainGambar && /^https?:\/\//i.test(plainGambar)
          ? plainGambar
          : null;

    if (image && !s3Enabled) {
      warnS3FallbackOnce();
    }

    const product = await prisma.produk.create({
      data: {
        kode: finalKode,
        namaBarang: finalNama,
        varian,
        satuan: satuan || 'pcs',
        hargaDefault: (hargaDefault ?? harga_default) || 0,
        gambar: image ? null : plainGambar ?? plainGambarUrl,
        gambarUrl: image ? null : plainGambarUrl,
        gambarNama: image ? cleanImageName(gambarNama ?? fileName) : null,
        ...(image && !s3Enabled ? { gambarData: image.data, gambarMime: image.mime } : {}),
        deskripsi,
        aktif: true,
      }
    });

    if (image) {
      if (s3Enabled) {
        const uploaded = await uploadProductImage({
          productId: product.id,
          data: image.data,
          mime: image.mime,
        });
        await prisma.produk.update({
          where: { id: product.id },
          data: {
            gambarUrl: uploaded.url,
            gambar: uploaded.url,
            gambarData: null,
            gambarMime: null,
          },
        });
        product.gambarUrl = uploaded.url;
        product.gambar = uploaded.url;
        product.gambarData = null;
        product.gambarMime = null;
      } else {
        const imagePath = `/api/public/products/${product.id}/image?v=${Date.now()}`;
        await prisma.produk.update({ where: { id: product.id }, data: { gambar: imagePath, gambarUrl: null } });
        product.gambar = imagePath;
        product.gambarUrl = null;
      }
    }
    await logManualAction(
      req.user!.id,
      'produk',
      AksiLog.TAMBAH,
      product.namaBarang,
      `Product created: ${product.namaBarang}`,
      product.id,
      undefined,
      withoutImageData(product)
    );
    res.json(successResponse(withoutImageData(product)));
  } catch (error) {
    next(error);
  }
});

// PUT /products/:id
router.put('/:id', optionalImageUpload, async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id));
    const {
      kode,
      kode_produk,
      nama_barang,
      namaBarang,
      varian,
      satuan,
      harga_default,
      hargaDefault,
      gambar,
      gambarUrl,
      gambarNama,
      deskripsi,
      aktif,
      is_active
    } = req.body;

    const existing = await prisma.produk.findUnique({
      where: { id },
      select: PRODUCT_SAFE_SELECT,
    });
    if (!existing) {
      throw errorResponse('Product not found', 404);
    }

    const incomingPriceRaw = hargaDefault !== undefined ? hargaDefault : harga_default;
    if (req.user?.role === 'ADMIN' && incomingPriceRaw !== undefined && incomingPriceRaw !== '') {
      const incomingPrice = Number(incomingPriceRaw);
      const currentPrice = Number(existing.hargaDefault);
      if (!Number.isFinite(incomingPrice) || incomingPrice !== currentPrice) {
        throw errorResponse('Admin tidak memiliki izin mengubah harga produk. Hubungi Super Admin.', 403);
      }
    }

    const updateData: any = {};
    if (kode || kode_produk) updateData.kode = kode || kode_produk;
    if (namaBarang || nama_barang) updateData.namaBarang = namaBarang || nama_barang;
    if (varian !== undefined) updateData.varian = varian;
    if (satuan !== undefined) updateData.satuan = satuan;
    if (req.user?.role !== 'ADMIN' && (hargaDefault !== undefined || harga_default !== undefined)) {
      updateData.hargaDefault = hargaDefault ?? harga_default;
    }

    if (req.file || gambar !== undefined) {
      const { image, fileName } = extractIncomingImage(req, gambar);
      if (image) {
        if (isS3Configured()) {
          const uploaded = await uploadProductImage({
            productId: id,
            data: image.data,
            mime: image.mime,
          });
          updateData.gambarUrl = uploaded.url;
          updateData.gambar = uploaded.url;
          updateData.gambarData = null;
          updateData.gambarMime = null;
          updateData.gambarNama = cleanImageName(gambarNama ?? fileName);
        } else {
          warnS3FallbackOnce();
          updateData.gambar = `/api/public/products/${id}/image?v=${Date.now()}`;
          updateData.gambarUrl = null;
          updateData.gambarData = image.data;
          updateData.gambarMime = image.mime;
          updateData.gambarNama = cleanImageName(gambarNama ?? fileName);
        }
      } else if (gambar === '') {
        updateData.gambar = null;
        updateData.gambarUrl = null;
        updateData.gambarData = null;
        updateData.gambarMime = null;
        updateData.gambarNama = null;
      } else if (gambar !== undefined) {
        updateData.gambar = gambar;
        if (typeof gambar === 'string' && /^https?:\/\//i.test(gambar)) {
          updateData.gambarUrl = gambar;
        }
      }
    } else if (gambarUrl !== undefined) {
      updateData.gambarUrl = gambarUrl || null;
      if (gambarUrl) {
        updateData.gambar = gambarUrl;
      }
    }

    if (gambarNama !== undefined && gambar !== undefined && gambar !== '') {
      updateData.gambarNama = cleanImageName(gambarNama);
    }
    if (deskripsi !== undefined) updateData.deskripsi = deskripsi;
    if (aktif !== undefined || is_active !== undefined) {
      const rawAktif = aktif !== undefined ? aktif : is_active;
      updateData.aktif = rawAktif === true || rawAktif === 'true';
    }

    const product = await prisma.produk.update({
      where: { id },
      data: updateData
    });

    // Log audit
    await logManualAction(
      req.user!.id,
      'produk',
      AksiLog.UBAH,
      product.namaBarang,
      `Product updated: ${product.namaBarang}`,
      product.id,
      existing,
      withoutImageData(product)
    );

    res.json(successResponse(withoutImageData(product)));
  } catch (error) {
    next(error);
  }
});

// DELETE /products/:id (soft delete — hanya SUPER_ADMIN)
router.delete('/:id', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const id = parseInt(String(req.params.id));
    
    const product = await prisma.produk.update({
      where: { id },
      data: { aktif: false }
    });

    // Log audit
    await logManualAction(
      req.user!.id,
      'produk',
      AksiLog.HAPUS,
      product.namaBarang,
      `Product soft deleted: ${product.namaBarang}`,
      product.id
    );

    res.json(successResponse({ message: 'Product deleted successfully' }));
  } catch (error) {
    next(error);
  }
});

// Helper: sinkronkan string Produk.varian dari daftar ProdukVarian aktif
async function syncProductVariantString(produkId: number): Promise<void> {
  const activeVariants = await prisma.produkVarian.findMany({
    where: { produkId, aktif: true },
    orderBy: { id: 'asc' },
    select: { namaVarian: true },
  });
  const names = activeVariants
    .map((v) => v.namaVarian.trim())
    .filter((n) => n && n.toLowerCase() !== 'reguler');
  await prisma.produk.update({
    where: { id: produkId },
    data: { varian: names.length > 0 ? names.join(', ') : null },
  });
}

// GET /products/:id/variants — daftar varian & stok (ADMIN + SUPER_ADMIN)
router.get('/:id/variants', async (req: AuthRequest, res: Response, next) => {
  try {
    const produkId = parseInt(String(req.params.id), 10);
    const variants = await prisma.produkVarian.findMany({
      where: { produkId },
      orderBy: { id: 'asc' },
    });
    res.json(
      successResponse(
        variants.map((v) => ({
          ...v,
          harga: Number(v.harga),
          hargaMinimum: Number(v.hargaMinimum),
        }))
      )
    );
  } catch (error) {
    next(error);
  }
});

// POST /products/:id/variants — tambah varian baru & harga minimum (hanya SUPER_ADMIN)
router.post('/:id/variants', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const produkId = parseInt(String(req.params.id), 10);
    const product = await prisma.produk.findUnique({ where: { id: produkId } });
    if (!product) throw errorResponse('Produk tidak ditemukan', 404);

    const namaVarian = typeof req.body?.namaVarian === 'string' ? req.body.namaVarian.trim() : '';
    const harga = Number(req.body?.harga);
    const hargaMinimum =
      req.body?.hargaMinimum !== undefined ? Number(req.body.hargaMinimum) : Math.round(harga * 0.8);

    if (!namaVarian) throw errorResponse('Nama varian wajib diisi', 400);
    if (!Number.isFinite(harga) || harga < 0) throw errorResponse('Harga varian tidak valid', 400);
    if (!Number.isFinite(hargaMinimum) || hargaMinimum < 0 || hargaMinimum > harga) {
      throw errorResponse('Harga minimum harus antara Rp 0 dan harga jual varian', 400);
    }

    const created = await prisma.produkVarian.create({
      data: {
        produkId,
        namaVarian,
        sku: typeof req.body?.sku === 'string' && req.body.sku.trim() ? req.body.sku.trim() : null,
        harga,
        hargaMinimum,
        stok: Math.max(0, Math.floor(Number(req.body?.stok) || 0)),
        stokMinimum: Math.max(0, Math.floor(Number(req.body?.stokMinimum) || 5)),
        beratGram: req.body?.beratGram ? Math.max(0, Math.floor(Number(req.body.beratGram))) : null,
        expiredPada: req.body?.expiredPada ? new Date(req.body.expiredPada) : null,
        aktif: req.body?.aktif !== false,
      },
    });

    await syncProductVariantString(produkId);
    await logManualAction(
      req.user!.id,
      'produk_varian',
      AksiLog.TAMBAH,
      `${product.namaBarang} - ${created.namaVarian}`,
      `Varian baru ditambahkan: ${created.namaVarian} (Rp${harga.toLocaleString('id-ID')})`,
      created.id
    );

    res.status(201).json(
      successResponse({
        ...created,
        harga: Number(created.harga),
        hargaMinimum: Number(created.hargaMinimum),
      })
    );
  } catch (error) {
    next(error);
  }
});

// PUT /products/:id/variants/:variantId — update varian (ADMIN diblokir 403 bila mengubah harga/hargaMinimum)
router.put('/:id/variants/:variantId', async (req: AuthRequest, res: Response, next) => {
  try {
    const produkId = parseInt(String(req.params.id), 10);
    const variantId = parseInt(String(req.params.variantId), 10);
    const existing = await prisma.produkVarian.findFirst({
      where: { id: variantId, produkId },
    });
    if (!existing) throw errorResponse('Varian produk tidak ditemukan', 404);

    const isSuperAdmin = req.user?.role === 'SUPER_ADMIN';
    const nextHarga = req.body?.harga !== undefined ? Number(req.body.harga) : undefined;
    const nextMin = req.body?.hargaMinimum !== undefined ? Number(req.body.hargaMinimum) : undefined;

    if (!isSuperAdmin) {
      const hargaChanged = nextHarga !== undefined && Number(existing.harga) !== nextHarga;
      const minChanged = nextMin !== undefined && Number(existing.hargaMinimum) !== nextMin;
      if (hargaChanged || minChanged) {
        throw errorResponse('Hanya Super Admin yang dapat mengubah harga atau harga minimum varian', 403);
      }
    }

    const finalHarga = nextHarga !== undefined ? nextHarga : Number(existing.harga);
    const finalMin = nextMin !== undefined ? nextMin : Number(existing.hargaMinimum);
    if (finalHarga < 0 || finalMin < 0 || finalMin > finalHarga) {
      throw errorResponse('Harga minimum tidak boleh melebihi harga jual varian', 400);
    }

    const updated = await prisma.produkVarian.update({
      where: { id: variantId },
      data: {
        ...(typeof req.body?.namaVarian === 'string' && req.body.namaVarian.trim()
          ? { namaVarian: req.body.namaVarian.trim() }
          : {}),
        ...(req.body?.sku !== undefined
          ? { sku: typeof req.body.sku === 'string' && req.body.sku.trim() ? req.body.sku.trim() : null }
          : {}),
        ...(isSuperAdmin && nextHarga !== undefined ? { harga: nextHarga } : {}),
        ...(isSuperAdmin && nextMin !== undefined ? { hargaMinimum: nextMin } : {}),
        ...(req.body?.stok !== undefined ? { stok: Math.max(0, Math.floor(Number(req.body.stok) || 0)) } : {}),
        ...(req.body?.stokMinimum !== undefined
          ? { stokMinimum: Math.max(0, Math.floor(Number(req.body.stokMinimum) || 0)) }
          : {}),
        ...(req.body?.beratGram !== undefined
          ? { beratGram: req.body.beratGram ? Math.max(0, Math.floor(Number(req.body.beratGram))) : null }
          : {}),
        ...(req.body?.expiredPada !== undefined
          ? { expiredPada: req.body.expiredPada ? new Date(req.body.expiredPada) : null }
          : {}),
        ...(req.body?.aktif !== undefined ? { aktif: Boolean(req.body.aktif) } : {}),
      },
    });

    await syncProductVariantString(produkId);
    res.json(
      successResponse({
        ...updated,
        harga: Number(updated.harga),
        hargaMinimum: Number(updated.hargaMinimum),
      })
    );
  } catch (error) {
    next(error);
  }
});

// PATCH /products/:id/variants/:variantId/stock — penyesuaian stok cepat (ADMIN + SUPER_ADMIN)
router.patch('/:id/variants/:variantId/stock', async (req: AuthRequest, res: Response, next) => {
  try {
    const produkId = parseInt(String(req.params.id), 10);
    const variantId = parseInt(String(req.params.variantId), 10);
    const existing = await prisma.produkVarian.findFirst({
      where: { id: variantId, produkId },
    });
    if (!existing) throw errorResponse('Varian produk tidak ditemukan', 404);

    let nextStok = existing.stok;
    if (req.body?.delta !== undefined) {
      nextStok = Math.max(0, existing.stok + Math.floor(Number(req.body.delta) || 0));
    } else if (req.body?.stok !== undefined) {
      nextStok = Math.max(0, Math.floor(Number(req.body.stok) || 0));
    } else {
      throw errorResponse('Nilai stok atau delta wajib diisi', 400);
    }

    const updated = await prisma.produkVarian.update({
      where: { id: variantId },
      data: {
        stok: nextStok,
        ...(req.body?.expiredPada !== undefined
          ? { expiredPada: req.body.expiredPada ? new Date(req.body.expiredPada) : null }
          : {}),
      },
    });

    await logManualAction(
      req.user!.id,
      'produk_varian',
      AksiLog.UBAH,
      updated.namaVarian,
      `Stok varian ${updated.namaVarian} diubah: ${existing.stok} -> ${nextStok}`,
      updated.id
    );

    res.json(
      successResponse({
        ...updated,
        harga: Number(updated.harga),
        hargaMinimum: Number(updated.hargaMinimum),
      })
    );
  } catch (error) {
    next(error);
  }
});

// DELETE /products/:id/variants/:variantId — hapus varian (hanya SUPER_ADMIN)
router.delete('/:id/variants/:variantId', authorizeRoles('SUPER_ADMIN'), async (req: AuthRequest, res: Response, next) => {
  try {
    const produkId = parseInt(String(req.params.id), 10);
    const variantId = parseInt(String(req.params.variantId), 10);
    const existing = await prisma.produkVarian.findFirst({
      where: { id: variantId, produkId },
    });
    if (!existing) throw errorResponse('Varian produk tidak ditemukan', 404);

    await prisma.produkVarian.delete({ where: { id: variantId } });
    await syncProductVariantString(produkId);

    res.json(successResponse({ message: 'Varian produk berhasil dihapus' }));
  } catch (error) {
    next(error);
  }
});

export default router;
