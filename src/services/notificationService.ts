import type { Response } from 'express';
import { Prisma, TokenTargetType } from '@prisma/client';
import webpush from 'web-push';
import prisma from '../utils/database';

export interface NotificationPayload {
  tipe: string;
  judul: string;
  pesan: string;
  actionUrl?: string | null;
  meta?: Record<string, unknown> | null;
}

export interface NotificationRecord {
  id: number;
  targetType: TokenTargetType;
  penggunaId: number | null;
  pelangganId: number | null;
  tipe: string;
  judul: string;
  pesan: string;
  actionUrl: string | null;
  meta: Prisma.JsonValue | null;
  dibacaPada: Date | null;
  dibuatPada: Date;
}

const sseClients = new Map<string, Set<Response>>();
const SSE_HEARTBEAT_MS = 25_000;

const clientKey = (targetType: TokenTargetType, targetId: number): string =>
  `${targetType}:${targetId}`;

const hasNotificationModel = (): boolean => {
  const client = prisma as unknown as { notifikasi?: Record<string, unknown> };
  return Boolean(client?.notifikasi && typeof client.notifikasi.create === 'function');
};

const hasPushSubscriptionModel = (): boolean => {
  const client = prisma as unknown as { pushSubscription?: Record<string, unknown> };
  return Boolean(
    client?.pushSubscription && typeof client.pushSubscription.findMany === 'function'
  );
};

export const getVapidPublicKey = (): string =>
  (process.env.VAPID_PUBLIC_KEY || '').trim();

export const getVapidPrivateKey = (): string =>
  (process.env.VAPID_PRIVATE_KEY || '').trim();

export const getVapidSubject = (): string =>
  (process.env.VAPID_SUBJECT || 'mailto:admin@sojufnb.id').trim();

export const isWebPushConfigured = (): boolean =>
  Boolean(getVapidPublicKey() && getVapidPrivateKey());

export const registerSseClient = (
  targetType: TokenTargetType,
  targetId: number,
  res: Response
): void => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const key = clientKey(targetType, targetId);
  let set = sseClients.get(key);
  if (!set) {
    set = new Set();
    sseClients.set(key, set);
  }
  set.add(res);

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(heartbeat);
      set?.delete(res);
    }
  }, SSE_HEARTBEAT_MS);

  res.on('close', () => {
    clearInterval(heartbeat);
    const currentSet = sseClients.get(key);
    if (currentSet) {
      currentSet.delete(res);
      if (currentSet.size === 0) {
        sseClients.delete(key);
      }
    }
  });
};

export const broadcastSse = (
  targetType: TokenTargetType,
  targetId: number,
  event: string,
  payload: unknown
): void => {
  const key = clientKey(targetType, targetId);
  const clients = sseClients.get(key);
  if (!clients || clients.size === 0) return;

  const serialized = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of Array.from(clients)) {
    try {
      res.write(serialized);
    } catch {
      clients.delete(res);
    }
  }
  if (clients.size === 0) {
    sseClients.delete(key);
  }
};

export const getActiveSseConnectionCount = (): number => {
  let total = 0;
  for (const clients of sseClients.values()) {
    total += clients.size;
  }
  return total;
};

export const dispatchWebPush = async (
  targetType: TokenTargetType,
  targetId: number,
  payload: { title: string; body: string; url?: string | null; tipe?: string }
): Promise<void> => {
  if (!isWebPushConfigured() || !hasPushSubscriptionModel()) return;

  try {
    const where =
      targetType === 'ADMIN'
        ? { targetType: 'ADMIN' as const, penggunaId: targetId }
        : { targetType: 'CUSTOMER' as const, pelangganId: targetId };

    const subscriptions = await prisma.pushSubscription.findMany({ where });
    const webSubs = subscriptions.filter((sub) => sub.endpoint && sub.p256dh && sub.auth);
    if (webSubs.length === 0) return;

    webpush.setVapidDetails(getVapidSubject(), getVapidPublicKey(), getVapidPrivateKey());

    const pushPayload = JSON.stringify({
      title: payload.title,
      body: payload.body,
      url: payload.url || '/',
      tipe: payload.tipe || 'INFO',
    });

    await Promise.allSettled(
      webSubs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint!,
              keys: {
                p256dh: sub.p256dh!,
                auth: sub.auth!,
              },
            },
            pushPayload
          );
        } catch (err: any) {
          const statusCode = Number(err?.statusCode || err?.status || 0);
          if (statusCode === 404 || statusCode === 410) {
            await prisma.pushSubscription.delete({ where: { id: sub.id } }).catch(() => undefined);
          }
        }
      })
    );
  } catch (err) {
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.error('[Notifikasi] Gagal mengirim Web Push:', err);
    }
  }
};

export const notifyStaffUser = async (
  penggunaId: number,
  input: NotificationPayload
): Promise<NotificationRecord | null> => {
  if (!hasNotificationModel()) return null;

  try {
    const created = await prisma.notifikasi.create({
      data: {
        targetType: 'ADMIN',
        penggunaId,
        pelangganId: null,
        tipe: input.tipe.slice(0, 40),
        judul: input.judul.slice(0, 160),
        pesan: input.pesan,
        actionUrl: input.actionUrl ? input.actionUrl.slice(0, 255) : null,
        meta: (input.meta ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });

    broadcastSse('ADMIN', penggunaId, 'notification', created);
    void dispatchWebPush('ADMIN', penggunaId, {
      title: created.judul,
      body: created.pesan,
      url: created.actionUrl,
      tipe: created.tipe,
    });

    return created;
  } catch (err) {
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.error('[Notifikasi] Gagal membuat notifikasi staff:', err);
    }
    return null;
  }
};

export const notifyAllStaff = async (
  input: NotificationPayload
): Promise<NotificationRecord[]> => {
  if (!hasNotificationModel()) return [];
  const client = prisma as unknown as { pengguna?: { findMany?: unknown } };
  if (!client?.pengguna || typeof client.pengguna.findMany !== 'function') return [];

  try {
    const activeStaff = await prisma.pengguna.findMany({
      where: { aktif: true },
      select: { id: true },
    });

    const createdList: NotificationRecord[] = [];
    for (const staff of activeStaff) {
      const record = await notifyStaffUser(staff.id, input);
      if (record) createdList.push(record);
    }
    return createdList;
  } catch (err) {
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.error('[Notifikasi] Gagal broadcast notifikasi ke seluruh staff:', err);
    }
    return [];
  }
};

export const notifyCustomer = async (
  pelangganId: number,
  input: NotificationPayload
): Promise<NotificationRecord | null> => {
  if (!hasNotificationModel()) return null;

  try {
    const created = await prisma.notifikasi.create({
      data: {
        targetType: 'CUSTOMER',
        penggunaId: null,
        pelangganId,
        tipe: input.tipe.slice(0, 40),
        judul: input.judul.slice(0, 160),
        pesan: input.pesan,
        actionUrl: input.actionUrl ? input.actionUrl.slice(0, 255) : null,
        meta: (input.meta ?? Prisma.JsonNull) as Prisma.InputJsonValue,
      },
    });

    broadcastSse('CUSTOMER', pelangganId, 'notification', created);
    void dispatchWebPush('CUSTOMER', pelangganId, {
      title: created.judul,
      body: created.pesan,
      url: created.actionUrl,
      tipe: created.tipe,
    });

    return created;
  } catch (err) {
    if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
      console.error('[Notifikasi] Gagal membuat notifikasi customer:', err);
    }
    return null;
  }
};
