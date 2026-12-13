import { Prisma, SegmenKampanyePelanggan } from '@prisma/client';
import prisma from '../utils/database';

export type CustomerSegmentCode = 'AKTIF' | 'PERLU_FOLLOW_UP';

export const CUSTOMER_SEGMENT_LABELS: Record<CustomerSegmentCode, string> = {
  AKTIF: 'Pelanggan Aktif',
  PERLU_FOLLOW_UP: 'Perlu Follow-Up',
};

export interface CustomerOrderLike {
  total: Prisma.Decimal | number | string;
  status: string;
  paymentStatus?: string | null;
  dibuatPada: Date | string;
  item?: Array<{
    namaProduk: string;
    jumlah: number;
  }>;
}

export interface Customer360Metrics {
  totalBelanja: number;
  rataRataOrder: number;
  totalPesananSelesai: number;
  hariSejakOrderTerakhir: number | null;
  menuFavorit: string[];
  segmen: CustomerSegmentCode;
  segmenLabel: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const ACTIVE_WINDOW_DAYS = 30;
const NEW_MEMBER_ACTIVE_DAYS = 14;

export function parseCustomerTags(raw: Prisma.JsonValue | unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const clean = entry.trim().slice(0, 30);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 10) break;
  }
  return result;
}

export function sanitizeCustomerTags(raw: unknown): string[] {
  if (typeof raw === 'string') {
    return parseCustomerTags(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
  }
  return parseCustomerTags(raw);
}

/**
 * Menghitung metrik Profil Pelanggan (v3.1 — 1 indikator simpel tanpa tier/poin fiktif):
 * - AKTIF: memiliki pesanan non-dibatalkan dalam 30 hari terakhir, atau aktif login dalam
 *   30 hari terakhir, atau baru bergabung dalam 14 hari terakhir.
 * - PERLU_FOLLOW_UP: tidak beraktivitas / tidak memesan lebih dari 30 hari.
 */
export function computeCustomerProfile360(params: {
  dibuatPada: Date | string;
  terakhirMasukPada?: Date | string | null;
  pesanan: CustomerOrderLike[];
  now?: Date;
}): Customer360Metrics {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();

  const validOrders = params.pesanan.filter((o) => {
    const status = String(o.status || '').toUpperCase();
    const pay = String(o.paymentStatus || '').toUpperCase();
    if (status === 'DIBATALKAN') return false;
    return status === 'SELESAI' || pay === 'PAID' || pay === 'SETTLEMENT';
  });

  const allNonCancelled = params.pesanan.filter(
    (o) => String(o.status || '').toUpperCase() !== 'DIBATALKAN'
  );
  const countingOrders = validOrders.length > 0 ? validOrders : allNonCancelled;

  let totalBelanja = 0;
  let latestValidOrderMs: number | null = null;
  let latestOrderActivityMs: number | null = null;
  const itemCounts = new Map<string, number>();

  for (const order of validOrders) {
    const amount = Math.round(Number(order.total) || 0);
    const createdMs = new Date(order.dibuatPada).getTime();
    totalBelanja += amount;
    if (latestValidOrderMs === null || createdMs > latestValidOrderMs) {
      latestValidOrderMs = createdMs;
    }
  }

  for (const order of allNonCancelled) {
    const createdMs = new Date(order.dibuatPada).getTime();
    if (Number.isFinite(createdMs) && (latestOrderActivityMs === null || createdMs > latestOrderActivityMs)) {
      latestOrderActivityMs = createdMs;
    }
  }

  for (const order of countingOrders) {
    if (Array.isArray(order.item)) {
      for (const line of order.item) {
        const name = String(line.namaProduk || '').trim();
        if (!name) continue;
        itemCounts.set(
          name,
          (itemCounts.get(name) ?? 0) + Math.max(1, Number(line.jumlah) || 1)
        );
      }
    }
  }

  const totalPesananSelesai = validOrders.length;
  const rataRataOrder =
    totalPesananSelesai > 0 ? Math.round(totalBelanja / totalPesananSelesai) : 0;
  const latestRefOrderMs = latestOrderActivityMs ?? latestValidOrderMs;
  const hariSejakOrderTerakhir =
    latestRefOrderMs !== null
      ? Math.max(0, Math.floor((nowMs - latestRefOrderMs) / MS_PER_DAY))
      : null;

  const lastLoginMs = params.terakhirMasukPada ? new Date(params.terakhirMasukPada).getTime() : NaN;
  const hasRecentLogin =
    Number.isFinite(lastLoginMs) &&
    Math.max(0, Math.floor((nowMs - lastLoginMs) / MS_PER_DAY)) <= ACTIVE_WINDOW_DAYS;

  const createdAtMs = new Date(params.dibuatPada).getTime();
  const isNewMember =
    Number.isFinite(createdAtMs) &&
    Math.max(0, Math.floor((nowMs - createdAtMs) / MS_PER_DAY)) <= NEW_MEMBER_ACTIVE_DAYS;

  const menuFavorit = [...itemCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);

  const hasRecentOrder =
    hariSejakOrderTerakhir !== null && hariSejakOrderTerakhir <= ACTIVE_WINDOW_DAYS;

  const segmen: CustomerSegmentCode =
    hasRecentOrder || hasRecentLogin || isNewMember
      ? 'AKTIF'
      : 'PERLU_FOLLOW_UP';

  return {
    totalBelanja,
    rataRataOrder,
    totalPesananSelesai,
    hariSejakOrderTerakhir,
    menuFavorit,
    segmen,
    segmenLabel: CUSTOMER_SEGMENT_LABELS[segmen],
  };
}

export interface CampaignRecipient {
  id: number;
  nama: string;
  email: string;
  noTelepon: string;
  terakhirMasukPada: Date | null;
  unsubscribeToken: string | null;
  tags: string[];
  menuFavorit: string[];
  segmen: CustomerSegmentCode;
  hariSejakOrderTerakhir: number | null;
  pesanan: Array<{ dibuatPada: Date; status: string }>;
}

/**
 * Sumber kebenaran tunggal daftar penerima kampanye (dipakai GET /preview, /whatsapp-queue, & POST /:id/send).
 * Hanya menyertakan pelanggan aktif yang mengizinkan promosi (`aktif = true, promosiDiizinkan = true`).
 */
export async function resolveCampaignRecipients(params: {
  segmen: SegmenKampanyePelanggan;
  hariTidakMemesan?: number | null;
  filterTag?: string | null;
  now?: Date;
}): Promise<CampaignRecipient[]> {
  const now = params.now ?? new Date();
  const candidates = await prisma.pelanggan.findMany({
    where: { aktif: true, promosiDiizinkan: true },
    select: {
      id: true,
      nama: true,
      email: true,
      noTelepon: true,
      dibuatPada: true,
      terakhirMasukPada: true,
      unsubscribeToken: true,
      tags: true,
      pesanan: {
        orderBy: { dibuatPada: 'desc' },
        select: {
          total: true,
          status: true,
          paymentStatus: true,
          dibuatPada: true,
          item: {
            select: {
              namaProduk: true,
              jumlah: true,
            },
          },
        },
      },
    },
    orderBy: { nama: 'asc' },
  });

  const matched: CampaignRecipient[] = [];

  for (const c of candidates) {
    const tags = parseCustomerTags(c.tags);
    const metrics = computeCustomerProfile360({
      dibuatPada: c.dibuatPada,
      terakhirMasukPada: c.terakhirMasukPada,
      pesanan: c.pesanan,
      now,
    });

    let include = false;
    switch (params.segmen) {
      case 'SEMUA_BERIZIN':
        include = true;
        break;
      case 'PELANGGAN_AKTIF':
        include = metrics.segmen === 'AKTIF';
        break;
      case 'PERLU_FOLLOW_UP':
        include = metrics.segmen === 'PERLU_FOLLOW_UP';
        break;
    }

    if (include) {
      matched.push({
        id: c.id,
        nama: c.nama,
        email: c.email,
        noTelepon: c.noTelepon,
        terakhirMasukPada: c.terakhirMasukPada,
        unsubscribeToken: c.unsubscribeToken,
        tags,
        menuFavorit: metrics.menuFavorit,
        segmen: metrics.segmen,
        hariSejakOrderTerakhir: metrics.hariSejakOrderTerakhir,
        pesanan: c.pesanan.slice(0, 1).map((p) => ({
          dibuatPada: p.dibuatPada,
          status: p.status,
        })),
      });
    }
  }

  return matched;
}
