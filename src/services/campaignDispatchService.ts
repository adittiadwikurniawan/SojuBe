import crypto from 'crypto';
import { AksiLog, ChannelKampanye, StatusKampanyePelanggan } from '@prisma/client';
import prisma from '../utils/database';
import { errorResponse } from '../utils/response';
import { logManualAction } from './auditLogService';
import { resolveCampaignRecipients } from './crmAnalyticsService';
import { sendPromotionalCampaignEmail } from './emailService';
import { notifyCustomer } from './notificationService';

const BATCH_SIZE = 10;

export function renderCampaignTemplate(
  rawText: string,
  vars: { nama: string; menuFavorit: string[] }
): string {
  const fav = vars.menuFavorit[0] || 'menu favorit SOJU';
  return rawText
    .replace(/\{\{\s*nama\s*\}\}/gi, vars.nama.trim() || 'Pelanggan SOJU')
    .replace(/\{\{\s*menu_favorit\s*\}\}/gi, fav);
}

function buildUnsubscribeUrl(token: string): string {
  const apiPublicBase = (
    process.env.PUBLIC_API_BASE_URL ||
    process.env.WEB_APP_URL ||
    'http://localhost:4000'
  )
    .trim()
    .replace(/\/+$/, '');
  return `${apiPublicBase}/api/customer/unsubscribe?token=${encodeURIComponent(token)}`;
}

async function ensureCustomerUnsubscribeToken(
  pelangganId: number,
  existingToken: string | null
): Promise<string> {
  if (existingToken && existingToken.trim().length >= 16) {
    return existingToken.trim();
  }
  const freshToken = crypto.randomBytes(24).toString('hex');
  await prisma.pelanggan.update({
    where: { id: pelangganId },
    data: { unsubscribeToken: freshToken },
  });
  return freshToken;
}

export async function sendTestCampaignEmail(params: {
  campaignId: number;
  recipientEmail: string;
  recipientName: string;
}) {
  const campaign = await prisma.kampanyePelanggan.findUnique({
    where: { id: params.campaignId },
  });
  if (!campaign) {
    throw errorResponse('Kampanye tidak ditemukan', 404);
  }

  const renderedSubject = renderCampaignTemplate(campaign.subjek, {
    nama: params.recipientName,
    menuFavorit: ['Dimsum Ayam Frozen'],
  });
  const renderedBody = renderCampaignTemplate(campaign.isi, {
    nama: params.recipientName,
    menuFavorit: ['Dimsum Ayam Frozen'],
  });

  const sent = await sendPromotionalCampaignEmail({
    to: params.recipientEmail,
    nama: params.recipientName,
    subject: renderedSubject,
    bodyText: renderedBody,
    unsubscribeUrl: buildUnsubscribeUrl('preview-test-token'),
    isTest: true,
  });

  return {
    campaignId: campaign.id,
    to: params.recipientEmail,
    mode: sent.mode,
    messageId: sent.messageId ?? null,
    renderedSubject,
  };
}

export async function dispatchCampaignBroadcast(params: {
  campaignId: number;
  actorUserId: number;
}) {
  const campaign = await prisma.kampanyePelanggan.findUnique({
    where: { id: params.campaignId },
  });
  if (!campaign) {
    throw errorResponse('Kampanye tidak ditemukan', 404);
  }
  if (campaign.status !== StatusKampanyePelanggan.DRAF) {
    throw errorResponse(
      `Kampanye sudah berstatus ${campaign.status} dan tidak dapat dikirim ulang.`,
      409
    );
  }

  // Kunci atomik DRAF -> MENGIRIM untuk mencegah klik ganda / double broadcast
  const lock = await prisma.kampanyePelanggan.updateMany({
    where: { id: campaign.id, status: StatusKampanyePelanggan.DRAF },
    data: { status: StatusKampanyePelanggan.MENGIRIM },
  });
  if (lock.count === 0) {
    throw errorResponse('Kampanye sedang dikirim oleh proses lain.', 409);
  }

  const recipients = await resolveCampaignRecipients({
    segmen: campaign.segmen,
    hariTidakMemesan: campaign.hariTidakMemesan,
    filterTag: campaign.filterTag,
  });

  if (recipients.length === 0) {
    await prisma.kampanyePelanggan.update({
      where: { id: campaign.id },
      data: { status: StatusKampanyePelanggan.DRAF },
    });
    throw errorResponse(
      'Tidak ada pelanggan aktif berizin promo yang cocok dengan segmen kampanye ini.',
      400
    );
  }

  const channel: ChannelKampanye = campaign.channel || ChannelKampanye.EMAIL;
  const shouldSendEmail =
    channel === ChannelKampanye.EMAIL || channel === ChannelKampanye.EMAIL_DAN_PUSH;
  const shouldSendPush =
    channel === ChannelKampanye.PUSH || channel === ChannelKampanye.EMAIL_DAN_PUSH;
  const isWhatsappQueue = channel === ChannelKampanye.WHATSAPP;

  let totalTerkirim = 0;
  let totalGagal = 0;

  for (let i = 0; i < recipients.length; i += BATCH_SIZE) {
    const batch = recipients.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (recipient) => {
        const renderedSubject = renderCampaignTemplate(campaign.subjek, {
          nama: recipient.nama,
          menuFavorit: recipient.menuFavorit,
        });
        const renderedBody = renderCampaignTemplate(campaign.isi, {
          nama: recipient.nama,
          menuFavorit: recipient.menuFavorit,
        });

        let deliveryOk = false;
        let messageId: string | null = null;
        const errors: string[] = [];

        if (shouldSendEmail) {
          try {
            const unsubToken = await ensureCustomerUnsubscribeToken(
              recipient.id,
              recipient.unsubscribeToken
            );
            const mailRes = await sendPromotionalCampaignEmail({
              to: recipient.email,
              nama: recipient.nama,
              subject: renderedSubject,
              bodyText: renderedBody,
              unsubscribeUrl: buildUnsubscribeUrl(unsubToken),
            });
            deliveryOk = true;
            messageId = mailRes.messageId ?? mailRes.mode;
          } catch (err: any) {
            errors.push(`Email: ${err?.message || 'Gagal kirim email'}`);
          }
        }

        if (shouldSendPush) {
          try {
            await notifyCustomer(recipient.id, {
              tipe: 'PROMO_BROADCAST',
              judul: renderedSubject.slice(0, 160),
              pesan: renderedBody.slice(0, 400),
              actionUrl: '/customer/menu',
              meta: { kampanyeId: campaign.id },
            });
            deliveryOk = true;
          } catch (err: any) {
            errors.push(`Push: ${err?.message || 'Gagal kirim notifikasi'}`);
          }
        }

        if (isWhatsappQueue) {
          const digits = String(recipient.noTelepon || '').replace(/[^0-9]/g, '');
          if (digits.length >= 9) {
            deliveryOk = true;
            messageId = 'wa-queue';
          } else {
            errors.push('WhatsApp: Nomor telepon pelanggan tidak valid');
          }
        }

        // Untuk saluran gabungan (EMAIL_DAN_PUSH), anggap terkirim bila minimal salah satu
        // kanal berhasil menjangkau pelanggan (catatan peringatan tetap disimpan di errorPesan).
        const rowSuccess =
          channel === ChannelKampanye.EMAIL_DAN_PUSH
            ? deliveryOk
            : deliveryOk && errors.length === 0;
        if (rowSuccess) {
          totalTerkirim += 1;
        } else {
          totalGagal += 1;
        }

        await prisma.logPengirimanKampanye.create({
          data: {
            kampanyeId: campaign.id,
            pelangganId: recipient.id,
            channel,
            status: rowSuccess ? 'TERKIRIM' : 'GAGAL',
            messageId,
            errorPesan: errors.length > 0 ? errors.join(' | ').slice(0, 500) : null,
          },
        });
      })
    );
  }

  const finalStatus: StatusKampanyePelanggan =
    totalGagal === 0
      ? StatusKampanyePelanggan.TERKIRIM
      : totalTerkirim > 0
        ? StatusKampanyePelanggan.SEBAGIAN_GAGAL
        : StatusKampanyePelanggan.GAGAL;

  const updated = await prisma.kampanyePelanggan.update({
    where: { id: campaign.id },
    data: {
      status: finalStatus,
      dikirimPada: new Date(),
      totalTarget: recipients.length,
      totalTerkirim,
      totalGagal,
    },
    include: { pengguna: { select: { id: true, nama: true } } },
  });

  await logManualAction(
    params.actorUserId,
    'kampanye_pelanggan',
    AksiLog.UBAH,
    campaign.judul,
    `Broadcast kampanye (${channel}) selesai: ${totalTerkirim}/${recipients.length} terkirim`,
    campaign.id,
    { status: StatusKampanyePelanggan.DRAF },
    {
      status: finalStatus,
      channel,
      totalTarget: recipients.length,
      totalTerkirim,
      totalGagal,
    }
  );

  return updated;
}
