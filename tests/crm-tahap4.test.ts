import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Prisma, StatusKampanyePelanggan, StatusKomplain } from '@prisma/client';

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
    komplainPelanggan: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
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
const makeCustomerToken = (id = 10, email = 'rani@soju.test') =>
  jwt.sign({ id, email, type: 'customer' }, JWT_SECRET, { expiresIn: '1h' });

describe('Tahap 4 — CRM 360°, Komplain Pelanggan & Broadcast Kampanye', () => {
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

  it('computes Profil 360° metrics: Gold/Silver/Bronze, Poin 1/Rp10.000, Menu Favorit, and Auto-Segments', () => {
    const now = new Date('2026-12-06T10:00:00Z');

    // Gold / Pelanggan Setia
    const gold = computeCustomerProfile360({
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
    expect(gold.totalBelanja).toBe(1550000);
    expect(gold.levelMember).toBe('Gold');
    expect(gold.poinEstimasi).toBe(155);
    expect(gold.segmen).toBe('SETIA');
    expect(gold.menuFavorit[0]).toBe('Dimsum Ayam');

    // Lama Tidak Order (> 45 hari)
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
    expect(dormant.segmen).toBe('LAMA_TIDAK_ORDER');
    expect(dormant.levelMember).toBe('Bronze');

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

  it('handles customer complaint submission and admin resolution lifecycle', async () => {
    // 1. Customer submits complaint
    prismaMock.pelanggan.findUnique.mockResolvedValue({
      id: 10,
      nama: 'Kak Rani',
      email: 'rani@soju.test',
      aktif: true,
    });
    prismaMock.komplainPelanggan.create.mockResolvedValue({
      id: 55,
      kode: 'KMP-20261206-123',
      pelangganId: 10,
      pesananId: null,
      judul: 'Kemasan agak penyok',
      deskripsi: 'Pack dimsum bagian sudut sedikit sobek saat diterima.',
      status: StatusKomplain.BARU,
      tanggapanAdmin: null,
      dibuatPada: new Date(),
      pesanan: null,
    });

    const createRes = await request(app)
      .post('/api/customer/komplain')
      .set('Authorization', `Bearer ${makeCustomerToken(10, 'rani@soju.test')}`)
      .send({
        judul: 'Kemasan agak penyok',
        deskripsi: 'Pack dimsum bagian sudut sedikit sobek saat diterima.',
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.status).toBe('BARU');

    // 2. Admin resolves complaint
    prismaMock.pengguna.findUnique.mockResolvedValue({
      id: 2,
      nama: 'Admin Dapur',
      email: 'admin@soju.test',
      peran: 'ADMIN',
      aktif: true,
    });
    prismaMock.komplainPelanggan.findUnique.mockResolvedValue({
      id: 55,
      kode: 'KMP-20261206-123',
      pelangganId: 10,
      judul: 'Kemasan agak penyok',
      status: StatusKomplain.BARU,
      tanggapanAdmin: null,
      diselesaikanPada: null,
      pelanggan: { id: 10, nama: 'Kak Rani' },
    });
    prismaMock.komplainPelanggan.update.mockResolvedValue({
      id: 55,
      kode: 'KMP-20261206-123',
      pelangganId: 10,
      judul: 'Kemasan agak penyok',
      status: StatusKomplain.SELESAI,
      tanggapanAdmin: 'Mohon maaf kak, pengganti pack baru sudah kami kirimkan.',
      diselesaikanPada: new Date(),
      pelanggan: { id: 10, nama: 'Kak Rani', email: 'rani@soju.test', noTelepon: '08123' },
      pesanan: null,
      penangan: { id: 2, nama: 'Admin Dapur' },
    });

    const updateRes = await request(app)
      .patch('/api/v1/complaints/55')
      .set('Authorization', `Bearer ${makeAdminToken(2, 'admin@soju.test')}`)
      .send({
        status: 'SELESAI',
        tanggapanAdmin: 'Mohon maaf kak, pengganti pack baru sudah kami kirimkan.',
      });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.status).toBe('SELESAI');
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
