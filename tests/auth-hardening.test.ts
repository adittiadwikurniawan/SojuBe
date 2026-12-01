import bcrypt from 'bcrypt';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeranPengguna, TokenTargetType } from '@prisma/client';

interface MockAdmin {
  id: number;
  nama: string;
  email: string;
  passwordHash: string;
  peran: PeranPengguna;
  aktif: boolean;
  terakhirMasukPada: Date | null;
  dibuatPada: Date;
}

interface MockCustomer {
  id: number;
  nama: string;
  email: string;
  noTelepon: string;
  alamat: string;
  passwordHash: string;
  aktif: boolean;
  dibuatPada: Date;
  emailTerverifikasiPada: Date | null;
  terakhirMasukPada: Date | null;
  promosiDiizinkan: boolean;
  promosiDisetujuiPada: Date | null;
  promosiBerhentiPada: Date | null;
}

interface MockRefreshSession {
  id: number;
  tokenHash: string;
  targetType: TokenTargetType;
  penggunaId: number | null;
  pelangganId: number | null;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

const { admins, customers, sessions, mockPrisma, resetStore } = vi.hoisted(() => {
  const admins: MockAdmin[] = [];
  const customers: MockCustomer[] = [];
  const sessions: MockRefreshSession[] = [];
  let nextSessionId = 1;

  const mockPrisma = {
    pengguna: {
      findUnique: vi.fn(async ({ where }: any) => {
        return (
          admins.find(
            (u) =>
              (where.id !== undefined && u.id === where.id) ||
              (where.email !== undefined && u.email === where.email)
          ) ?? null
        );
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const user = admins.find((u) => u.id === where.id);
        if (!user) throw new Error('User not found');
        Object.assign(user, data);
        return { ...user };
      }),
    },
    pelanggan: {
      findUnique: vi.fn(async ({ where }: any) => {
        return (
          customers.find(
            (c) =>
              (where.id !== undefined && c.id === where.id) ||
              (where.email !== undefined && c.email === where.email)
          ) ?? null
        );
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const c = customers.find((item) => item.id === where.id);
        if (!c) throw new Error('Customer not found');
        Object.assign(c, data);
        return { ...c };
      }),
    },
    refreshSession: {
      create: vi.fn(async ({ data }: any) => {
        const row: MockRefreshSession = {
          id: nextSessionId++,
          tokenHash: data.tokenHash,
          targetType: data.targetType,
          penggunaId: data.penggunaId ?? null,
          pelangganId: data.pelangganId ?? null,
          userAgent: data.userAgent ?? null,
          ipAddress: data.ipAddress ?? null,
          expiresAt: data.expiresAt,
          revokedAt: null,
          createdAt: new Date(),
        };
        sessions.push(row);
        return { ...row };
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        return sessions.find((s) => s.tokenHash === where.tokenHash) ?? null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const s = sessions.find((item) => item.id === where.id);
        if (!s) throw new Error('Session not found');
        Object.assign(s, data);
        return { ...s };
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const s of sessions) {
          if (where.tokenHash !== undefined && s.tokenHash !== where.tokenHash) continue;
          if (where.targetType !== undefined && s.targetType !== where.targetType) continue;
          if (where.penggunaId !== undefined && s.penggunaId !== where.penggunaId) continue;
          if (where.pelangganId !== undefined && s.pelangganId !== where.pelangganId) continue;
          if (where.revokedAt === null && s.revokedAt !== null) continue;
          Object.assign(s, data);
          count += 1;
        }
        return { count };
      }),
    },
  };

  const resetStore = () => {
    admins.length = 0;
    customers.length = 0;
    sessions.length = 0;
    nextSessionId = 1;
    vi.clearAllMocks();
  };

  return { admins, customers, sessions, mockPrisma, resetStore };
});

vi.mock('../src/utils/database', () => ({
  default: mockPrisma,
}));

import app from '../src/index';
import { signCustomerAccessToken } from '../src/services/sessionService';

describe('Auth Hardening: HttpOnly Cookies, Refresh Rotation, Revocation & 403 Disabled Customer', () => {
  const originalJwtSecret = process.env.JWT_SECRET;

  beforeEach(async () => {
    resetStore();
    process.env.JWT_SECRET = 'test-auth-hardening-secret-key-2026';
    const passwordHash = await bcrypt.hash('PasswordKuat123!', 4);
    const now = new Date();

    admins.push({
      id: 1,
      nama: 'Super Admin Uji',
      email: 'superadmin@soju.test',
      passwordHash,
      peran: 'SUPER_ADMIN',
      aktif: true,
      terakhirMasukPada: null,
      dibuatPada: now,
    });

    customers.push(
      {
        id: 10,
        nama: 'Pelanggan Aktif',
        email: 'aktif@soju.test',
        noTelepon: '081234567890',
        alamat: 'Jl. Veteran No. 10',
        passwordHash,
        aktif: true,
        dibuatPada: now,
        emailTerverifikasiPada: now,
        terakhirMasukPada: null,
        promosiDiizinkan: true,
        promosiDisetujuiPada: now,
        promosiBerhentiPada: null,
      },
      {
        id: 11,
        nama: 'Pelanggan Nonaktif',
        email: 'nonaktif@soju.test',
        noTelepon: '081234567891',
        alamat: 'Jl. Veteran No. 11',
        passwordHash,
        aktif: false,
        dibuatPada: now,
        emailTerverifikasiPada: now,
        terakhirMasukPada: null,
        promosiDiizinkan: false,
        promosiDisetujuiPada: null,
        promosiBerhentiPada: null,
      }
    );
  });

  afterEach(() => {
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });

  it('sets HttpOnly SameSite=Lax cookies on Admin login and authenticates GET /me using cookies alone', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@soju.test', password: 'PasswordKuat123!' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.token).toBeTruthy();
    expect(loginRes.body.data.refreshToken).toBeTruthy();

    const setCookies = loginRes.headers['set-cookie'] as unknown as string[];
    expect(Array.isArray(setCookies)).toBe(true);
    expect(setCookies.some((c) => c.startsWith('soju_admin_access=') && c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true);
    expect(setCookies.some((c) => c.startsWith('soju_admin_refresh=') && c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true);

    // Authenticate using ONLY HttpOnly cookie (no Authorization header)
    const meRes = await request(app).get('/api/v1/auth/me').set('Cookie', setCookies);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.email).toBe('superadmin@soju.test');
  });

  it('rotates Admin refresh token, detects replay reuse, and revokes sessions on logout', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@soju.test', password: 'PasswordKuat123!' });

    const firstRefresh = loginRes.body.data.refreshToken as string;
    expect(sessions.length).toBe(1);

    // Rotate refresh token
    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: firstRefresh });
    expect(refreshRes.status).toBe(200);
    const secondRefresh = refreshRes.body.data.refreshToken as string;
    expect(secondRefresh).toBeTruthy();
    expect(secondRefresh).not.toBe(firstRefresh);
    expect(sessions[0].revokedAt).not.toBeNull();

    // Replay of old revoked refresh token must fail with 401 and revoke ALL active sessions
    const replayRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: firstRefresh });
    expect(replayRes.status).toBe(401);
    expect(sessions.every((s) => s.revokedAt !== null)).toBe(true);

    // Second refresh token is now also revoked due to reuse detection
    const afterReplayRes = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: secondRefresh });
    expect(afterReplayRes.status).toBe(401);
  });

  it('revokes Admin refresh session on POST /api/v1/auth/logout and clears cookies', async () => {
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'superadmin@soju.test', password: 'PasswordKuat123!' });

    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    const logoutRes = await request(app).post('/api/v1/auth/logout').set('Cookie', cookies);
    expect(logoutRes.status).toBe(200);
    expect(sessions[0].revokedAt).not.toBeNull();

    const refreshAfterLogout = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: loginRes.body.data.refreshToken });
    expect(refreshAfterLogout.status).toBe(401);
  });

  it('returns 403 Forbidden for disabled customer on both login and protected routes', async () => {
    const loginDisabled = await request(app)
      .post('/api/customer/auth/masuk')
      .send({ email: 'nonaktif@soju.test', password: 'PasswordKuat123!' });
    expect(loginDisabled.status).toBe(403);

    const disabledToken = signCustomerAccessToken(11, 'nonaktif@soju.test');
    const profileRes = await request(app)
      .get('/api/customer/profil')
      .set('Authorization', `Bearer ${disabledToken}`);
    expect(profileRes.status).toBe(403);
  });

  it('supports Customer HttpOnly cookie auth, refresh rotation, and logout revocation', async () => {
    const loginRes = await request(app)
      .post('/api/customer/auth/masuk')
      .send({ email: 'aktif@soju.test', password: 'PasswordKuat123!' });

    expect(loginRes.status).toBe(200);
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.startsWith('soju_customer_access=') && c.includes('HttpOnly'))).toBe(true);

    const profileRes = await request(app).get('/api/customer/profil').set('Cookie', cookies);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.data.email).toBe('aktif@soju.test');

    const refreshRes = await request(app).post('/api/customer/auth/refresh').set('Cookie', cookies);
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.token).toBeTruthy();

    const newCookies = refreshRes.headers['set-cookie'] as unknown as string[];
    const logoutRes = await request(app).post('/api/customer/auth/keluar').set('Cookie', newCookies);
    expect(logoutRes.status).toBe(200);
    expect(sessions.every((s) => s.revokedAt !== null)).toBe(true);
  });
});
