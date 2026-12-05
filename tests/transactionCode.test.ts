import { describe, expect, it, vi } from 'vitest';
import {
  formatCodeDate,
  generateReadableTransactionCode,
  resolveTransactionCodePrefix,
} from '../src/utils/transactionCode';

describe('Fase 0: Friendly Transaction Code Generator', () => {
  it('maps PEMASUKAN -> INV, PENGELUARAN -> EXP, and fallback -> TRX', () => {
    expect(resolveTransactionCodePrefix('PEMASUKAN')).toBe('INV');
    expect(resolveTransactionCodePrefix('PENGELUARAN')).toBe('EXP');
    expect(resolveTransactionCodePrefix(undefined)).toBe('TRX');
  });

  it('formats YYYYMMDD cleanly without random alphanumeric suffixes', () => {
    const dt = new Date(2026, 11, 5); // 5 Des 2026
    expect(formatCodeDate(dt)).toBe('20261205');
  });

  it('generates sequential daily INV/EXP codes inside Prisma transaction', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ maxNum: null }])
      .mockResolvedValueOnce([{ maxNum: 14 }]);
    const dt = new Date(2026, 11, 5);

    const first = await generateReadableTransactionCode({ $queryRaw: queryRaw }, 'PEMASUKAN', dt);
    const next = await generateReadableTransactionCode({ $queryRaw: queryRaw }, 'PENGELUARAN', dt);

    expect(first).toBe('INV-20261205-001');
    expect(next).toBe('EXP-20261205-015');
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it('falls back cleanly when mock tx has no $queryRaw', async () => {
    const dt = new Date(2026, 11, 5);
    const code = await generateReadableTransactionCode({}, 'PEMASUKAN', dt, 'PSN-LIVE-21');
    expect(code).toBe('INV-20261205-LIVE21');
  });
});
