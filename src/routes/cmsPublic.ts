import { Router, Request, Response } from 'express';
import { successResponse, errorResponse } from '../utils/response';
import prisma from '../utils/database';
import {
  getAvatarImageObject,
  getBannerImageObject,
  StorageValidationError,
} from '../services/storageService';

const router = Router();

// ================= PUBLIC CMS BANNER MEDIA PROXY =================
// GET /public/cms/media/banners/:filename — Proxy gambar banner R2/S3 anti-blokir DNS ISP
router.get('/media/banners/:filename', async (req: Request, res: Response, next) => {
  try {
    const filename = String(req.params.filename || '').trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      throw errorResponse('Nama file banner tidak valid', 400);
    }
    const object = await getBannerImageObject(`banners/${filename}`);
    if (!object) {
      throw errorResponse('Gambar banner tidak ditemukan', 404);
    }
    res
      .type(object.mime)
      .set('Cache-Control', 'public, max-age=31536000, immutable')
      .send(object.data);
  } catch (error) {
    if (error instanceof StorageValidationError) {
      return next(errorResponse(error.message, error.status));
    }
    next(error);
  }
});

// GET /public/cms/media/avatars/:filename — Proxy foto profil admin/super admin dari R2
router.get('/media/avatars/:filename', async (req: Request, res: Response, next) => {
  try {
    const filename = String(req.params.filename || '').trim();
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      throw errorResponse('Nama file avatar tidak valid', 400);
    }
    const object = await getAvatarImageObject(`avatars/${filename}`);
    if (!object) {
      throw errorResponse('Foto profil tidak ditemukan', 404);
    }
    res
      .type(object.mime)
      .set('Cache-Control', 'public, max-age=86400')
      .send(object.data);
  } catch (error) {
    if (error instanceof StorageValidationError) {
      return next(errorResponse(error.message, error.status));
    }
    next(error);
  }
});

// ================= PUBLIC CMS CONTENT =================
// Tanpa authentication - untuk customer page

// GET /public/cms/content
router.get('/content', async (req: any, res: Response, next) => {
  try {
    const { key } = req.query;
    const where: any = { aktif: true };
    if (key) where.key = key as string;

    const content = await prisma.cmsContent.findMany({
      where,
      orderBy: { key: 'asc' },
    });
    res.json(successResponse(content));
  } catch (error) {
    next(error);
  }
});

// GET /public/cms/content/:key
router.get('/content/:key', async (req: any, res: Response, next) => {
  try {
    const { key } = req.params;
    const content = await prisma.cmsContent.findUnique({
      where: { key },
    });
    if (!content) {
      // Return default content instead of 404
      if (key === 'tentang_kami') {
        res.json(successResponse({
          key: 'tentang_kami',
          judul: 'Tentang Kami',
          subJudul: 'Kualitas dan Kepercayaan',
          konten: 'Buku Dapur hadir untuk memenuhi kebutuhan makanan Anda dengan kualitas terbaik. Kami menyediakan berbagai pilihan frozen food dan makanan siap saji yang lezat dan praktis.',
          aktif: true,
        }));
        return;
      }
      if (key === 'kontak') {
        res.json(successResponse({
          key: 'kontak',
          judul: '+62 812 3456 7890',
          subJudul: 'info@bukudapur.com',
          konten: 'Jl. Contoh No. 123\nKota, Provinsi 12345',
          aktif: true,
        }));
        return;
      }
      if (key === 'produk_unggulan') {
        res.json(successResponse({
          key: 'produk_unggulan',
          judul: 'Produk Unggulan',
          subJudul: 'Maksimal 5 produk',
          konten: '[]',
          aktif: true,
        }));
        return;
      }
      if (key === 'hero_banners') {
        res.json(successResponse({
          key: 'hero_banners',
          judul: 'Banner Slider Beranda',
          subJudul: 'Foto slider promosi beranda customer',
          konten: '[]',
          aktif: true,
        }));
        return;
      }
      res.json(successResponse({
        key,
        judul: 'Selamat Datang di SOJU FnB',
        subJudul: 'Frozen Food & Siap Saji Terbaik',
        konten: '',
        aktif: true,
      }));
      return;
    }
    res.json(successResponse(content));
  } catch (error) {
    next(error);
  }
});

export default router;
