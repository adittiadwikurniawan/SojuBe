import { Router, Response } from 'express';
import { randomInt } from 'crypto';
import { AksiLog, StatusKomplain } from '@prisma/client';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { logManualAction } from '../services/auditLogService';
import { notifyCustomer } from '../services/notificationService';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';

const router = Router();
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

const VALID_STATUSES = new Set<string>(Object.values(StatusKomplain));

export function generateComplaintCode(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const suffix = String(randomInt(100, 999));
  return `KMP-${y}${m}${d}-${suffix}`;
}

// GET /api/v1/complaints — Daftar komplain pelanggan dengan ringkasan status
router.get('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const where: any = {};
    if (status && status !== 'SEMUA') {
      if (!VALID_STATUSES.has(status)) {
        throw errorResponse('Filter status komplain tidak valid', 400);
      }
      where.status = status as StatusKomplain;
    }
    if (q) {
      where.OR = [
        { kode: { contains: q } },
        { judul: { contains: q } },
        { deskripsi: { contains: q } },
        { pelanggan: { nama: { contains: q } } },
      ];
    }

    const [complaints, baruCount, diprosesCount, selesaiCount] = await Promise.all([
      prisma.komplainPelanggan.findMany({
        where,
        include: {
          pelanggan: { select: { id: true, nama: true, email: true, noTelepon: true } },
          pesanan: { select: { id: true, kode: true, total: true, status: true } },
          penangan: { select: { id: true, nama: true } },
        },
        orderBy: [{ status: 'asc' }, { dibuatPada: 'desc' }],
        take: 100,
      }),
      prisma.komplainPelanggan.count({ where: { status: StatusKomplain.BARU } }),
      prisma.komplainPelanggan.count({ where: { status: StatusKomplain.DIPROSES } }),
      prisma.komplainPelanggan.count({ where: { status: StatusKomplain.SELESAI } }),
    ]);

    res.json(
      successResponse({
        complaints,
        counts: {
          baru: baruCount,
          diproses: diprosesCount,
          selesai: selesaiCount,
          total: baruCount + diprosesCount + selesaiCount,
        },
      })
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/complaints — Catat komplain manual dari WhatsApp/Telepon
router.post('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const pelangganId = Number(req.body?.pelangganId);
    const pesananId = req.body?.pesananId ? Number(req.body.pesananId) : null;
    const judul = typeof req.body?.judul === 'string' ? req.body.judul.trim() : '';
    const deskripsi = typeof req.body?.deskripsi === 'string' ? req.body.deskripsi.trim() : '';

    if (!Number.isInteger(pelangganId) || pelangganId < 1) {
      throw errorResponse('Pelanggan wajib dipilih', 400);
    }
    if (!judul || judul.length < 3) {
      throw errorResponse('Judul keluhan minimal 3 karakter', 400);
    }
    if (!deskripsi || deskripsi.length < 5) {
      throw errorResponse('Rincian keluhan minimal 5 karakter', 400);
    }

    const customer = await prisma.pelanggan.findUnique({
      where: { id: pelangganId },
      select: { id: true, nama: true },
    });
    if (!customer) throw errorResponse('Pelanggan tidak ditemukan', 404);

    if (pesananId !== null) {
      const order = await prisma.pesananPelanggan.findFirst({
        where: { id: pesananId, pelangganId },
        select: { id: true },
      });
      if (!order) throw errorResponse('Pesanan tidak ditemukan untuk pelanggan ini', 404);
    }

    const kode = generateComplaintCode();
    const created = await prisma.komplainPelanggan.create({
      data: {
        kode,
        pelangganId,
        pesananId,
        judul: judul.slice(0, 150),
        deskripsi: deskripsi.slice(0, 2000),
        status: StatusKomplain.BARU,
        ditanganiOleh: req.user!.id,
      },
      include: {
        pelanggan: { select: { id: true, nama: true, email: true, noTelepon: true } },
        pesanan: { select: { id: true, kode: true, total: true, status: true } },
        penangan: { select: { id: true, nama: true } },
      },
    });

    await logManualAction(
      req.user!.id,
      'komplain_pelanggan',
      AksiLog.TAMBAH,
      created.kode,
      `Komplain dicatat untuk ${customer.nama}: ${created.judul}`,
      created.id
    );

    res.status(201).json(successResponse(created, 'Komplain pelanggan berhasil dicatat'));
  } catch (error) {
    next(error);
  }
});

// PATCH /api/v1/complaints/:id — Perbarui status (BARU/DIPROSES/SELESAI) & tanggapan admin
router.patch('/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID komplain tidak valid', 400);

    const existing = await prisma.komplainPelanggan.findUnique({
      where: { id },
      include: { pelanggan: { select: { id: true, nama: true } } },
    });
    if (!existing) throw errorResponse('Komplain tidak ditemukan', 404);

    const nextStatusRaw =
      typeof req.body?.status === 'string' ? req.body.status.trim().toUpperCase() : undefined;
    if (nextStatusRaw !== undefined && !VALID_STATUSES.has(nextStatusRaw)) {
      throw errorResponse('Status komplain tidak valid (BARU, DIPROSES, SELESAI)', 400);
    }
    const nextStatus = (nextStatusRaw as StatusKomplain | undefined) ?? existing.status;
    const tanggapanAdmin =
      typeof req.body?.tanggapanAdmin === 'string'
        ? req.body.tanggapanAdmin.trim().slice(0, 2000) || null
        : existing.tanggapanAdmin;

    const updated = await prisma.komplainPelanggan.update({
      where: { id },
      data: {
        status: nextStatus,
        tanggapanAdmin,
        ditanganiOleh: req.user!.id,
        diselesaikanPada:
          nextStatus === StatusKomplain.SELESAI
            ? existing.diselesaikanPada ?? new Date()
            : null,
      },
      include: {
        pelanggan: { select: { id: true, nama: true, email: true, noTelepon: true } },
        pesanan: { select: { id: true, kode: true, total: true, status: true } },
        penangan: { select: { id: true, nama: true } },
      },
    });

    await logManualAction(
      req.user!.id,
      'komplain_pelanggan',
      AksiLog.UBAH,
      updated.kode,
      `Status komplain diperbarui menjadi ${nextStatus}`,
      id,
      { status: existing.status, tanggapanAdmin: existing.tanggapanAdmin },
      { status: updated.status, tanggapanAdmin: updated.tanggapanAdmin }
    );

    const statusText =
      nextStatus === StatusKomplain.SELESAI
        ? 'telah diselesaikan'
        : nextStatus === StatusKomplain.DIPROSES
          ? 'sedang ditangani'
          : 'telah diperbarui';

    void notifyCustomer(existing.pelangganId, {
      tipe: 'KOMPLAIN_UPDATE',
      judul: `Keluhan #${updated.kode} ${statusText}`,
      pesan: tanggapanAdmin
        ? `Tanggapan SOJU FnB: ${tanggapanAdmin.slice(0, 240)}`
        : `Keluhan "${updated.judul}" ${statusText} oleh tim SOJU FnB.`,
      actionUrl: '/dashboard-customer/pesanan',
      meta: { komplainId: updated.id, kode: updated.kode, status: updated.status },
    });

    res.json(successResponse(updated, 'Status komplain berhasil diperbarui'));
  } catch (error) {
    next(error);
  }
});

export default router;
