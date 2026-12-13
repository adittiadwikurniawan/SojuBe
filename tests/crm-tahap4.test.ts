import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Prisma, StatusKampanyePelanggan } from '@prisma/client';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    pengguna: { findUnique: vi.fn(), findMany: vi.fn() },
    pelanggan: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    pesananPelanggan: { findFirst: vi.fn() },
    kampanyePelanggan: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    logPengirimanKampanye: { create: vi.fn(), findMany: vi.fn() },
    notifikasi: { create: vi.fn(), createMany: vi.fn() },
    pushSubscription: { findMany: vi.fn() },
    logAudit: { create: vi.fn() },
  },
}));

vi.mock('../src/utils/database', () => ({ default: prismaMock }));

import app from '../src/index';
import { computeCustomerProfile360 } from '../src/services/crmAnalyticsService';
import { renderCampaignTemplate } from '../src/services/campaignDispatchService';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key';
const makeAdminToken = (id = 1, email = 'owner@soju.test') =>
  jwt.sign({ id, email }, JWT_SECRET, { expiresIn: '1h' });

describe('Tahap 4 — CRM 360° & Broadcast Kampanye (v3.1 Simplified)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.BREVO_API_KEY;
    delete process.env.SMTP_USER;
    delete process.env.GMAIL_USER;
    delete process.env.RESEND_API_KEY;
    prismaMock.logAudit.create.mockResolvedValue({ id: 1 });
    prismaMock.pengguna.findMany.mockResolvedValue([]);
    prismaMock.pushSubscription.findMany.mockResolvedValue([]);
    prismaMock.notifikasi.create.mockResolvedValue({ id: 1 });
    prismaMock.notifikasi.createMany.mockResolvedValue({ count: 0 });
  });

  it('computes Profil 360° metrics: AKTIF (<= 30 hari) vs PERLU_FOLLOW_UP and Menu Favorit', () => {
    const now = new Date('2026-12-06T10:00:00Z');

    // Pelanggan Aktif (pesan <= 30 hari terakhir)
    const aktif = computeCustomerProfile360({
      dibuatPada: new Date('2026-06-01T00:00:00Z'),
      now,
      pesanan: [
        {
          total: new Prisma.Decimal(800000),
          status: 'SELESAI',
          paymentStatus: 'PAID',
          dibuatPada: new Date('2026-11-28T10:00:00Z'),
          item: [
            { namaProduk: 'Dimsum Ayam', jumlah: 10 },
            { namaProduk: 'Siomay Tenggiri', jumlah: 4 },
          ],
        },
        {
          total: new Prisma.Decimal(750000),
          status: 'SELESAI',
          paymentStatus: 'PAID',
          dibuatPada: new Date('2026-10-15T10:00:00Z'),
          item: [{ namaProduk: 'Dimsum Ayam', jumlah: 8 }],
        },
      ],
    });
    expect(aktif.totalBelanja).toBe(1550000);
    expect(aktif.segmen).toBe('AKTIF');
    expect(aktif.segmenLabel).toBe('Pelanggan Aktif');
    expect(aktif.menuFavorit[0]).toBe('Dimsum Ayam');

    // Perlu Follow-Up (> 30 hari tidak order)
    const dormant = computeCustomerProfile360({
      dibuatPada: new Date('2026-05-01T00:00:00Z'),
      now,
      pesanan: [
        {
          total: 120000,
          status: 'SELESAI',
          paymentStatus: 'PAID',
          dibuatPada: new Date('2026-09-01T10:00:00Z'),
          item: [{ namaProduk: 'Nugget Homemade', jumlah: 3 }],
        },
      ],
    });
    expect(dormant.segmen).toBe('PERLU_FOLLOW_UP');
    expect(dormant.segmenLabel).toBe('Perlu Follow-Up');

    // Pelanggan baru / baru login aktif <= 30 hari harus terdeteksi AKTIF (tidak 0 pelanggan aktif)
    const activeByLogin = computeCustomerProfile360({
      dibuatPada: new Date('2026-10-01T00:00:00Z'),
      terakhirMasukPada: new Date('2026-12-05T10:00:00Z'),
      now,
      pesanan: [],
    });
    expect(activeByLogin.segmen).toBe('AKTIF');
    expect(activeByLogin.segmenLabel).toBe('Pelanggan Aktif');

    // Template rendering
    expect(
      renderCampaignTemplate('Halo {{nama}}, kangen {{menu_favorit}}?', {
        nama: 'Kak Rani',
        menuFavorit: ['Dimsum Ayam'],
      })
    ).toBe('Halo Kak Rani, kangen Dimsum Ayam?');
  });

  it('allows ADMIN to update customer CRM notes/tags and export .xlsx spreadsheet', async () => {
    prismaMock.pengguna.findUnique.mockResolvedValue({
      id: 2,
      nama: 'Admin Kasir',
      email: 'admin@soju.test',
      peran: 'ADMIN',
      aktif: true,
    });

    prismaMock.pelanggan.findUnique.mockResolvedValue({
      id: 10,
      nama: 'Kak Rani',
      catatanCrm: null,
      tags: [],
    });
    prismaMock.pelanggan.update.mockResolvedValue({
      id: 10,
      nama: 'Kak Rani',
      email: 'rani@soju.test',
      catatanCrm: 'Suka dimsum tidak pedas',
      tags: ['Reseller', 'VIP'],
      tanggalLahir: null,
    });

    const patchRes = await request(app)
      .patch('/api/v1/customers/10/crm')
      .set('Authorization', `Bearer ${makeAdminToken(2, 'admin@soju.test')}`)
      .send({ catatanCrm: 'Suka dimsum tidak pedas', tags: ['Reseller', 'VIP', 'reseller'] });

    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.tags).toEqual(['Reseller', 'VIP']);
    expect(patchRes.body.data.catatanCrm).toBe('Suka dimsum tidak pedas');

    prismaMock.pelanggan.findMany.mockResolvedValue([
      {
        id: 10,
        nama: 'Kak Rani',
        email: 'rani@soju.test',
        noTelepon: '081234567890',
        alamat: 'Jl. Veteran Malang',
        aktif: true,
        promosiDiizinkan: true,
        catatanCrm: 'Suka dimsum tidak pedas',
        tags: ['Reseller'],
        tanggalLahir: null,
        dibuatPada: new Date(),
        terakhirMasukPada: new Date(),
        _count: { pesanan: 2, komplain: 0 },
        pesanan: [],
      },
    ]);

    const exportRes = await request(app)
      .get('/api/v1/customers/export')
      .set('Authorization', `Bearer ${makeAdminToken(2, 'admin@soju.test')}`);

    expect(exportRes.status).toBe(200);
    expect(exportRes.headers['content-type']).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
  });

  it('returns personalized WhatsApp 1-click queue for campaign recipients', async () => {
    prismaMock.pengguna.findUnique.mockResolvedValue({
      id: 1,
      nama: 'Owner SOJU',
      email: 'owner@soju.test',
      peran: 'SUPER_ADMIN',
      aktif: true,
    });
    prismaMock.kampanyePelanggan.findUnique.mockResolvedValue({
      id: 91,
      judul: 'Sapa Pelanggan Follow-Up',
      subjek: 'Halo {{nama}}',
      isi: 'Halo {{nama}}, yuk pesan {{menu_favorit}} lagi di SOJU!',
      segmen: 'PERLU_FOLLOW_UP',
      channel: 'WHATSAPP',
      filterTag: null,
      hariTidakMemesan: 30,
      status: StatusKampanyePelanggan.DRAF,
    });
    prismaMock.pelanggan.findMany.mockResolvedValue([
      {
        id: 10,
        nama: 'Kak Rani',
        email: 'rani@soju.test',
        noTelepon: '081234567890',
        dibuatPada: new Date('2026-06-01T00:00:00Z'),
        terakhirMasukPada: new Date('2026-08-01T00:00:00Z'),
        unsubscribeToken: 'tok123',
        tags: [],
        pesanan: [
          {
            total: 90000,
            status: 'SELESAI',
            paymentStatus: 'PAID',
            dibuatPada: new Date('2026-08-01T00:00:00Z'),
            item: [{ namaProduk: 'Dimsum Ayam', jumlah: 3 }],
          },
        ],
      },
    ]);

    const queueRes = await request(app)
      .get('/api/v1/customer-campaigns/91/whatsapp-queue')
      .set('Authorization', `Bearer ${makeAdminToken(1, 'owner@soju.test')}`);

    expect(queueRes.status).toBe(200);
    expect(queueRes.body.data.total).toBe(1);
    expect(queueRes.body.data.queue[0].waUrl).toContain('https://wa.me/6281234567890');
    expect(queueRes.body.data.queue[0].message).toContain('Kak Rani');
    expect(queueRes.body.data.queue[0].message).toContain('Dimsum Ayam');
  });

  it('dispatches campaign broadcast to opt-in recipients, prevents double-send, and supports 1-click unsubscribe', async () => {
    prismaMock.pengguna.findUnique.mockResolvedValue({
      id: 1,
      nama: 'Owner SOJU',
      email: 'owner@soju.test',
      peran: 'SUPER_ADMIN',
      aktif: true,
    });

    prismaMock.kampanyePelanggan.findUnique.mockResolvedValue({
      id: 88,
      judul: 'Promo Gajian Desember',
      subjek: 'Halo {{nama}}, ada promo {{menu_favorit}}!',
      isi: 'Khusus {{nama}}, dapatkan diskon 10% untuk {{menu_favorit}}.',
      segmen: 'SEMUA_BERIZIN',
      channel: 'EMAIL_DAN_PUSH',
      filterTag: null,
      hariTidakMemesan: null,
      status: StatusKampanyePelanggan.DRAF,
    });
    prismaMock.kampanyePelanggan.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.pelanggan.findMany.mockResolvedValue([
      {
        id: 10,
        nama: 'Kak Rani',
        email: 'rani@soju.test',
        noTelepon: '081234567890',
        dibuatPada: new Date(),
        terakhirMasukPada: new Date(),
        unsubscribeToken: 'abcdef0123456789abcdef0123456789',
        tags: ['VIP'],
        pesanan: [
          {
            total: 90000,
            status: 'SELESAI',
            paymentStatus: 'PAID',
            dibuatPada: new Date(),
            item: [{ namaProduk: 'Dimsum Ayam', jumlah: 3 }],
          },
        ],
      },
    ]);
    prismaMock.logPengirimanKampanye.create.mockResolvedValue({ id: 1 });
    prismaMock.kampanyePelanggan.update.mockResolvedValue({
      id: 88,
      judul: 'Promo Gajian Desember',
      status: StatusKampanyePelanggan.TERKIRIM,
      channel: 'EMAIL_DAN_PUSH',
      totalTarget: 1,
      totalTerkirim: 1,
      totalGagal: 0,
      dikirimPada: new Date(),
      pengguna: { id: 1, nama: 'Owner SOJU' },
    });

    const sendRes = await request(app)
      .post('/api/v1/customer-campaigns/88/send')
      .set('Authorization', `Bearer ${makeAdminToken(1, 'owner@soju.test')}`);

    expect(sendRes.status).toBe(200);
    expect(sendRes.body.data.status).toBe('TERKIRIM');
    expect(sendRes.body.data.totalTerkirim).toBe(1);
    expect(prismaMock.logPengirimanKampanye.create).toHaveBeenCalledTimes(1);

    // Double-send protection (409)
    prismaMock.kampanyePelanggan.findUnique.mockResolvedValueOnce({
      id: 88,
      judul: 'Promo Gajian Desember',
      status: StatusKampanyePelanggan.TERKIRIM,
    });
    const dupRes = await request(app)
      .post('/api/v1/customer-campaigns/88/send')
      .set('Authorization', `Bearer ${makeAdminToken(1, 'owner@soju.test')}`);
    expect(dupRes.status).toBe(409);

    // 1-click Unsubscribe endpoint
    prismaMock.pelanggan.findFirst.mockResolvedValue({
      id: 10,
      nama: 'Kak Rani',
      email: 'rani@soju.test',
      promosiDiizinkan: true,
    });
    prismaMock.pelanggan.update.mockResolvedValue({ id: 10, promosiDiizinkan: false });

    const unsubRes = await request(app).get(
      '/api/customer/unsubscribe?token=abcdef0123456789abcdef0123456789'
    );
    expect(unsubRes.status).toBe(200);
    expect(unsubRes.text).toContain('Berhenti Berlangganan Berhasil');
    expect(prismaMock.pelanggan.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 10 },
        data: expect.objectContaining({ promosiDiizinkan: false }),
      })
    );
  });
});
