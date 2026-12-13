import { Router, Response } from 'express';
import { AksiLog } from '@prisma/client';
import * as XLSX from 'xlsx';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { logManualAction } from '../services/auditLogService';
import {
  computeCustomerProfile360,
  CUSTOMER_SEGMENT_LABELS,
  CustomerSegmentCode,
  parseCustomerTags,
  sanitizeCustomerTags,
} from '../services/crmAnalyticsService';
import { revokeAllSessionsForTarget } from '../services/sessionService';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';

const router = Router();
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

const VALID_SEGMENS = new Set<string>(['AKTIF', 'PERLU_FOLLOW_UP']);

async function loadEnrichedCustomers(params: {
  q?: string;
  status?: string;
  lamaTidakLoginHari?: number;
  segmen?: string;
  tag?: string;
  sort?: string;
}) {
  const where: any = {};
  if (params.status && params.status !== 'semua') {
    where.aktif = params.status === 'aktif';
  }
  const conditions: any[] = [];
  if (params.q) {
    conditions.push({
      OR: [
        { nama: { contains: params.q } },
        { email: { contains: params.q } },
        { noTelepon: { contains: params.q } },
      ],
    });
  }
  if (params.lamaTidakLoginHari !== undefined) {
    const cutoff = new Date(Date.now() - params.lamaTidakLoginHari * 24 * 60 * 60 * 1000);
    conditions.push({
      OR: [{ terakhirMasukPada: null }, { terakhirMasukPada: { lt: cutoff } }],
    });
  }
  if (conditions.length) where.AND = conditions;

  const rawCustomers = await prisma.pelanggan.findMany({
    where,
    select: {
      id: true,
      nama: true,
      email: true,
      noTelepon: true,
      alamat: true,
      aktif: true,
      promosiDiizinkan: true,
      catatanCrm: true,
      tags: true,
      dibuatPada: true,
      terakhirMasukPada: true,
      _count: { select: { pesanan: true } },
      pesanan: {
        orderBy: { dibuatPada: 'desc' },
        select: {
          kode: true,
          status: true,
          paymentStatus: true,
          dibuatPada: true,
          total: true,
          item: {
            select: {
              namaProduk: true,
              jumlah: true,
            },
          },
        },
      },
    },
    orderBy: { dibuatPada: 'desc' },
  });

  const now = new Date();
  let enriched = rawCustomers.map((c) => {
    const tags = parseCustomerTags(c.tags);
    const metrics = computeCustomerProfile360({
      dibuatPada: c.dibuatPada,
      terakhirMasukPada: c.terakhirMasukPada,
      pesanan: c.pesanan,
      now,
    });
    return {
      id: c.id,
      nama: c.nama,
      email: c.email,
      noTelepon: c.noTelepon,
      alamat: c.alamat,
      aktif: c.aktif,
      promosiDiizinkan: c.promosiDiizinkan,
      catatanCrm: c.catatanCrm ?? '',
      tags,
      dibuatPada: c.dibuatPada,
      terakhirMasukPada: c.terakhirMasukPada,
      _count: c._count,
      pesanan: c.pesanan.slice(0, 1).map((p) => ({
        kode: p.kode,
        status: p.status,
        dibuatPada: p.dibuatPada,
        total: p.total,
      })),
      ...metrics,
    };
  });

  if (params.segmen) {
    const upper = params.segmen.trim().toUpperCase();
    const mapped =
      upper === 'PELANGGAN_AKTIF'
        ? 'AKTIF'
        : upper === 'LAMA_TIDAK_ORDER' || upper === 'PROSPEK'
          ? 'PERLU_FOLLOW_UP'
          : upper;
    if (VALID_SEGMENS.has(mapped)) {
      const targetSeg = mapped as CustomerSegmentCode;
      enriched = enriched.filter((c) => c.segmen === targetSeg);
    }
  }

  if (params.tag && params.tag.trim()) {
    const targetTag = params.tag.trim().toLowerCase();
    enriched = enriched.filter((c) =>
      c.tags.some((t) => t.toLowerCase() === targetTag)
    );
  }

  if (params.sort === 'belanja_desc' || params.sort === 'ltv_desc') {
    enriched.sort((a, b) => b.totalBelanja - a.totalBelanja);
  } else if (params.sort === 'order_desc') {
    enriched.sort((a, b) => (b._count?.pesanan ?? 0) - (a._count?.pesanan ?? 0));
  }

  return enriched;
}

router.get('/summary', async (_req: AuthRequest, res: Response, next) => {
  try {
    const [total, aktif, nonaktif, promosiDiizinkan, allCustomers] = await Promise.all([
      prisma.pelanggan.count(),
      prisma.pelanggan.count({ where: { aktif: true } }),
      prisma.pelanggan.count({ where: { aktif: false } }),
      prisma.pelanggan.count({ where: { promosiDiizinkan: true, aktif: true } }),
      prisma.pelanggan.findMany({
        select: {
          dibuatPada: true,
          terakhirMasukPada: true,
          pesanan: {
            select: {
              total: true,
              status: true,
              paymentStatus: true,
              dibuatPada: true,
            },
          },
        },
      }),
    ]);

    const now = new Date();
    let pelangganAktif = 0;
    let perluFollowUp = 0;
    let omzetPelanggan = 0;
    let customersWithOrders = 0;
    let repeatCustomers = 0;

    for (const c of allCustomers) {
      const m = computeCustomerProfile360({
        dibuatPada: c.dibuatPada,
        terakhirMasukPada: c.terakhirMasukPada,
        pesanan: c.pesanan,
        now,
      });
      omzetPelanggan += m.totalBelanja;
      if (m.totalPesananSelesai >= 1) customersWithOrders += 1;
      if (m.totalPesananSelesai >= 2) repeatCustomers += 1;
      if (m.segmen === 'AKTIF') pelangganAktif += 1;
      else perluFollowUp += 1;
    }

    const repeatRatePct =
      customersWithOrders > 0
        ? Math.round((repeatCustomers / customersWithOrders) * 100)
        : 0;

    res.json(
      successResponse({
        total,
        aktif,
        nonaktif,
        promosiDiizinkan,
        pelangganAktif,
        perluFollowUp,
        repeatRatePct,
        omzetPelanggan,
      })
    );
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/customers/export — Unduh Excel (.xlsx) data pelanggan terfilter
router.get('/export', async (req: AuthRequest, res: Response, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status : 'semua';
    const segmen = typeof req.query.segmen === 'string' ? req.query.segmen.trim() : '';
    const tag = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'terbaru';

    const enriched = await loadEnrichedCustomers({ q, status, segmen, tag, sort });

    const rows = enriched.map((c, idx) => ({
      No: idx + 1,
      Nama: c.nama,
      Email: c.email,
      'No. WhatsApp': c.noTelepon,
      'Status Pelanggan': c.segmenLabel || CUSTOMER_SEGMENT_LABELS[c.segmen],
      'Total Pesanan': c._count?.pesanan ?? 0,
      'Total Belanja (Rp)': c.totalBelanja,
      'Rata-Rata Order (Rp)': c.rataRataOrder,
      'Menu Favorit': c.menuFavorit.join(', ') || '-',
      Tag: c.tags.join(', ') || '-',
      'Catatan Internal': c.catatanCrm || '-',
      'Izin Promo': c.promosiDiizinkan ? 'Ya' : 'Tidak',
      'Status Akun': c.aktif ? 'Aktif' : 'Nonaktif',
      'Bergabung Pada': new Date(c.dibuatPada).toLocaleDateString('id-ID'),
    }));

    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.json_to_sheet(
      rows.length > 0 ? rows : [{ Info: 'Belum ada data pelanggan sesuai filter.' }]
    );
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Pelanggan SOJU');

    const buffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const dateStamp = new Date().toISOString().slice(0, 10);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="pelanggan_soju_${dateStamp}.xlsx"`
    );
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

router.get('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status : 'semua';
    const segmen = typeof req.query.segmen === 'string' ? req.query.segmen.trim() : '';
    const tag = typeof req.query.tag === 'string' ? req.query.tag.trim() : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort.trim() : 'terbaru';
    const lamaTidakLoginHari =
      req.query.lamaTidakLoginHari === undefined
        ? undefined
        : Number(req.query.lamaTidakLoginHari);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));

    if (!['semua', 'aktif', 'nonaktif'].includes(status)) {
      throw errorResponse('Filter status akun tidak valid');
    }
    if (
      lamaTidakLoginHari !== undefined &&
      (!Number.isInteger(lamaTidakLoginHari) ||
        lamaTidakLoginHari < 1 ||
        lamaTidakLoginHari > 3650)
    ) {
      throw errorResponse('Filter lama tidak login tidak valid');
    }

    const allEnriched = await loadEnrichedCustomers({
      q,
      status,
      lamaTidakLoginHari,
      segmen,
      tag,
      sort,
    });

    const total = allEnriched.length;
    const start = (page - 1) * limit;
    const customers = allEnriched.slice(start, start + limit);

    res.json(
      successResponse({
        customers,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
      })
    );
  } catch (error) {
    next(error);
  }
});

router.get('/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID customer tidak valid');
    const customer = await prisma.pelanggan.findUnique({
      where: { id },
      select: {
        id: true,
        nama: true,
        email: true,
        noTelepon: true,
        alamat: true,
        aktif: true,
        promosiDiizinkan: true,
        promosiDisetujuiPada: true,
        promosiBerhentiPada: true,
        catatanCrm: true,
        tags: true,
        dibuatPada: true,
        diubahPada: true,
        terakhirMasukPada: true,
        _count: { select: { pesanan: true } },
        pesanan: {
          take: 100,
          orderBy: { dibuatPada: 'desc' },
          include: { item: true },
        },
      },
    });
    if (!customer) throw errorResponse('Customer tidak ditemukan', 404);

    const metrics = computeCustomerProfile360({
      dibuatPada: customer.dibuatPada,
      terakhirMasukPada: customer.terakhirMasukPada,
      pesanan: customer.pesanan,
    });

    res.json(
      successResponse({
        ...customer,
        catatanCrm: customer.catatanCrm ?? '',
        tags: parseCustomerTags(customer.tags),
        ...metrics,
      })
    );
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/customers/:id/crm — ADMIN & SUPER_ADMIN dapat memperbarui catatan internal & tag pelanggan
router.patch('/:id/crm', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID customer tidak valid', 400);

    const existing = await prisma.pelanggan.findUnique({
      where: { id },
      select: { id: true, nama: true, catatanCrm: true, tags: true, promosiDiizinkan: true },
    });
    if (!existing) throw errorResponse('Customer tidak ditemukan', 404);

    const updateData: any = {};
    if (req.body?.catatanCrm !== undefined) {
      if (typeof req.body.catatanCrm !== 'string') {
        throw errorResponse('Catatan internal harus berupa teks', 400);
      }
      updateData.catatanCrm = req.body.catatanCrm.trim().slice(0, 2000) || null;
    }

    if (req.body?.tags !== undefined) {
      const cleanTags = sanitizeCustomerTags(req.body.tags);
      updateData.tags = cleanTags;
    }

    if (req.body?.promosiDiizinkan !== undefined) {
      if (typeof req.body.promosiDiizinkan !== 'boolean') {
        throw errorResponse('Pilihan izin promo harus berupa boolean', 400);
      }
      updateData.promosiDiizinkan = req.body.promosiDiizinkan;
      if (req.body.promosiDiizinkan) {
        updateData.promosiDisetujuiPada = new Date();
        updateData.promosiBerhentiPada = null;
      } else {
        updateData.promosiBerhentiPada = new Date();
      }
    }

    const updated = await prisma.pelanggan.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        nama: true,
        email: true,
        catatanCrm: true,
        tags: true,
        promosiDiizinkan: true,
      },
    });

    await logManualAction(
      req.user!.id,
      'pelanggan',
      AksiLog.UBAH,
      `CRM ${existing.nama}`,
      'Memperbarui catatan internal & tag pelanggan',
      id,
      { catatanCrm: existing.catatanCrm, tags: existing.tags },
      { catatanCrm: updated.catatanCrm, tags: updated.tags }
    );

    res.json(
      successResponse(
        {
          ...updated,
          catatanCrm: updated.catatanCrm ?? '',
          tags: parseCustomerTags(updated.tags),
        },
        'Profil pelanggan berhasil diperbarui'
      )
    );
  } catch (error) {
    next(error);
  }
});

router.patch(
  '/:id/status',
  authorizeRoles('SUPER_ADMIN'),
  async (req: AuthRequest, res: Response, next) => {
    try {
      const id = Number(req.params.id);
      const aktif = req.body?.aktif;
      if (!Number.isInteger(id) || id < 1 || typeof aktif !== 'boolean') {
        throw errorResponse('ID atau status akun tidak valid');
      }
      const existing = await prisma.pelanggan.findUnique({
        where: { id },
        select: { id: true, nama: true, aktif: true },
      });
      if (!existing) throw errorResponse('Customer tidak ditemukan', 404);
      if (existing.aktif === aktif) {
        return res.json(successResponse(existing, 'Status akun tidak berubah'));
      }
      const updated = await prisma.pelanggan.update({
        where: { id },
        data: { aktif },
        select: { id: true, nama: true, email: true, aktif: true },
      });
      if (!aktif) {
        await revokeAllSessionsForTarget('CUSTOMER', id);
      }
      await logManualAction(
        req.user!.id,
        'pelanggan',
        AksiLog.UBAH,
        `Customer #${id}`,
        aktif ? 'Akun customer diaktifkan kembali' : 'Akun customer dinonaktifkan',
        id,
        { aktif: existing.aktif },
        { aktif: updated.aktif }
      );
      res.json(
        successResponse(
          updated,
          aktif ? 'Akun customer diaktifkan kembali' : 'Akun customer dinonaktifkan'
        )
      );
    } catch (error) {
      next(error);
    }
  }
);

export default router;
