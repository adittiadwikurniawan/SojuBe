import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { successResponse, errorResponse } from '../utils/response';
import prisma from '../utils/database';
import { logManualAction } from '../services/auditLogService';
import { AksiLog } from '@prisma/client';
import {
  MAX_IMAGE_SIZE_BYTES,
  StorageValidationError,
  parseImageDataUri,
  uploadBannerImage,
} from '../services/storageService';

const router = Router();

const bannerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
});

const optionalBannerUpload = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  bannerUpload.single('gambar')(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(errorResponse('Ukuran gambar banner maksimal 5 MB', 400));
      }
      return next(errorResponse(err.message || 'Upload gambar banner tidak valid', 400));
    }
    return next(err);
  });
};

router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

// POST /cms/banners/upload — Upload foto banner slider beranda ke R2/S3 (mengembalikan URL proxy aman)
router.post('/banners/upload', optionalBannerUpload, async (req: AuthRequest, res: Response, next) => {
  try {
    let buffer: Buffer | null = null;
    let mime: string | undefined;

    if (req.file?.buffer) {
      buffer = req.file.buffer;
      mime = req.file.mimetype;
    } else if (typeof req.body?.gambar === 'string' && req.body.gambar.trim().startsWith('data:')) {
      const parsed = parseImageDataUri(req.body.gambar.trim());
      if (!parsed) {
        throw errorResponse('Format gambar banner tidak valid. Gunakan PNG, JPG, atau WebP.', 400);
      }
      buffer = parsed.data;
      mime = parsed.mime;
    }

    if (!buffer) {
      throw errorResponse('File gambar banner wajib diunggah (PNG, JPG, atau WebP, maks 5 MB).', 400);
    }

    const uploaded = await uploadBannerImage({ data: buffer, mime });

    await logManualAction(
      req.user!.id,
      'cms_content',
      AksiLog.TAMBAH,
      uploaded.filename,
      `Upload foto banner slider: ${uploaded.key}`
    );

    res.status(201).json(
      successResponse({
        key: uploaded.key,
        filename: uploaded.filename,
        url: uploaded.proxyUrl,
        directUrl: uploaded.url,
        mime: uploaded.mime,
        size: uploaded.size,
      })
    );
  } catch (error) {
    if (error instanceof StorageValidationError) {
      return next(errorResponse(error.message, error.status));
    }
    next(error);
  }
});


// ================= CMS CONTENT =================
// Untuk headline beranda, konten tentang kami, dll

// GET /cms/content
router.get('/content', async (req: AuthRequest, res: Response, next) => {
  try {
    const { key, aktif } = req.query;
    const where: any = {};
    if (key) where.key = Array.isArray(key) ? key[0] : key;
    if (aktif !== undefined) where.aktif = aktif === 'true';

    const content = await prisma.cmsContent.findMany({
      where,
      orderBy: { key: 'asc' },
    });
    res.json(successResponse(content));
  } catch (error) {
    next(error);
  }
});

// GET /cms/content/:key
router.get('/content/:key', async (req: AuthRequest, res: Response, next) => {
  try {
    const { key } = req.params;
    const content = await prisma.cmsContent.findUnique({
      where: { key: Array.isArray(key) ? key[0] : key },
    });
    if (!content) throw errorResponse('Konten tidak ditemukan', 404);
    res.json(successResponse(content));
  } catch (error) {
    next(error);
  }
});

// POST /cms/content
router.post('/content', async (req: AuthRequest, res: Response, next) => {
  try {
    const { key, judul, sub_judul, subJudul, konten, aktif } = req.body;

    if (!key || !judul) {
      throw errorResponse('key dan judul wajib diisi');
    }

    // @ts-ignore - Prisma client needs to be regenerated after schema update
    const existing = await prisma.cmsContent.findUnique({ where: { key } });
    if (existing) throw errorResponse(`Key "${key}" sudah dipakai`, 409);

    // @ts-ignore - Prisma client needs to be regenerated after schema update
    const content = await prisma.cmsContent.create({
      data: {
        key,
        judul,
        subJudul: subJudul || sub_judul,
        konten,
        aktif: aktif !== undefined ? aktif : true,
        dibuatOleh: req.user!.id,
      },
    });

    await logManualAction(
      req.user!.id,
      'cms_content',
      AksiLog.TAMBAH,
      content.judul,
      `CMS content baru: ${content.key}`,
      content.id,
      undefined,
      content
    );

    res.json(successResponse(content));
  } catch (error) {
    next(error);
  }
});

// PUT /cms/content/:key
router.put('/content/:key', async (req: AuthRequest, res: Response, next) => {
  try {
    const { key } = req.params;
    const keyStr = Array.isArray(key) ? key[0] : key;
    const before = await prisma.cmsContent.findUnique({ where: { key: keyStr } });

    const { judul, sub_judul, subJudul, konten, aktif } = req.body;
    let updated;

    if (!before) {
      updated = await prisma.cmsContent.create({
        data: {
          key: keyStr,
          judul: judul || keyStr,
          subJudul: subJudul ?? sub_judul ?? null,
          konten: konten ?? null,
          aktif: aktif !== undefined ? aktif : true,
          dibuatOleh: req.user!.id,
        },
      });

      await logManualAction(
        req.user!.id,
        'cms_content',
        AksiLog.TAMBAH,
        updated.judul,
        `CMS content dibuat: ${updated.key}`,
        updated.id,
        undefined,
        updated
      );
    } else {
      const data: any = {};
      if (judul !== undefined) data.judul = judul;
      if ((subJudul ?? sub_judul) !== undefined) data.subJudul = subJudul ?? sub_judul;
      if (konten !== undefined) data.konten = konten;
      if (aktif !== undefined) data.aktif = aktif;

      updated = await prisma.cmsContent.update({
        where: { key: keyStr },
        data
      });

      await logManualAction(
        req.user!.id,
        'cms_content',
        AksiLog.UBAH,
        updated.judul,
        `CMS content diubah: ${updated.key}`,
        updated.id,
        before,
        updated
      );
    }

    res.json(successResponse(updated));
  } catch (error) {
    next(error);
  }
});

// DELETE /cms/content/:key
router.delete('/content/:key', async (req: AuthRequest, res: Response, next) => {
  try {
    const { key } = req.params;
    // @ts-ignore - Prisma client needs to be regenerated after schema update
    const content = await prisma.cmsContent.findUnique({ where: { key } });
    if (!content) throw errorResponse('Konten tidak ditemukan', 404);

    // @ts-ignore - Prisma client needs to be regenerated after schema update
    await prisma.cmsContent.delete({ where: { key } });

    await logManualAction(
      req.user!.id,
      'cms_content',
      AksiLog.HAPUS,
      content.judul,
      `CMS content dihapus: ${content.key}`,
      content.id,
      content,
      undefined
    );

    res.json(successResponse({ message: 'Konten dihapus' }));
  } catch (error) {
    next(error);
  }
});

export default router;
