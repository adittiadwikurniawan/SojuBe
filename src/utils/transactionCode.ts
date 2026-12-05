import type { ArahTransaksi } from '@prisma/client';

/**
 * Menentukan awalan nomor nota yang mudah dibaca pemilik usaha (tanpa kode teknis acak):
 * - PEMASUKAN -> INV (Invoice / Penjualan & Pemasukan)
 * - PENGELUARAN -> EXP (Expense / Pengeluaran)
 * - Lainnya -> TRX (Transaksi Umum)
 */
export function resolveTransactionCodePrefix(arah?: ArahTransaksi | string | null): 'INV' | 'EXP' | 'TRX' {
  const normalized = String(arah || '').toUpperCase();
  if (normalized === 'PEMASUKAN') return 'INV';
  if (normalized === 'PENGELUARAN') return 'EXP';
  return 'TRX';
}

export function formatCodeDate(date: Date): string {
  const d = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

/**
 * Menghasilkan nomor transaksi berurutan per hari dengan format ramah manusia:
 * contoh `INV-20261205-001` atau `EXP-20261205-002`.
 * Aman dijalankan di dalam `prisma.$transaction(...)` sekaligus kompatibel dengan mock test.
 */
export async function generateReadableTransactionCode(
  tx: any,
  arah?: ArahTransaksi | string | null,
  tanggal: Date = new Date(),
  fallbackSuffix?: string
): Promise<string> {
  const prefix = resolveTransactionCodePrefix(arah);
  const datePart = formatCodeDate(tanggal);
  const basePrefix = `${prefix}-${datePart}-`;

  if (typeof tx?.$queryRaw === 'function') {
    const rows: Array<{ maxNum: number | bigint | string | null }> = await tx.$queryRaw`
      SELECT MAX(CAST(SUBSTRING_INDEX(kode, '-', -1) AS UNSIGNED)) as maxNum
      FROM transaksi
      WHERE kode LIKE ${basePrefix + '%'}
    `;
    const next = (Number(rows[0]?.maxNum) || 0) + 1;
    return `${basePrefix}${String(next).padStart(3, '0')}`;
  }

  const cleanFallback = (fallbackSuffix || '')
    .replace(/[^0-9A-Za-z]/g, '')
    .slice(-6)
    .toUpperCase();
  return `${basePrefix}${cleanFallback || '001'}`;
}
