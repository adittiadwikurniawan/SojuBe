import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    pengguna: { findUnique: vi.fn() },
    produk: { findUnique: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    produkVarian: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    aturanHarga: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    voucher: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    jenisTransaksi: { findFirst: vi.fn() },
    transaksi: { create: vi.fn() },
    logAudit: { create: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}));

vi.mock('../src/utils/database', () => ({ default: prismaMock }));

import app from '../src/index';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key';

const makeToken = (id: number, email: string) =>
  jwt.sign({ id, email }, JWT_SECRET, { expiresIn: '1h' });

describe('Tahap 3 RBAC — Promos, Vouchers, Variants & Pricing Simulator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.logAudit.create.mockResolvedValue({ id: 1 });
  });

  const mockRole = (peran: 'ADMIN' | 'SUPER_ADMIN') => {
    prismaMock.pengguna.findUnique.mockResolvedValue({
      id: peran === 'SUPER_ADMIN' ? 1 : 2,
      nama: peran === 'SUPER_ADMIN' ? 'Owner' : 'Staf Dapur',
      email: peran === 'SUPER_ADMIN' ? 'owner@soju.test' : 'admin@soju.test',
      peran,
      aktif: true,
    });
  };

  it('blocks ADMIN (403) from creating promos or vouchers, while allowing SUPER_ADMIN (201)', async () => {
    mockRole('ADMIN');
    const adminToken = makeToken(2, 'admin@soju.test');

    const resRule = await request(app)
      .post('/api/v1/promos/rules')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ nama: 'Diskon 10%', tipe: 'PROMO_PUBLIK', tipePotongan: 'PERSEN', nilai: 10 });
    expect(resRule.status).toBe(403);

    const resVoucher = await request(app)
      .post('/api/v1/promos/vouchers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ kode: 'SOJU10', nama: 'Voucher 10%', tipePotongan: 'PERSEN', nilai: 10 });
    expect(resVoucher.status).toBe(403);

    mockRole('SUPER_ADMIN');
    const superToken = makeToken(1, 'owner@soju.test');
    prismaMock.aturanHarga.create.mockResolvedValue({
      id: 11,
      nama: 'Diskon 10%',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 10,
      minQty: 1,
      produkId: null,
      produkVarianId: null,
      berlakuMulai: new Date(),
      berlakuSampai: new Date(Date.now() + 86_400_000),
      kuotaTotal: null,
      terpakai: 0,
      limitPerUser: null,
      prioritas: 10,
      bolehDigabung: false,
      aktif: true,
      produk: null,
      produkVarian: null,
      dibuatPada: new Date(),
    });

    const okRes = await request(app)
      .post('/api/v1/promos/rules')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ nama: 'Diskon 10%', tipe: 'PROMO_PUBLIK', tipePotongan: 'PERSEN', nilai: 10 });
    expect(okRes.status).toBe(201);
    expect(okRes.body.data.nama).toBe('Diskon 10%');
  });

  it('blocks ADMIN (403) from editing variant price/hargaMinimum but allows availability toggle (200)', async () => {
    mockRole('ADMIN');
    const adminToken = makeToken(2, 'admin@soju.test');

    prismaMock.produkVarian.findFirst.mockResolvedValue({
      id: 5,
      produkId: 1,
      namaVarian: 'Original',
      harga: 30000,
      hargaMinimum: 22000,
      aktif: true,
    });

    const denied = await request(app)
      .put('/api/v1/products/1/variants/5')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ harga: 25000 });
    expect(denied.status).toBe(403);

    prismaMock.produkVarian.update.mockResolvedValue({
      id: 5,
      produkId: 1,
      namaVarian: 'Original',
      harga: 30000,
      hargaMinimum: 22000,
      aktif: false,
    });
    prismaMock.produkVarian.findMany.mockResolvedValue([]);
    prismaMock.produk.update.mockResolvedValue({ id: 1, varian: null });

    const okToggle = await request(app)
      .put('/api/v1/products/1/variants/5')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ aktif: false });
    expect(okToggle.status).toBe(200);
    expect(okToggle.body.data.aktif).toBe(false);
  });

  it('rejects out-of-range promo discount (PERSEN > 100 or NOMINAL > 999_999_999) with 400', async () => {
    mockRole('SUPER_ADMIN');
    const superToken = makeToken(1, 'owner@soju.test');

    const badPercent = await request(app)
      .post('/api/v1/promos/rules')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ nama: 'Diskon Gagal', tipe: 'PROMO_PUBLIK', tipePotongan: 'PERSEN', nilai: 150 });
    expect(badPercent.status).toBe(400);

    const badNominal = await request(app)
      .post('/api/v1/promos/rules')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        nama: 'Potongan Terlalu Besar',
        tipe: 'PROMO_PUBLIK',
        tipePotongan: 'NOMINAL',
        nilai: 1_500_000_000,
      });
    expect(badNominal.status).toBe(400);
  });

  it('simulates live pricing with minimum-price guardrail via POST /api/v1/promos/simulate', async () => {
    mockRole('SUPER_ADMIN');
    const superToken = makeToken(1, 'owner@soju.test');
    prismaMock.produk.findMany.mockResolvedValue([]);
    prismaMock.aturanHarga.findMany.mockResolvedValue([]);

    const res = await request(app)
      .post('/api/v1/promos/simulate')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        items: [{ produkId: 0, nama: 'Dimsum', qty: 1, hargaNormal: 30000, hargaMinimum: 22000 }],
        previewRules: [
          {
            nama: 'Flash Sale Rp5.000',
            tipe: 'FLASH_SALE',
            tipePotongan: 'NOMINAL',
            nilai: 5000,
            bolehDigabung: true,
          },
        ],
        previewVoucher: {
          kode: 'SUPER5K',
          nama: 'Voucher Rp5.000',
          tipePotongan: 'NOMINAL',
          nilai: 5000,
          bolehDigabung: true,
        },
      });

    expect(res.status).toBe(200);
    expect(res.body.data.totalAkhir).toBe(22000);
    expect(res.body.data.terkunciHargaMinimum).toBe(true);
  });
});
