import { Router, Response } from 'express';
import {
  AksiLog,
  ChannelKampanye,
  SegmenKampanyePelanggan,
  StatusKampanyePelanggan,
} from '@prisma/client';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { logManualAction } from '../services/auditLogService';
import {
  dispatchCampaignBroadcast,
  sendTestCampaignEmail,
} from '../services/campaignDispatchService';
import { resolveCampaignRecipients } from '../services/crmAnalyticsService';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';

const router = Router();
const segmentNames = Object.values(SegmenKampanyePelanggan);
const channelNames = Object.values(ChannelKampanye);

const SEGMENT_ALIASES: Record<string, SegmenKampanyePelanggan> = {
  PELANGGAN_VIP: SegmenKampanyePelanggan.PELANGGAN_SETIA,
  REPEAT_BUYER: SegmenKampanyePelanggan.LANGGANAN_RUTIN,
};

router.use(authenticate, authorizeRoles('SUPER_ADMIN'));

function parseSegment(segmenRaw: unknown, hariValue: unknown, filterTagRaw?: unknown) {
  if (typeof segmenRaw !== 'string') throw errorResponse('Segmen kampanye tidak valid', 400);
  const upper = segmenRaw.trim().toUpperCase();
  const normalized = (SEGMENT_ALIASES[upper] || upper) as SegmenKampanyePelanggan;
  if (!segmentNames.includes(normalized)) {
    throw errorResponse('Segmen kampanye tidak valid', 400);
  }
  const hari =
    hariValue === undefined || hariValue === null || hariValue === ''
      ? undefined
      : Number(hariValue);
  if (
    normalized === 'TIDAK_MEMESAN_LAGI' &&
    (!Number.isInteger(hari) || Number(hari) < 1 || Number(hari) > 3650)
  ) {
    throw errorResponse('Jumlah hari tidak memesan harus antara 1 dan 3650', 400);
  }

  const filterTag =
    typeof filterTagRaw === 'string' ? filterTagRaw.trim().slice(0, 50) : '';
  if (normalized === 'BY_TAG' && !filterTag) {
    throw errorResponse('Nama tag wajib diisi untuk segmen Berdasarkan Tag', 400);
  }

  return {
    segmen: normalized,
    hariTidakMemesan: normalized === 'TIDAK_MEMESAN_LAGI' ? Number(hari) : null,
    filterTag: normalized === 'BY_TAG' ? filterTag : null,
  };
}

function parseChannel(channelRaw: unknown): ChannelKampanye {
  if (channelRaw === undefined || channelRaw === null || channelRaw === '') {
    return ChannelKampanye.EMAIL;
  }
  const upper = String(channelRaw).trim().toUpperCase() as ChannelKampanye;
  if (!channelNames.includes(upper)) {
    throw errorResponse('Saluran pengiriman kampanye tidak valid', 400);
  }
  return upper;
}

router.get('/preview', async (req: AuthRequest, res: Response, next) => {
  try {
    const { segmen, hariTidakMemesan, filterTag } = parseSegment(
      req.query.segmen,
      req.query.hariTidakMemesan,
      req.query.filterTag
    );
    const recipients = await resolveCampaignRecipients({
      segmen,
      hariTidakMemesan,
      filterTag,
    });
    const limited = recipients.slice(0, 100);
    res.json(
      successResponse({
        total: recipients.length,
        customers: limited.map((r) => ({
          id: r.id,
          nama: r.nama,
          email: r.email,
          levelMember: r.levelMember,
          menuFavorit: r.menuFavorit,
          terakhirMasukPada: r.terakhirMasukPada,
          pesanan: r.pesanan,
        })),
        previewDibatasi: recipients.length > limited.length,
      })
    );
  } catch (error) {
    next(error);
  }
});

router.get('/', async (_req: AuthRequest, res: Response, next) => {
  try {
    const campaigns = await prisma.kampanyePelanggan.findMany({
      include: { pengguna: { select: { id: true, nama: true } } },
      orderBy: { diubahPada: 'desc' },
    });
    res.json(successResponse(campaigns));
  } catch (error) {
    next(error);
  }
});

router.post('/', async (req: AuthRequest, res: Response, next) => {
  try {
    const judul = typeof req.body?.judul === 'string' ? req.body.judul.trim() : '';
    const subjek = typeof req.body?.subjek === 'string' ? req.body.subjek.trim() : '';
    const isi = typeof req.body?.isi === 'string' ? req.body.isi.trim() : '';
    const { segmen, hariTidakMemesan, filterTag } = parseSegment(
      req.body?.segmen,
      req.body?.hariTidakMemesan,
      req.body?.filterTag
    );
    const channel = parseChannel(req.body?.channel);
    if (!judul || !subjek || !isi) {
      throw errorResponse('Judul, subjek, dan isi kampanye wajib diisi', 400);
    }
    const campaign = await prisma.kampanyePelanggan.create({
      data: {
        judul,
        subjek,
        isi,
        segmen,
        channel,
        filterTag,
        hariTidakMemesan,
        dibuatOleh: req.user!.id,
      },
      include: { pengguna: { select: { id: true, nama: true } } },
    });
    await logManualAction(
      req.user!.id,
      'kampanye_pelanggan',
      AksiLog.TAMBAH,
      judul,
      `Draft kampanye CRM dibuat (${channel})`,
      campaign.id
    );
    res
      .status(201)
      .json(
        successResponse(
          campaign,
          'Draft kampanye disimpan. Anda dapat mengirim uji coba atau langsung broadcast.'
        )
      );
  } catch (error) {
    next(error);
  }
});

router.put('/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    const judul = typeof req.body?.judul === 'string' ? req.body.judul.trim() : '';
    const subjek = typeof req.body?.subjek === 'string' ? req.body.subjek.trim() : '';
    const isi = typeof req.body?.isi === 'string' ? req.body.isi.trim() : '';
    const { segmen, hariTidakMemesan, filterTag } = parseSegment(
      req.body?.segmen,
      req.body?.hariTidakMemesan,
      req.body?.filterTag
    );
    const channel = parseChannel(req.body?.channel);
    if (!Number.isInteger(id) || id < 1 || !judul || !subjek || !isi) {
      throw errorResponse('Data draft kampanye tidak valid', 400);
    }
    const existing = await prisma.kampanyePelanggan.findUnique({ where: { id } });
    if (!existing) throw errorResponse('Draft kampanye tidak ditemukan', 404);
    if (existing.status !== StatusKampanyePelanggan.DRAF) {
      throw errorResponse('Kampanye yang sudah dikirim tidak dapat diubah lagi.', 409);
    }
    const updated = await prisma.kampanyePelanggan.update({
      where: { id },
      data: { judul, subjek, isi, segmen, channel, filterTag, hariTidakMemesan },
      include: { pengguna: { select: { id: true, nama: true } } },
    });
    await logManualAction(
      req.user!.id,
      'kampanye_pelanggan',
      AksiLog.UBAH,
      updated.judul,
      'Draft kampanye CRM diperbarui',
      id,
      { judul: existing.judul, subjek: existing.subjek, segmen: existing.segmen },
      { judul, subjek, segmen, channel }
    );
    res.json(successResponse(updated, 'Draft kampanye diperbarui.'));
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/customer-campaigns/:id/test-send — Kirim uji coba 1 email ke Super Admin tanpa ubah status DRAF
router.post('/:id/test-send', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID kampanye tidak valid', 400);

    const customEmail =
      typeof req.body?.email === 'string' && req.body.email.includes('@')
        ? req.body.email.trim().toLowerCase()
        : '';
    const recipientEmail = customEmail || req.user!.email;
    const actor = await prisma.pengguna.findUnique({
      where: { id: req.user!.id },
      select: { nama: true },
    });
    const recipientName = actor?.nama || 'Super Admin SOJU';

    const result = await sendTestCampaignEmail({
      campaignId: id,
      recipientEmail,
      recipientName,
    });

    res.json(
      successResponse(
        result,
        `Email uji coba berhasil dikirim ke ${recipientEmail} (${result.mode.toUpperCase()}).`
      )
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/customer-campaigns/:id/send — Broadcast nyata via Brevo Email dan/atau Push Notification
router.post('/:id/send', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID kampanye tidak valid', 400);

    const dispatched = await dispatchCampaignBroadcast({
      campaignId: id,
      actorUserId: req.user!.id,
    });

    res.json(
      successResponse(
        dispatched,
        `Broadcast selesai: ${dispatched.totalTerkirim} dari ${dispatched.totalTarget} pelanggan berhasil dikirimi.`
      )
    );
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/customer-campaigns/:id/logs — Rincian log pengiriman per pelanggan
router.get('/:id/logs', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID kampanye tidak valid', 400);

    const campaign = await prisma.kampanyePelanggan.findUnique({
      where: { id },
      select: {
        id: true,
        judul: true,
        status: true,
        channel: true,
        totalTarget: true,
        totalTerkirim: true,
        totalGagal: true,
        dikirimPada: true,
      },
    });
    if (!campaign) throw errorResponse('Kampanye tidak ditemukan', 404);

    const logs = await prisma.logPengirimanKampanye.findMany({
      where: { kampanyeId: id },
      include: {
        pelanggan: { select: { id: true, nama: true, email: true } },
      },
      orderBy: { dikirimPada: 'desc' },
      take: 200,
    });

    res.json(successResponse({ campaign, logs }));
  } catch (error) {
    next(error);
  }
});

router.delete('/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID draft tidak valid', 400);
    const existing = await prisma.kampanyePelanggan.findUnique({
      where: { id },
      select: { id: true, judul: true },
    });
    if (!existing) throw errorResponse('Draft kampanye tidak ditemukan', 404);
    await prisma.kampanyePelanggan.delete({ where: { id } });
    await logManualAction(
      req.user!.id,
      'kampanye_pelanggan',
      AksiLog.HAPUS,
      existing.judul,
      'Kampanye CRM dihapus',
      id
    );
    res.json(successResponse({ id }, 'Kampanye dihapus'));
  } catch (error) {
    next(error);
  }
});

export default router;
