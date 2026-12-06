import { Prisma, SegmenKampanyePelanggan } from '@prisma/client';
import prisma from '../utils/database';

export type CustomerSegmentCode =
  | 'SETIA'
  | 'RUTIN'
  | 'BARU'
  | 'LAMA_TIDAK_ORDER'
  | 'PROSPEK';

export type CustomerMemberLevel = 'Bronze' | 'Silver' | 'Gold';

export const CUSTOMER_SEGMENT_LABELS: Record<CustomerSegmentCode, string> = {
  SETIA: 'Pelanggan Setia',
  RUTIN: 'Langganan Rutin',
  BARU: 'Pelanggan Baru',
  LAMA_TIDAK_ORDER: 'Lama Tidak Order',
  PROSPEK: 'Belum Pernah Order',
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
  totalBelanja12Bulan: number;
  rataRataOrder: number;
  totalPesananSelesai: number;
  hariSejakOrderTerakhir: number | null;
  menuFavorit: string[];
  levelMember: CustomerMemberLevel;
  poinEstimasi: number;
  segmen: CustomerSegmentCode;
  segmenLabel: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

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
 * Menghitung metrik Profil Pelanggan 360° (Total Belanja, Level Bronze/Silver/Gold,
 * Poin 1/Rp10.000, Menu Favorit, dan Segmen otomatis ramah owner).
 */
export function computeCustomerProfile360(params: {
  dibuatPada: Date | string;
  pesanan: CustomerOrderLike[];
  now?: Date;
}): Customer360Metrics {
  const now = params.now ?? new Date();
  const nowMs = now.getTime();
  const cutoff12Months = nowMs - 365 * MS_PER_DAY;
  const cutoff60Days = nowMs - 60 * MS_PER_DAY;

  // Hitung pesanan sah (tidak dibatalkan dan sudah selesai atau lunas)
  const validOrders = params.pesanan.filter((o) => {
    const status = String(o.status || '').toUpperCase();
    const pay = String(o.paymentStatus || '').toUpperCase();
    if (status === 'DIBATALKAN') return false;
    return status === 'SELESAI' || pay === 'PAID' || pay === 'SETTLEMENT';
  });

  // Bila belum ada pesanan lunas/selesai tetapi ada pesanan aktif non-batal, jadikan referensi menu favorit
  const allNonCancelled = params.pesanan.filter(
    (o) => String(o.status || '').toUpperCase() !== 'DIBATALKAN'
  );
  const countingOrders = validOrders.length > 0 ? validOrders : allNonCancelled;

  let totalBelanja = 0;
  let totalBelanja12Bulan = 0;
  let ordersLast60Days = 0;
  let latestOrderMs: number | null = null;
  const itemCounts = new Map<string, number>();

  for (const order of countingOrders) {
    const amount = Math.round(Number(order.total) || 0);
    const createdMs = new Date(order.dibuatPada).getTime();

    if (validOrders.length > 0) {
      totalBelanja += amount;
      if (createdMs >= cutoff12Months) {
        totalBelanja12Bulan += amount;
      }
    }

    if (createdMs >= cutoff60Days) {
      ordersLast60Days += 1;
    }

    if (latestOrderMs === null || createdMs > latestOrderMs) {
      latestOrderMs = createdMs;
    }

    if (Array.isArray(order.item)) {
      for (const line of order.item) {
        const name = String(line.namaProduk || '').trim();
        if (!name) continue;
        itemCounts.set(name, (itemCounts.get(name) ?? 0) + Math.max(1, Number(line.jumlah) || 1));
      }
    }
  }

  const totalPesananSelesai = validOrders.length;
  const rataRataOrder =
    totalPesananSelesai > 0 ? Math.round(totalBelanja / totalPesananSelesai) : 0;
  const hariSejakOrderTerakhir =
    latestOrderMs !== null
      ? Math.max(0, Math.floor((nowMs - latestOrderMs) / MS_PER_DAY))
      : null;

  const menuFavorit = [...itemCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([name]) => name);

  // Level Member v3.0 (v3-decisions.md): Bronze Rp0, Silver Rp500.000, Gold Rp1.500.000 (12 bulan)
  const levelMember: CustomerMemberLevel =
    totalBelanja12Bulan >= 1_500_000
      ? 'Gold'
      : totalBelanja12Bulan >= 500_000
        ? 'Silver'
        : 'Bronze';

  // Poin: 1 poin per Rp 10.000 belanja 12 bulan terakhir
  const poinEstimasi = Math.floor(totalBelanja12Bulan / 10_000);

  // Segmen otomatis v3.0 ramah owner
  const joinedDaysAgo = Math.max(
    0,
    Math.floor((nowMs - new Date(params.dibuatPada).getTime()) / MS_PER_DAY)
  );

  let segmen: CustomerSegmentCode;
  if (countingOrders.length === 0) {
    segmen = joinedDaysAgo <= 30 ? 'BARU' : 'PROSPEK';
  } else if (hariSejakOrderTerakhir !== null && hariSejakOrderTerakhir > 45) {
    segmen = 'LAMA_TIDAK_ORDER';
  } else if (
    levelMember === 'Gold' ||
    (totalPesananSelesai >= 3 && totalBelanja12Bulan >= 500_000)
  ) {
    segmen = 'SETIA';
  } else if (ordersLast60Days >= 3 || totalPesananSelesai >= 2) {
    segmen = 'RUTIN';
  } else {
    segmen = 'BARU';
  }

  return {
    totalBelanja,
    totalBelanja12Bulan,
    rataRataOrder,
    totalPesananSelesai,
    hariSejakOrderTerakhir,
    menuFavorit,
    levelMember,
    poinEstimasi,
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
  levelMember: CustomerMemberLevel;
  pesanan: Array<{ dibuatPada: Date; status: string }>;
}

/**
 * Sumber kebenaran tunggal daftar penerima kampanye (dipakai GET /preview & POST /:id/send).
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

  const targetTag = (params.filterTag || '').trim().toLowerCase();
  const cutoffInactiveMs =
    params.segmen === 'TIDAK_MEMESAN_LAGI' && params.hariTidakMemesan
      ? now.getTime() - params.hariTidakMemesan * MS_PER_DAY
      : null;

  const matched: CampaignRecipient[] = [];

  for (const c of candidates) {
    const tags = parseCustomerTags(c.tags);
    const metrics = computeCustomerProfile360({
      dibuatPada: c.dibuatPada,
      pesanan: c.pesanan,
      now,
    });

    let include = false;
    switch (params.segmen) {
      case 'SEMUA_BERIZIN':
        include = true;
        break;
      case 'BELUM_PERNAH_MEMESAN':
        include = c.pesanan.length === 0;
        break;
      case 'TIDAK_MEMESAN_LAGI': {
        const completed = c.pesanan.filter(
          (p) => p.status === 'SELESAI' || p.paymentStatus === 'PAID'
        );
        if (completed.length > 0 && cutoffInactiveMs !== null) {
          const latest = Math.max(...completed.map((p) => new Date(p.dibuatPada).getTime()));
          include = latest < cutoffInactiveMs;
        }
        break;
      }
      case 'PELANGGAN_SETIA':
        include = metrics.segmen === 'SETIA' || metrics.levelMember === 'Gold' || metrics.levelMember === 'Silver';
        break;
      case 'LANGGANAN_RUTIN':
        include = metrics.segmen === 'RUTIN' || metrics.segmen === 'SETIA';
        break;
      case 'BY_TAG':
        include = Boolean(targetTag) && tags.some((t) => t.toLowerCase() === targetTag);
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
        levelMember: metrics.levelMember,
        pesanan: c.pesanan.slice(0, 1).map((p) => ({
          dibuatPada: p.dibuatPada,
          status: p.status,
        })),
      });
    }
  }

  return matched;
}
