import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeranPengguna, TokenTargetType } from '@prisma/client';

interface MockNotif {
  id: number;
  targetType: TokenTargetType;
  penggunaId: number | null;
  pelangganId: number | null;
  tipe: string;
  judul: string;
  pesan: string;
  actionUrl: string | null;
  meta: unknown;
  dibacaPada: Date | null;
  dibuatPada: Date;
}

interface MockPushSub {
  id: number;
  targetType: TokenTargetType;
  penggunaId: number | null;
  pelangganId: number | null;
  platform: string;
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  fcmToken: string | null;
  userAgent: string | null;
  dibuatPada: Date;
}

const { users, customers, notifications, pushSubs, resetStore, mockPrisma } = vi.hoisted(() => {
  const users: Array<{ id: number; nama: string; email: string; peran: PeranPengguna; aktif: boolean }> = [];
  const customers: Array<{ id: number; nama: string; email: string; aktif: boolean }> = [];
  const notifications: MockNotif[] = [];
  const pushSubs: MockPushSub[] = [];
  let nextNotifId = 1;
  let nextSubId = 1;

  const matchesWhere = (row: Record<string, any>, where: Record<string, any> = {}): boolean => {
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (row[k] !== v) return false;
    }
    return true;
  };

  const mockPrisma = {
    pengguna: {
      findUnique: vi.fn(async ({ where }: any) => users.find((u) => u.id === where.id) ?? null),
      findMany: vi.fn(async ({ where }: any = {}) =>
        users.filter((u) => (where?.aktif === undefined ? true : u.aktif === where.aktif))
      ),
    },
    pelanggan: {
      findUnique: vi.fn(async ({ where }: any) => customers.find((c) => c.id === where.id) ?? null),
    },
    notifikasi: {
      create: vi.fn(async ({ data }: any) => {
        const record: MockNotif = {
          id: nextNotifId++,
          targetType: data.targetType,
          penggunaId: data.penggunaId ?? null,
          pelangganId: data.pelangganId ?? null,
          tipe: data.tipe,
          judul: data.judul,
          pesan: data.pesan,
          actionUrl: data.actionUrl ?? null,
          meta: data.meta ?? null,
          dibacaPada: null,
          dibuatPada: new Date(),
        };
        notifications.push(record);
        return record;
      }),
      findMany: vi.fn(async ({ where, take }: any = {}) => {
        const filtered = notifications
          .filter((n) => matchesWhere(n, where))
          .sort((a, b) => b.id - a.id);
        return typeof take === 'number' ? filtered.slice(0, take) : filtered;
      }),
      findFirst: vi.fn(async ({ where }: any) => notifications.find((n) => matchesWhere(n, where)) ?? null),
      count: vi.fn(async ({ where }: any = {}) => notifications.filter((n) => matchesWhere(n, where)).length),
      update: vi.fn(async ({ where, data }: any) => {
        const found = notifications.find((n) => n.id === where.id);
        if (!found) throw new Error('Not found');
        Object.assign(found, data);
        return { ...found };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const n of notifications) {
          if (matchesWhere(n, where)) {
            Object.assign(n, data);
            count += 1;
          }
        }
        return { count };
      }),
    },
    pushSubscription: {
      findMany: vi.fn(async ({ where }: any = {}) => pushSubs.filter((s) => matchesWhere(s, where))),
      findFirst: vi.fn(async ({ where }: any) => pushSubs.find((s) => matchesWhere(s, where)) ?? null),
      findUnique: vi.fn(async ({ where }: any) =>
        pushSubs.find((s) => (where.fcmToken ? s.fcmToken === where.fcmToken : s.id === where.id)) ?? null
      ),
      create: vi.fn(async ({ data }: any) => {
        const sub: MockPushSub = {
          id: nextSubId++,
          targetType: data.targetType,
          penggunaId: data.penggunaId ?? null,
          pelangganId: data.pelangganId ?? null,
          platform: data.platform ?? 'web',
          endpoint: data.endpoint ?? null,
          p256dh: data.p256dh ?? null,
          auth: data.auth ?? null,
          fcmToken: data.fcmToken ?? null,
          userAgent: data.userAgent ?? null,
          dibuatPada: new Date(),
        };
        pushSubs.push(sub);
        return sub;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const found = pushSubs.find((s) => s.id === where.id);
        if (!found) throw new Error('Not found');
        Object.assign(found, data);
        return { ...found };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const before = pushSubs.length;
        for (let i = pushSubs.length - 1; i >= 0; i -= 1) {
          if (matchesWhere(pushSubs[i], where)) {
            pushSubs.splice(i, 1);
          }
        }
        return { count: before - pushSubs.length };
      }),
    },
  };

  const resetStore = () => {
    users.length = 0;
    customers.length = 0;
    notifications.length = 0;
    pushSubs.length = 0;
    nextNotifId = 1;
    nextSubId = 1;
    vi.clearAllMocks();
  };

  return { users, customers, notifications, pushSubs, resetStore, mockPrisma };
});

vi.mock('../src/utils/database', () => ({
  default: mockPrisma,
}));

import { app } from '../src/index';
import { notifyAllStaff, notifyCustomer } from '../src/services/notificationService';

const TEST_JWT_SECRET = 'test-notif-jwt-secret';

const signAdmin = (id: number, email: string, role: PeranPengguna) =>
  jwt.sign({ id, email, role }, TEST_JWT_SECRET, { expiresIn: '1h' });

const signCustomer = (id: number, email: string) =>
  jwt.sign({ id, email, type: 'customer' }, TEST_JWT_SECRET, { expiresIn: '1h' });

describe('Notifications Inbox, Ownership Isolation & Push Subscriptions', () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalVapidPub = process.env.VAPID_PUBLIC_KEY;
  const originalVapidPriv = process.env.VAPID_PRIVATE_KEY;

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.VAPID_PUBLIC_KEY = 'BP_TEST_PUBLIC_KEY';
    process.env.VAPID_PRIVATE_KEY = 'TEST_PRIVATE_KEY';
    resetStore();

    users.push(
      { id: 1, nama: 'Owner', email: 'owner@soju.test', peran: 'SUPER_ADMIN', aktif: true },
      { id: 2, nama: 'Kasir', email: 'kasir@soju.test', peran: 'ADMIN', aktif: true },
      { id: 3, nama: 'Nonaktif', email: 'off@soju.test', peran: 'ADMIN', aktif: false }
    );
    customers.push(
      { id: 101, nama: 'Ani', email: 'ani@soju.test', aktif: true },
      { id: 102, nama: 'Budi', email: 'budi@soju.test', aktif: true }
    );
  });

  afterEach(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    if (originalVapidPub === undefined) delete process.env.VAPID_PUBLIC_KEY;
    else process.env.VAPID_PUBLIC_KEY = originalVapidPub;
    if (originalVapidPriv === undefined) delete process.env.VAPID_PRIVATE_KEY;
    else process.env.VAPID_PRIVATE_KEY = originalVapidPriv;
  });

  it('notifyAllStaff creates per-staff records for active staff only and isolates ownership on read', async () => {
    const created = await notifyAllStaff({
      tipe: 'PESANAN_BARU',
      judul: 'Pesanan Baru #PSN-1',
      pesan: 'Ani memesan Dimsum Ayam.',
      actionUrl: '/dashboard/orders?kode=PSN-1',
    });

    expect(created).toHaveLength(2);
    expect(created.map((n) => n.penggunaId)).toEqual([1, 2]);

    const ownerToken = signAdmin(1, 'owner@soju.test', 'SUPER_ADMIN');
    const kasirToken = signAdmin(2, 'kasir@soju.test', 'ADMIN');

    const ownerList = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.data.unreadCount).toBe(1);
    expect(ownerList.body.data.notifications).toHaveLength(1);

    const ownerNotifId = ownerList.body.data.notifications[0].id;

    // Kasir tidak boleh menandai notifikasi milik Owner
    const crossRead = await request(app)
      .patch(`/api/v1/notifications/${ownerNotifId}/read`)
      .set('Authorization', `Bearer ${kasirToken}`);
    expect(crossRead.status).toBe(404);

    // Owner menandai miliknya -> berhasil dan tidak mengubah unreadCount milik Kasir
    const ownRead = await request(app)
      .patch(`/api/v1/notifications/${ownerNotifId}/read`)
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(ownRead.status).toBe(200);
    expect(ownRead.body.data.dibacaPada).toBeTruthy();

    const kasirList = await request(app)
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${kasirToken}`);
    expect(kasirList.body.data.unreadCount).toBe(1);
  });

  it('supports customer notification inbox, read-all, VAPID key, and subscribe/unsubscribe', async () => {
    await notifyCustomer(101, {
      tipe: 'PEMBAYARAN_LUNAS',
      judul: 'Pembayaran Lunas #PSN-2',
      pesan: 'Menunggu konfirmasi dapur.',
      actionUrl: '/dashboard-customer/pesanan?kode=PSN-2',
    });
    await notifyCustomer(102, {
      tipe: 'STATUS_PESANAN',
      judul: 'Pesanan Selesai #PSN-3',
      pesan: 'Terima kasih.',
    });

    const aniToken = signCustomer(101, 'ani@soju.test');

    const vapidRes = await request(app)
      .get('/api/customer/notifications/vapid-public-key')
      .set('Authorization', `Bearer ${aniToken}`);
    expect(vapidRes.status).toBe(200);
    expect(vapidRes.body.data.publicKey).toBe('BP_TEST_PUBLIC_KEY');
    expect(vapidRes.body.data.configured).toBe(true);

    const listRes = await request(app)
      .get('/api/customer/notifications')
      .set('Authorization', `Bearer ${aniToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.notifications).toHaveLength(1);
    expect(listRes.body.data.unreadCount).toBe(1);

    const readAllRes = await request(app)
      .patch('/api/customer/notifications/read-all')
      .set('Authorization', `Bearer ${aniToken}`);
    expect(readAllRes.status).toBe(200);
    expect(readAllRes.body.data.updatedCount).toBe(1);

    // Subscribe Web Push
    const subRes = await request(app)
      .post('/api/customer/notifications/subscribe')
      .set('Authorization', `Bearer ${aniToken}`)
      .send({
        platform: 'web',
        endpoint: 'https://push.example.test/sub/ani-1',
        keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
      });
    expect(subRes.status).toBe(201);
    expect(pushSubs).toHaveLength(1);

    // Unsubscribe Web Push
    const unsubRes = await request(app)
      .delete('/api/customer/notifications/subscribe')
      .set('Authorization', `Bearer ${aniToken}`)
      .send({ endpoint: 'https://push.example.test/sub/ani-1' });
    expect(unsubRes.status).toBe(200);
    expect(pushSubs).toHaveLength(0);
  });
});
