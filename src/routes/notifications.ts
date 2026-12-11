import { Router, Request, Response } from 'express';
import type { TokenTargetType } from '@prisma/client';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { authenticateCustomer, CustomerRequest } from '../middleware/customerAuth';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';
import {
  broadcastSse,
  dispatchWebPush,
  getActiveSseClientCountForTarget,
  getVapidPublicKey,
  isWebPushConfigured,
  registerSseClient,
} from '../services/notificationService';

function getOwnerId(req: Request, targetType: TokenTargetType): number {
  if (targetType === 'ADMIN') {
    const id = (req as AuthRequest).user?.id;
    if (!id) throw errorResponse('Sesi staff tidak valid', 401);
    return id;
  }
  const id = (req as CustomerRequest).customer?.id;
  if (!id) throw errorResponse('Sesi pelanggan tidak valid', 401);
  return id;
}

function ownerWhere(targetType: TokenTargetType, ownerId: number) {
  return targetType === 'ADMIN'
    ? { targetType: 'ADMIN' as const, penggunaId: ownerId }
    : { targetType: 'CUSTOMER' as const, pelangganId: ownerId };
}

function createNotificationRouter(targetType: TokenTargetType): Router {
  const router = Router();

  if (targetType === 'ADMIN') {
    router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));
  } else {
    router.use(authenticateCustomer);
  }

  // GET / — daftar notifikasi terbaru + unreadCount
  router.get('/', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const limitRaw = Number(req.query.limit);
      const limit = Number.isFinite(limitRaw)
        ? Math.min(100, Math.max(1, Math.trunc(limitRaw)))
        : 50;
      const unreadOnly = req.query.unreadOnly === 'true';

      const baseWhere = ownerWhere(targetType, ownerId);
      const listWhere = unreadOnly ? { ...baseWhere, dibacaPada: null } : baseWhere;

      const [notifications, unreadCount] = await Promise.all([
        prisma.notifikasi.findMany({
          where: listWhere,
          orderBy: { dibuatPada: 'desc' },
          take: limit,
        }),
        prisma.notifikasi.count({
          where: { ...baseWhere, dibacaPada: null },
        }),
      ]);

      res.json(successResponse({ notifications, unreadCount }));
    } catch (error) {
      next(error);
    }
  });

  // GET /stream — Server-Sent Events real-time
  router.get('/stream', (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      registerSseClient(targetType, ownerId, res);
    } catch (error) {
      next(error);
    }
  });

  // GET /vapid-public-key — kunci publik VAPID untuk Browser Web Push
  router.get('/vapid-public-key', (_req: Request, res: Response) => {
    res.json(
      successResponse({
        publicKey: getVapidPublicKey(),
        configured: isWebPushConfigured(),
      })
    );
  });

  // POST /subscribe — simpan langganan Web Push (VAPID) atau token perangkat mobile
  router.post('/subscribe', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const platformRaw = typeof req.body?.platform === 'string' ? req.body.platform.trim().toLowerCase() : 'web';
      const platform = ['web', 'android', 'ios'].includes(platformRaw) ? platformRaw : 'web';
      const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
      const p256dh =
        typeof req.body?.keys?.p256dh === 'string'
          ? req.body.keys.p256dh.trim()
          : typeof req.body?.p256dh === 'string'
            ? req.body.p256dh.trim()
            : '';
      const auth =
        typeof req.body?.keys?.auth === 'string'
          ? req.body.keys.auth.trim()
          : typeof req.body?.auth === 'string'
            ? req.body.auth.trim()
            : '';
      const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';
      const userAgent = (req.get('user-agent') || '').slice(0, 255) || null;

      const hasWebPushPayload = Boolean(endpoint && p256dh && auth);
      const hasMobileToken = Boolean(fcmToken);

      if (!hasWebPushPayload && !hasMobileToken) {
        throw errorResponse(
          'Data langganan push tidak valid (endpoint + keys.p256dh + keys.auth atau fcmToken wajib diisi)',
          400
        );
      }

      const ownerFields = ownerWhere(targetType, ownerId);

      if (hasWebPushPayload) {
        const existing = await prisma.pushSubscription.findFirst({
          where: { ...ownerFields, endpoint },
          select: { id: true },
        });

        const record = existing
          ? await prisma.pushSubscription.update({
              where: { id: existing.id },
              data: { p256dh, auth, platform, userAgent },
            })
          : await prisma.pushSubscription.create({
              data: {
                targetType,
                penggunaId: targetType === 'ADMIN' ? ownerId : null,
                pelangganId: targetType === 'CUSTOMER' ? ownerId : null,
                platform,
                endpoint: endpoint.slice(0, 500),
                p256dh: p256dh.slice(0, 255),
                auth: auth.slice(0, 255),
                userAgent,
              },
            });

        res.status(201).json(successResponse(record, 'Langganan notifikasi browser aktif'));
        return;
      }

      const existingMobile = await prisma.pushSubscription.findUnique({
        where: { fcmToken },
        select: { id: true },
      });

      const mobileRecord = existingMobile
        ? await prisma.pushSubscription.update({
            where: { id: existingMobile.id },
            data: {
              targetType,
              penggunaId: targetType === 'ADMIN' ? ownerId : null,
              pelangganId: targetType === 'CUSTOMER' ? ownerId : null,
              platform,
              userAgent,
            },
          })
        : await prisma.pushSubscription.create({
            data: {
              targetType,
              penggunaId: targetType === 'ADMIN' ? ownerId : null,
              pelangganId: targetType === 'CUSTOMER' ? ownerId : null,
              platform,
              fcmToken: fcmToken.slice(0, 255),
              userAgent,
            },
          });

      res.status(201).json(successResponse(mobileRecord, 'Langganan notifikasi perangkat aktif'));
    } catch (error) {
      next(error);
    }
  });

  // DELETE /subscribe — hapus langganan push milik pengguna ini
  router.delete('/subscribe', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
      const fcmToken = typeof req.body?.fcmToken === 'string' ? req.body.fcmToken.trim() : '';

      if (!endpoint && !fcmToken) {
        throw errorResponse('Endpoint atau fcmToken wajib diisi untuk berhenti berlangganan', 400);
      }

      const ownerFields = ownerWhere(targetType, ownerId);
      const where = endpoint
        ? { ...ownerFields, endpoint }
        : { ...ownerFields, fcmToken };

      await prisma.pushSubscription.deleteMany({ where });
      res.json(successResponse(null, 'Langganan notifikasi dinonaktifkan'));
    } catch (error) {
      next(error);
    }
  });

  // POST /test-push — kirim notifikasi uji coba nyata (DB + SSE + Web Push) untuk akun ini
  router.post('/test-push', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const actionUrl =
        targetType === 'ADMIN' ? '/dashboard/orders' : '/dashboard-customer/pesanan';
      const title = 'Notifikasi SOJU Aktif!';
      const body =
        targetType === 'ADMIN'
          ? 'Notifikasi pesanan masuk & pembayaran pelanggan sudah aktif di perangkat ini.'
          : 'Notifikasi status pesanan & promo SOJU sudah aktif di perangkat ini.';

      const created = await prisma.notifikasi.create({
        data: {
          targetType,
          penggunaId: targetType === 'ADMIN' ? ownerId : null,
          pelangganId: targetType === 'CUSTOMER' ? ownerId : null,
          tipe: 'TES_NOTIFIKASI',
          judul: title,
          pesan: body,
          actionUrl,
        },
      });

      broadcastSse(targetType, ownerId, 'notification', created);
      const pushResult = await dispatchWebPush(targetType, ownerId, {
        title,
        body,
        url: actionUrl,
        tipe: 'TES_NOTIFIKASI',
        tag: `soju-notif-${created.id}`,
      });

      res.status(201).json(
        successResponse(
          {
            notification: created,
            sseClients: getActiveSseClientCountForTarget(targetType, ownerId),
            webPush: pushResult,
          },
          'Notifikasi uji coba berhasil dikirim'
        )
      );
    } catch (error) {
      next(error);
    }
  });

  // PATCH /read-all — tandai semua notifikasi milik akun ini sudah dibaca
  router.patch('/read-all', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const result = await prisma.notifikasi.updateMany({
        where: { ...ownerWhere(targetType, ownerId), dibacaPada: null },
        data: { dibacaPada: new Date() },
      });
      res.json(successResponse({ updatedCount: result.count }, 'Semua notifikasi ditandai sudah dibaca'));
    } catch (error) {
      next(error);
    }
  });

  // PATCH /:id/read — tandai satu notifikasi sudah dibaca (cek kepemilikan ketat)
  router.patch('/:id/read', async (req: Request, res: Response, next) => {
    try {
      const ownerId = getOwnerId(req, targetType);
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 1) {
        throw errorResponse('ID notifikasi tidak valid', 400);
      }

      const existing = await prisma.notifikasi.findFirst({
        where: { id, ...ownerWhere(targetType, ownerId) },
      });
      if (!existing) {
        throw errorResponse('Notifikasi tidak ditemukan', 404);
      }

      const updated = existing.dibacaPada
        ? existing
        : await prisma.notifikasi.update({
            where: { id: existing.id },
            data: { dibacaPada: new Date() },
          });

      res.json(successResponse(updated, 'Notifikasi ditandai sudah dibaca'));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

export const adminNotificationRoutes = createNotificationRouter('ADMIN');
export const customerNotificationRoutes = createNotificationRouter('CUSTOMER');
