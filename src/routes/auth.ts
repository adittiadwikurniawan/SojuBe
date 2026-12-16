import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { AksiLog } from '@prisma/client';
import {
  AuthServiceError,
  login,
  requestPasswordReset,
  resetPassword,
} from '../services/authService';
import {
  issueRefreshSession,
  revokeAllSessionsForTarget,
  revokeRefreshSession,
  rotateRefreshSession,
  SessionServiceError,
  signAdminAccessToken,
} from '../services/sessionService';
import {
  clearAdminAuthCookies,
  getAdminRefreshTokenFromRequest,
  setAdminAuthCookies,
  setCustomerAuthCookies,
} from '../utils/authCookies';
import {
  CustomerAuthServiceError,
  loginCustomer,
  requestCustomerPasswordReset,
} from '../services/customerAuthService';
import { authenticate, AuthRequest } from '../middleware/auth';
import { logManualAction } from '../services/auditLogService';
import {
  MAX_IMAGE_SIZE_BYTES,
  StorageValidationError,
  parseImageDataUri,
  uploadAvatarImage,
} from '../services/storageService';
import { successResponse, errorResponse } from '../utils/response';
import prisma from '../utils/database';
import bcrypt from 'bcrypt';

const router = Router();
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
});

const optionalAvatarUpload = (req: Request, res: Response, next: NextFunction) => {
  if (!req.is('multipart/form-data')) {
    return next();
  }
  avatarUpload.fields([
    { name: 'gambar', maxCount: 1 },
    { name: 'avatar', maxCount: 1 },
    { name: 'file', maxCount: 1 },
  ])(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(errorResponse('Ukuran foto profil maksimal 5 MB', 400));
      }
      return next(errorResponse(err.message || 'Upload foto profil tidak valid', 400));
    }
    return next(err);
  });
};

const PROFILE_USER_SELECT = {
  id: true,
  nama: true,
  email: true,
  noTelepon: true,
  fotoProfilUrl: true,
  peran: true,
  aktif: true,
  terakhirMasukPada: true,
  dibuatPada: true,
} as const;

const mapServiceError = (error: unknown) => {
  if (error instanceof AuthServiceError || error instanceof SessionServiceError) {
    return errorResponse(error.message, error.status);
  }
  return error;
};

// POST /auth/unified-login (deteksi otomatis SUPER_ADMIN / ADMIN / CUSTOMER dari email)
router.post('/unified-login', async (req: Request, res: Response, next) => {
  try {
    const emailRaw = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const email = emailRaw.trim().toLowerCase();

    if (!email || !password) {
      throw errorResponse('Email dan password wajib diisi', 400);
    }

    const userAgent = req.get('user-agent') || null;
    const ipAddress = req.ip || null;

    // 1. Cek akun staff (Pengguna: SUPER_ADMIN / ADMIN)
    const staff = await prisma.pengguna.findUnique({ where: { email } });
    if (staff) {
      const isValidStaffPassword = await bcrypt.compare(password, staff.passwordHash);
      if (isValidStaffPassword) {
        if (!staff.aktif) {
          throw errorResponse('Akun admin dinonaktifkan. Hubungi Super Admin.', 403);
        }

        const terakhirMasukPada = new Date();
        await prisma.pengguna.update({
          where: { id: staff.id },
          data: { terakhirMasukPada },
        });

        const token = signAdminAccessToken(staff.id, staff.email);
        const session = await issueRefreshSession({
          targetType: 'ADMIN',
          targetId: staff.id,
          userAgent,
          ipAddress,
        });

        // Pertahankan cookie customer agar tab Admin dan Pelanggan tidak saling logout
        setAdminAuthCookies(res, {
          accessToken: token,
          refreshToken: session.refreshToken,
        });

        res.json(
          successResponse({
            portal: 'ADMIN' as const,
            role: staff.peran,
            token,
            refreshToken: session.refreshToken,
            user: {
              id: staff.id,
              nama: staff.nama,
              email: staff.email,
              noTelepon: staff.noTelepon ?? null,
              fotoProfilUrl: staff.fotoProfilUrl ?? null,
              peran: staff.peran,
              aktif: staff.aktif,
              terakhirMasukPada,
            },
          })
        );
        return;
      }
    }

    // 2. Cek akun pelanggan (Pelanggan: CUSTOMER)
    const customerResult = await loginCustomer({
      email,
      password,
      userAgent,
      ipAddress,
    });

    // Pertahankan cookie admin agar tab Pelanggan dan Admin tidak saling logout
    setCustomerAuthCookies(res, {
      accessToken: customerResult.token,
      refreshToken: customerResult.refreshToken,
    });

    res.json(
      successResponse({
        portal: 'CUSTOMER' as const,
        role: 'CUSTOMER' as const,
        token: customerResult.token,
        refreshToken: customerResult.refreshToken,
        customer: customerResult.customer,
      })
    );
  } catch (error) {
    if (error instanceof CustomerAuthServiceError) {
      next(errorResponse(error.message, error.status));
      return;
    }
    next(mapServiceError(error));
  }
});

// POST /auth/login
router.post('/login', async (req: Request, res: Response, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email.trim() || !password) {
      throw errorResponse('Email dan password wajib diisi', 400);
    }

    const result = await login({
      email,
      password,
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });

    setAdminAuthCookies(res, {
      accessToken: result.token,
      refreshToken: result.refreshToken,
    });

    res.json(successResponse(result));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /auth/refresh
router.post('/refresh', async (req: Request, res: Response, next) => {
  try {
    const rawRefreshToken = getAdminRefreshTokenFromRequest(req);
    if (!rawRefreshToken) {
      clearAdminAuthCookies(res);
      throw errorResponse('Refresh token tidak ditemukan. Silakan login kembali.', 401);
    }

    const rotated = await rotateRefreshSession({
      rawToken: rawRefreshToken,
      targetType: 'ADMIN',
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });

    setAdminAuthCookies(res, {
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
    clearAdminAuthCookies(res);
    next(mapServiceError(error));
  }
});

// POST /auth/logout
router.post('/logout', async (req: Request, res: Response, next) => {
  try {
    const rawRefreshToken = getAdminRefreshTokenFromRequest(req);
    await revokeRefreshSession(rawRefreshToken);
    clearAdminAuthCookies(res);
    res.status(200).json(successResponse(null, 'Berhasil keluar dan sesi telah dicabut'));
  } catch (error) {
    clearAdminAuthCookies(res);
    next(mapServiceError(error));
  }
});

// POST /auth/unified-forgot-password (deteksi otomatis akun pengelola maupun pelanggan)
router.post('/unified-forgot-password', async (req: Request, res: Response, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      throw errorResponse('Format email tidak valid (contoh: nama@domain.com).', 400);
    }

    const staff = await prisma.pengguna.findUnique({
      where: { email },
      select: { id: true, aktif: true },
    });

    if (staff && staff.aktif) {
      const result = await requestPasswordReset(email);
      res.status(200).json(successResponse(null, result.message));
      return;
    }

    const customer = await prisma.pelanggan.findUnique({
      where: { email },
      select: { id: true, aktif: true },
    });

    if (customer && customer.aktif) {
      const result = await requestCustomerPasswordReset(email);
      res.status(200).json(successResponse(null, result.message));
      return;
    }

    res.status(200).json(
      successResponse(
        null,
        'Jika email tersebut terdaftar di sistem kami, kami telah mengirimkan tautan untuk mengatur ulang password Anda.'
      )
    );
  } catch (error) {
    if (error instanceof CustomerAuthServiceError) {
      next(errorResponse(error.message, error.status));
      return;
    }
    next(mapServiceError(error));
  }
});

// POST /auth/forgot-password
router.post('/forgot-password', async (req: Request, res: Response, next) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';

    if (!email || !EMAIL_REGEX.test(email)) {
      throw errorResponse('Format email tidak valid (contoh: nama@domain.com).', 400);
    }

    const result = await requestPasswordReset(email);
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// POST /auth/reset-password
router.post('/reset-password', async (req: Request, res: Response, next) => {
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

    const result = await resetPassword({ token, passwordBaru });
    clearAdminAuthCookies(res);
    res.status(200).json(successResponse(null, result.message));
  } catch (error) {
    next(mapServiceError(error));
  }
});

// GET /auth/me
router.get('/me', authenticate, async (req: AuthRequest, res: Response, next) => {
  try {
    const user = await prisma.pengguna.findUnique({
      where: { id: req.user!.id },
      select: PROFILE_USER_SELECT,
    });

    if (!user) {
      throw errorResponse('User not found', 404);
    }

    res.json(successResponse(user));
  } catch (error) {
    next(error);
  }
});

router.patch('/me', authenticate, async (req: AuthRequest, res: Response, next) => {
  try {
    const nama = typeof req.body?.nama === 'string' ? req.body.nama.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!nama || !EMAIL_REGEX.test(email)) throw errorResponse('Nama dan email valid wajib diisi');
    const duplicate = await prisma.pengguna.findFirst({ where: { email, id: { not: req.user!.id } }, select: { id: true } });
    if (duplicate) throw errorResponse('Email sudah digunakan akun lain', 409);

    const hasPhoneField =
      req.body?.noTelepon !== undefined || req.body?.no_telepon !== undefined;
    const rawPhone = req.body?.noTelepon ?? req.body?.no_telepon;
    const normalizedPhone =
      typeof rawPhone === 'string' && rawPhone.trim().length > 0
        ? rawPhone.trim().slice(0, 25)
        : null;

    const user = await prisma.pengguna.update({
      where: { id: req.user!.id },
      data: {
        nama,
        email,
        ...(hasPhoneField ? { noTelepon: normalizedPhone } : {}),
      },
      select: PROFILE_USER_SELECT,
    });
    await logManualAction(
      req.user!.id,
      'pengguna',
      AksiLog.UBAH,
      user.nama,
      'Memperbarui profil akun pengelola',
      user.id
    );
    res.json(successResponse(user, 'Profil akun diperbarui'));
  } catch (error) { next(error); }
});

router.post('/me/avatar', authenticate, optionalAvatarUpload, async (req: AuthRequest, res: Response, next) => {
  try {
    const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
    const uploadedFile =
      req.file ||
      filesMap?.gambar?.[0] ||
      filesMap?.avatar?.[0] ||
      filesMap?.file?.[0];

    let buffer: Buffer | null = null;
    let mime: string | undefined;

    if (uploadedFile?.buffer) {
      buffer = uploadedFile.buffer;
      mime = uploadedFile.mimetype;
    } else {
      const rawDataUri =
        typeof req.body?.gambar === 'string'
          ? req.body.gambar
          : typeof req.body?.avatar === 'string'
            ? req.body.avatar
            : '';
      if (rawDataUri.trim().startsWith('data:')) {
        const parsed = parseImageDataUri(rawDataUri.trim());
        if (!parsed) {
          throw errorResponse('Format foto profil tidak valid. Gunakan JPG, PNG, atau WebP.', 400);
        }
        buffer = parsed.data;
        mime = parsed.mime;
      }
    }

    if (!buffer) {
      throw errorResponse('File foto profil wajib diunggah (JPG, PNG, atau WebP, maks 5 MB).', 400);
    }

    const uploaded = await uploadAvatarImage({
      userId: req.user!.id,
      data: buffer,
      mime,
    });

    const user = await prisma.pengguna.update({
      where: { id: req.user!.id },
      data: { fotoProfilUrl: uploaded.proxyUrl },
      select: PROFILE_USER_SELECT,
    });

    await logManualAction(
      req.user!.id,
      'pengguna',
      AksiLog.UBAH,
      user.nama,
      `Mengunggah foto profil (${uploaded.filename})`,
      user.id
    );

    res.json(successResponse(user, 'Foto profil diperbarui'));
  } catch (error) {
    if (error instanceof StorageValidationError) {
      return next(errorResponse(error.message, error.status));
    }
    next(error);
  }
});

router.delete('/me/avatar', authenticate, async (req: AuthRequest, res: Response, next) => {
  try {
    const user = await prisma.pengguna.update({
      where: { id: req.user!.id },
      data: { fotoProfilUrl: null },
      select: PROFILE_USER_SELECT,
    });

    await logManualAction(
      req.user!.id,
      'pengguna',
      AksiLog.UBAH,
      user.nama,
      'Menghapus foto profil',
      user.id
    );

    res.json(successResponse(user, 'Foto profil dihapus'));
  } catch (error) {
    next(error);
  }
});

router.post('/change-password', authenticate, async (req: AuthRequest, res: Response, next) => {
  try {
    const passwordLama = typeof req.body?.passwordLama === 'string' ? req.body.passwordLama : '';
    const passwordBaru = typeof req.body?.passwordBaru === 'string' ? req.body.passwordBaru : '';
    if (passwordBaru.length < 8) throw errorResponse('Password baru minimal 8 karakter');
    const user = await prisma.pengguna.findUnique({
      where: { id: req.user!.id },
      select: { id: true, email: true, passwordHash: true },
    });
    if (!user || !(await bcrypt.compare(passwordLama, user.passwordHash))) {
      throw errorResponse('Password lama tidak sesuai', 401);
    }
    await prisma.pengguna.update({
      where: { id: req.user!.id },
      data: { passwordHash: await bcrypt.hash(passwordBaru, 10) },
    });

    // Cabut semua refresh session lama pada seluruh perangkat, lalu terbitkan sesi baru untuk perangkat ini
    await revokeAllSessionsForTarget('ADMIN', user.id);
    const nextAccess = signAdminAccessToken(user.id, user.email);
    const nextSession = await issueRefreshSession({
      targetType: 'ADMIN',
      targetId: user.id,
      userAgent: req.get('user-agent') || null,
      ipAddress: req.ip || null,
    });
    setAdminAuthCookies(res, {
      accessToken: nextAccess,
      refreshToken: nextSession.refreshToken,
    });

    res.json(successResponse({ token: nextAccess, refreshToken: nextSession.refreshToken }, 'Password berhasil diperbarui'));
  } catch (error) { next(error); }
});

export default router;
