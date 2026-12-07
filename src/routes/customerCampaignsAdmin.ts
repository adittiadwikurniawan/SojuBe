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
  renderCampaignTemplate,
  sendTestCampaignEmail,
} from '../services/campaignDispatchService';
import { resolveCampaignRecipients } from '../services/crmAnalyticsService';
import prisma from '../utils/database';
import { errorResponse, successResponse } from '../utils/response';

const router = Router();
const segmentNames = Object.values(SegmenKampanyePelanggan);
const channelNames = Object.values(ChannelKampanye);

const SEGMENT_ALIASES: Record<string, SegmenKampanyePelanggan> = {
  SEMUA: SegmenKampanyePelanggan.SEMUA_BERIZIN,
  AKTIF: SegmenKampanyePelanggan.PELANGGAN_AKTIF,
  PELANGGAN_SETIA: SegmenKampanyePelanggan.PELANGGAN_AKTIF,
  LANGGANAN_RUTIN: SegmenKampanyePelanggan.PELANGGAN_AKTIF,
  PELANGGAN_VIP: SegmenKampanyePelanggan.PELANGGAN_AKTIF,
  REPEAT_BUYER: SegmenKampanyePelanggan.PELANGGAN_AKTIF,
  BELUM_PERNAH_MEMESAN: SegmenKampanyePelanggan.PERLU_FOLLOW_UP,
  TIDAK_MEMESAN_LAGI: SegmenKampanyePelanggan.PERLU_FOLLOW_UP,
};

router.use(authenticate, authorizeRoles('SUPER_ADMIN'));

function normalizeWaPhone(raw?: string | null): string {
  const digits = String(raw || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

function parseSegment(segmenRaw: unknown) {
  if (typeof segmenRaw !== 'string') throw errorResponse('Segmen kampanye tidak valid', 400);
  const upper = segmenRaw.trim().toUpperCase();
  const normalized = (SEGMENT_ALIASES[upper] || upper) as SegmenKampanyePelanggan;
  if (!segmentNames.includes(normalized)) {
    throw errorResponse('Segmen kampanye tidak valid', 400);
  }
  return {
    segmen: normalized,
    hariTidakMemesan: null as number | null,
    filterTag: null as string | null,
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
    const { segmen } = parseSegment(req.query.segmen);
    const recipients = await resolveCampaignRecipients({ segmen });
    const limited = recipients.slice(0, 100);
    res.json(
      successResponse({
        total: recipients.length,
        customers: limited.map((r) => ({
          id: r.id,
          nama: r.nama,
          email: r.email,
          noTelepon: r.noTelepon,
          segmen: r.segmen,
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
    const { segmen, hariTidakMemesan, filterTag } = parseSegment(req.body?.segmen);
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
      `Draft kampanye dibuat (${channel})`,
      campaign.id
    );
    res
      .status(201)
      .json(
        successResponse(
          campaign,
          'Draft kampanye disimpan. Anda dapat mengirim uji coba, membuka antrean WA, atau langsung broadcast.'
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
    const { segmen, hariTidakMemesan, filterTag } = parseSegment(req.body?.segmen);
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
      'Draft kampanye diperbarui',
      id,
      { judul: existing.judul, subjek: existing.subjek, segmen: existing.segmen },
      { judul, subjek, segmen, channel }
    );
    res.json(successResponse(updated, 'Draft kampanye diperbarui.'));
  } catch (error) {
    next(error);
  }
});

// GET /api/v1/customer-campaigns/:id/whatsapp-queue — Antrean kirim WA 1-klik terpersonalisasi
router.get('/:id/whatsapp-queue', async (req: AuthRequest, res: Response, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) throw errorResponse('ID kampanye tidak valid', 400);

    const campaign = await prisma.kampanyePelanggan.findUnique({ where: { id } });
    if (!campaign) throw errorResponse('Kampanye tidak ditemukan', 404);

    const recipients = await resolveCampaignRecipients({ segmen: campaign.segmen });
    const queue = recipients
      .map((r) => {
        const waPhone = normalizeWaPhone(r.noTelepon);
        const renderedMessage = renderCampaignTemplate(campaign.isi, {
          nama: r.nama,
          menuFavorit: r.menuFavorit,
        });
        return {
          pelangganId: r.id,
          nama: r.nama,
          noTelepon: r.noTelepon,
          waPhone,
          menuFavorit: r.menuFavorit[0] || null,
          message: renderedMessage,
          waUrl: waPhone ? `https://wa.me/${waPhone}?text=${encodeURIComponent(renderedMessage)}` : null,
        };
      })
      .filter((item) => Boolean(item.waUrl));

    res.json(
      successResponse({
        campaign: {
          id: campaign.id,
          judul: campaign.judul,
          segmen: campaign.segmen,
          channel: campaign.channel,
        },
        total: queue.length,
        queue,
      })
    );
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
        `Email uji coba berhasil dikirim ke ${recipientEmail}.`
      )
    );
  } catch (error) {
    next(error);
  }
});

// POST /api/v1/customer-campaigns/:id/send — Broadcast nyata via Email dan/atau Push Notification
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
        `Broadcast selesai: ${dispatched.totalTerkirim} dari ${dispatched.totalTarget} pelanggan berhasil diproses.`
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
      'Kampanye dihapus',
      id
    );
    res.json(successResponse({ id }, 'Kampanye dihapus'));
  } catch (error) {
    next(error);
  }
});

export default router;
