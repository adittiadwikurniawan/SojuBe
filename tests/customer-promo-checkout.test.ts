import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    pelanggan: { findUnique: vi.fn(), update: vi.fn() },
    produk: { findMany: vi.fn(), findUnique: vi.fn() },
    aturanHarga: { findMany: vi.fn(), updateMany: vi.fn() },
    voucher: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    voucherPakai: { groupBy: vi.fn(), create: vi.fn() },
    pesananPelanggan: { create: vi.fn() },
    pengguna: { findMany: vi.fn() },
    notifikasi: { create: vi.fn(), createMany: vi.fn() },
    pushSubscription: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../src/utils/database', () => ({ default: prismaMock }));

import app from '../src/index';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key';
const makeCustomerToken = (id = 7, email = 'pembeli@soju.test') =>
  jwt.sign({ id, email, type: 'customer' }, JWT_SECRET, { expiresIn: '1h' });

const activeWindow = {
  berlakuMulai: new Date(Date.now() - 3_600_000),
  berlakuSampai: new Date(Date.now() + 86_400_000),
};

describe('Customer Storefront Promo Badges & Checkout Voucher', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.MIDTRANS_MOCK_MODE = 'true';
    prismaMock.pengguna.findMany.mockResolvedValue([]);
    prismaMock.pushSubscription.findMany.mockResolvedValue([]);
    prismaMock.notifikasi.create.mockResolvedValue({ id: 1 });
    prismaMock.notifikasi.createMany.mockResolvedValue({ count: 0 });
    prismaMock.voucherPakai.groupBy.mockResolvedValue([]);
  });

  it('GET /api/public/products computes promo badge & clamped hargaPromo without leaking hargaMinimum', async () => {
    prismaMock.produk.findMany.mockResolvedValue([
      {
        id: 10,
        kode: 'FRZ-01',
        namaBarang: 'Dimsum Ayam Udang',
        varian: 'Original',
        satuan: 'pack',
        hargaDefault: new Prisma.Decimal(30000),
        gambar: null,
        gambarUrl: null,
        deskripsi: 'Dimsum segar frozen',
        aktif: true,
        dibuatPada: new Date(),
        varianList: [
          {
            id: 101,
            namaVarian: 'Original',
            harga: new Prisma.Decimal(30000),
            hargaMinimum: new Prisma.Decimal(22000),
            stok: 20,
            stokMinimum: 5,
            beratGram: 500,
          },
        ],
      },
    ]);

    prismaMock.aturanHarga.findMany.mockResolvedValue([
      {
        id: 50,
        nama: 'Flash Sale Weekend 50%',
        tipe: 'FLASH_SALE',
        tipePotongan: 'PERSEN',
        nilai: new Prisma.Decimal(50),
        minQty: 1,
        produkId: 10,
        produkVarianId: null,
        ...activeWindow,
        kuotaTotal: 50,
        terpakai: 2,
        prioritas: 1,
        bolehDigabung: false,
        aktif: true,
      },
    ]);

    const res = await request(app).get('/api/public/products');
    expect(res.status).toBe(200);
    const product = res.body.data[0];
    expect(product.promo).toBeTruthy();
    // 50% of 30000 = 15000, clamped safely to hargaMinimum 22000!
    expect(product.promo.hargaNormal).toBe(30000);
    expect(product.promo.hargaPromo).toBe(22000);
    expect(product.promo.diskonNominal).toBe(8000);
    expect(product.promo.badgeLabel).toContain('Flash Sale');
    // hargaMinimum MUST NEVER leak to public API
    expect(product.varianList[0].hargaMinimum).toBeUndefined();
    expect(product.promo.hargaMinimum).toBeUndefined();
  });

  it('POST /api/customer/checkout/preview calculates promo + voucher + availableVouchers and hides totalHargaMinimum', async () => {
    const token = makeCustomerToken(7, 'pembeli@soju.test');
    prismaMock.pelanggan.findUnique.mockResolvedValue({
      id: 7,
      nama: 'Siti Aminah',
      email: 'pembeli@soju.test',
      noTelepon: '081234567890',
      alamat: 'Jl. Melati No. 12, Malang',
      aktif: true,
      keranjang: [{ productId: 10, varian: 'Original', jumlah: 2, catatan: '' }],
    });
    prismaMock.produk.findMany.mockResolvedValue([
      {
        id: 10,
        namaBarang: 'Dimsum Ayam Udang',
        varian: 'Original',
        satuan: 'pack',
        hargaDefault: new Prisma.Decimal(30000),
        gambar: null,
        varianList: [
          {
            id: 101,
            namaVarian: 'Original',
            harga: new Prisma.Decimal(30000),
            hargaMinimum: new Prisma.Decimal(22000),
          },
        ],
      },
    ]);
    prismaMock.aturanHarga.findMany.mockResolvedValue([
      {
        id: 1,
        nama: 'Diskon 10%',
        tipe: 'PROMO_PUBLIK',
        tipePotongan: 'PERSEN',
        nilai: new Prisma.Decimal(10),
        minQty: 1,
        produkId: null,
        produkVarianId: null,
        ...activeWindow,
        kuotaTotal: null,
        terpakai: 0,
        prioritas: 10,
        bolehDigabung: true,
        aktif: true,
      },
    ]);
    const voucherRow = {
      id: 9,
      kode: 'SOJUHEMAT',
      nama: 'Potongan Rp 5.000',
      tipePotongan: 'NOMINAL',
      nilai: new Prisma.Decimal(5000),
      minBelanja: new Prisma.Decimal(50000),
      maksPotongan: null,
      ...activeWindow,
      kuotaTotal: 100,
      terpakai: 3,
      limitPerUser: 1,
      bolehDigabung: true,
      aktif: true,
    };
    prismaMock.voucher.findUnique.mockResolvedValue(voucherRow);
    prismaMock.voucher.findMany.mockResolvedValue([voucherRow]);

    const res = await request(app)
      .post('/api/customer/checkout/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({ voucherKode: 'sojuhemat' });

    expect(res.status).toBe(200);
    expect(res.body.data.subtotalNormal).toBe(60000);
    expect(res.body.data.diskonPromo).toBe(6000);
    expect(res.body.data.diskonVoucher).toBe(5000);
    expect(res.body.data.totalAkhir).toBe(49000);
    expect(res.body.data.voucherDipakai?.kode).toBe('SOJUHEMAT');
    expect(res.body.data.availableVouchers).toHaveLength(1);
    expect(res.body.data.totalHargaMinimum).toBeUndefined();
  });

  it('POST /api/customer/checkout applies voucher, records VoucherPakai, and rejects invalid voucher code', async () => {
    const token = makeCustomerToken(7, 'pembeli@soju.test');
    prismaMock.pelanggan.findUnique.mockResolvedValue({
      id: 7,
      nama: 'Siti Aminah',
      email: 'pembeli@soju.test',
      noTelepon: '081234567890',
      alamat: 'Jl. Melati No. 12, Malang',
      aktif: true,
      keranjang: [{ productId: 10, varian: 'Original', jumlah: 2, catatan: '' }],
    });
    prismaMock.produk.findMany.mockResolvedValue([
      {
        id: 10,
        namaBarang: 'Dimsum Ayam Udang',
        varian: 'Original',
        satuan: 'pack',
        hargaDefault: new Prisma.Decimal(30000),
        gambar: null,
        varianList: [
          {
            id: 101,
            namaVarian: 'Original',
            harga: new Prisma.Decimal(30000),
            hargaMinimum: new Prisma.Decimal(22000),
          },
        ],
      },
    ]);
    prismaMock.aturanHarga.findMany.mockResolvedValue([]);
    prismaMock.voucher.findMany.mockResolvedValue([]);

    // 1) Invalid voucher code should return 400
    prismaMock.voucher.findUnique.mockResolvedValue(null);
    const badRes = await request(app)
      .post('/api/customer/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ alamat: 'Jl. Melati No. 12, Malang', voucherKode: 'TIDAKADA' });
    expect(badRes.status).toBe(400);
    expect(badRes.body.message).toContain('TIDAKADA');

    // 2) Valid voucher should discount order total and create VoucherPakai
    const voucherRow = {
      id: 9,
      kode: 'HEMAT5K',
      nama: 'Hemat 5 Ribu',
      tipePotongan: 'NOMINAL',
      nilai: new Prisma.Decimal(5000),
      minBelanja: new Prisma.Decimal(50000),
      maksPotongan: null,
      ...activeWindow,
      kuotaTotal: 20,
      terpakai: 1,
      limitPerUser: 1,
      bolehDigabung: false,
      aktif: true,
    };
    prismaMock.voucher.findUnique.mockResolvedValue(voucherRow);
    prismaMock.voucher.findMany.mockResolvedValue([voucherRow]);

    const txVoucherUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const txVoucherPakaiCreate = vi.fn().mockResolvedValue({ id: 99 });
    const txOrderCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: 501,
      ...data,
      item: data.item.create,
    }));
    const txCustomerUpdate = vi.fn().mockResolvedValue({ id: 7 });

    prismaMock.$transaction.mockImplementation(async (fn: any) =>
      fn({
        voucher: { updateMany: txVoucherUpdateMany },
        pesananPelanggan: { create: txOrderCreate },
        voucherPakai: { create: txVoucherPakaiCreate },
        aturanHarga: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        pelanggan: { update: txCustomerUpdate },
      })
    );

    const okRes = await request(app)
      .post('/api/customer/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ alamat: 'Jl. Melati No. 12, Malang', voucherKode: 'HEMAT5K' });

    expect(okRes.status).toBe(201);
    expect(Number(okRes.body.data.total)).toBe(55000);
    expect(okRes.body.data.pricing.diskonVoucher).toBe(5000);
    expect(txVoucherUpdateMany).toHaveBeenCalledTimes(1);
    expect(txVoucherPakaiCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          voucherId: 9,
          pelangganId: 7,
          pesananId: 501,
        }),
      })
    );
  });

  it('POST /api/customer/checkout/preview allows >20% voucher discount (e.g. 50%) when product has no explicit hargaMinimum', async () => {
    const token = makeCustomerToken(7, 'pembeli@soju.test');
    prismaMock.pelanggan.findUnique.mockResolvedValue({
      id: 7,
      aktif: true,
      keranjang: [{ productId: 20, varian: '', jumlah: 1, catatan: '' }],
    });
    prismaMock.produk.findMany.mockResolvedValue([
      {
        id: 20,
        namaBarang: 'Sosis Solo Jumbo',
        varian: null,
        satuan: 'pack',
        hargaDefault: new Prisma.Decimal(40000),
        gambar: null,
        varianList: [],
      },
    ]);
    prismaMock.aturanHarga.findMany.mockResolvedValue([]);
    const voucher50 = {
      id: 21,
      kode: 'DISKON50',
      nama: 'Diskon Setengah Harga',
      tipePotongan: 'PERSEN',
      nilai: new Prisma.Decimal(50),
      minBelanja: new Prisma.Decimal(0),
      maksPotongan: null,
      ...activeWindow,
      kuotaTotal: 100,
      terpakai: 0,
      limitPerUser: 5,
      bolehDigabung: false,
      aktif: true,
    };
    prismaMock.voucher.findUnique.mockResolvedValue(voucher50);
    prismaMock.voucher.findMany.mockResolvedValue([voucher50]);

    const res = await request(app)
      .post('/api/customer/checkout/preview')
      .set('Authorization', `Bearer ${token}`)
      .send({ voucherKode: 'DISKON50' });

    expect(res.status).toBe(200);
    expect(res.body.data.subtotalNormal).toBe(40000);
    // Harus penuh 50% (Rp 20.000), BUKAN mentok 20% (Rp 8.000)
    expect(res.body.data.diskonVoucher).toBe(20000);
    expect(res.body.data.totalAkhir).toBe(20000);
  });
});
