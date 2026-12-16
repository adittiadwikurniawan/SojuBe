import { StatusPembayaran, StatusPesananPelanggan } from '@prisma/client';
import prisma from '../utils/database';
import {
  applyMidtransPaymentUpdate,
  fetchMidtransTransactionStatus,
  isMidtransMockMode,
  MidtransServiceError,
} from './midtransService';

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_POLL_MAX_AGE_HOURS = 24;
const PARALLEL_BATCH_SIZE = 5;

let hasLoggedStatusAuthWarning = false;

export function resetMidtransPollerDiagnostics(): void {
  hasLoggedStatusAuthWarning = false;
}

export interface SyncPendingMidtransResult {
  checked: number;
  updated: number;
  skipped: boolean;
}

/**
 * Menyinkronkan satu pesanan PENDING ke Midtrans Status API secara aman.
 * Tidak melempar error jika transaksi belum dipilih metodenya (404) atau jaringan Midtrans lambat.
 */
export async function syncSinglePendingOrderIfNeeded(order: {
  id: number;
  kode: string;
  paymentStatus: StatusPembayaran | string;
  status: StatusPesananPelanggan | string;
  midtransOrderId?: string | null;
}): Promise<boolean> {
  if (isMidtransMockMode()) return false;
  if (String(order.paymentStatus).toUpperCase() !== 'PENDING') return false;
  if (String(order.status).toUpperCase() === 'DIBATALKAN') return false;

  const targetOrderId = (order.midtransOrderId || order.kode || '').trim();
  if (!targetOrderId) return false;

  try {
    const remote = await fetchMidtransTransactionStatus(targetOrderId);
    hasLoggedStatusAuthWarning = false;
    const txStatus = remote.transactionStatus.toLowerCase();
    if (txStatus === 'pending') return false;

    const applied = await applyMidtransPaymentUpdate({
      orderId: targetOrderId,
      transactionStatus: remote.transactionStatus,
      fraudStatus: remote.fraudStatus,
      paymentType: remote.paymentType,
      grossAmount: remote.grossAmount,
      sourceLabel: 'Midtrans Auto-Sync',
    });
    return !applied.ignored && !applied.alreadyProcessed;
  } catch (err) {
    if (err instanceof MidtransServiceError && err.status === 404) {
      return false;
    }
    if (
      err instanceof MidtransServiceError &&
      (err.status === 401 || err.status === 403)
    ) {
      if (!hasLoggedStatusAuthWarning) {
        hasLoggedStatusAuthWarning = true;
        console.warn(`[MidtransPoller] ${err.message}`);
      }
      return false;
    }
    return false;
  }
}

let inFlightBatchSync: Promise<SyncPendingMidtransResult> | null = null;

/**
 * Menyinkronkan semua pesanan PENDING terbaru (maks 24 jam) ke Midtrans Status API
 * secara paralel terbatas (batch 5) agar respons cepat dan tidak pernah memblokir
 * endpoint Admin berlama-lama.
 */
export async function syncPendingMidtransOrders(options?: {
  limit?: number;
  maxAgeHours?: number;
  timeoutMs?: number;
}): Promise<SyncPendingMidtransResult> {
  if (isMidtransMockMode()) {
    return { checked: 0, updated: 0, skipped: true };
  }

  const run = async (): Promise<SyncPendingMidtransResult> => {
    const limit = Math.max(1, Math.min(50, options?.limit ?? 15));
    const maxAgeHours = Math.max(1, options?.maxAgeHours ?? DEFAULT_POLL_MAX_AGE_HOURS);
    const cutoff = new Date(Date.now() - maxAgeHours * 60 * 60 * 1000);

    const pendingOrders = await prisma.pesananPelanggan.findMany({
      where: {
        paymentStatus: StatusPembayaran.PENDING,
        status: { not: StatusPesananPelanggan.DIBATALKAN },
        midtransOrderId: { not: null },
        dibuatPada: { gte: cutoff },
      },
      select: {
        id: true,
        kode: true,
        paymentStatus: true,
        status: true,
        midtransOrderId: true,
      },
      orderBy: { dibuatPada: 'desc' },
      take: limit,
    });

    let updated = 0;
    for (let i = 0; i < pendingOrders.length; i += PARALLEL_BATCH_SIZE) {
      const batch = pendingOrders.slice(i, i + PARALLEL_BATCH_SIZE);
      const results = await Promise.allSettled(
        batch.map((order) => syncSinglePendingOrderIfNeeded(order))
      );
      for (const r of results) {
        if (r.status === 'fulfilled' && r.value) {
          updated += 1;
        }
      }
    }

    return { checked: pendingOrders.length, updated, skipped: false };
  };

  if (!inFlightBatchSync) {
    inFlightBatchSync = run().finally(() => {
      inFlightBatchSync = null;
    });
  }

  const timeoutMs = options?.timeoutMs;
  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    return Promise.race([
      inFlightBatchSync,
      new Promise<SyncPendingMidtransResult>((resolve) =>
        setTimeout(() => resolve({ checked: 0, updated: 0, skipped: false }), timeoutMs)
      ),
    ]);
  }

  return inFlightBatchSync;
}

let pollerTimer: ReturnType<typeof setInterval> | null = null;
let pollerRunning = false;

export function startMidtransBackgroundPoller(): void {
  if (pollerTimer) return;
  if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') return;
  if (process.env.MIDTRANS_POLLER_ENABLED === 'false') return;
  if (isMidtransMockMode()) return;

  const configuredInterval = Number(process.env.MIDTRANS_POLL_INTERVAL_MS);
  const intervalMs =
    Number.isFinite(configuredInterval) && configuredInterval >= 3_000
      ? configuredInterval
      : DEFAULT_POLL_INTERVAL_MS;

  const tick = async () => {
    if (pollerRunning) return;
    pollerRunning = true;
    try {
      const res = await syncPendingMidtransOrders();
      if (res.updated > 0) {
        console.log(
          `[MidtransPoller] Sinkronisasi otomatis: ${res.updated}/${res.checked} pesanan diperbarui.`
        );
      }
    } catch (err) {
      console.error('[MidtransPoller] Gagal menyinkronkan pesanan pending:', err);
    } finally {
      pollerRunning = false;
    }
  };

  pollerTimer = setInterval(() => {
    void tick();
  }, intervalMs);

  if (typeof pollerTimer.unref === 'function') {
    pollerTimer.unref();
  }

  console.log(`[MidtransPoller] Aktif setiap ${Math.round(intervalMs / 1000)} detik`);
}

export function stopMidtransBackgroundPoller(): void {
  if (pollerTimer) {
    clearInterval(pollerTimer);
    pollerTimer = null;
  }
}
