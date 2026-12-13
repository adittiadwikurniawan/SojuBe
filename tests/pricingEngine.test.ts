import { describe, expect, it } from 'vitest';
import {
  evaluateMarketplacePricing,
  PricingItemInput,
  PricingRuleInput,
  VoucherInput,
} from '../src/services/pricingEngineService';

describe('Pricing Engine v3.0 — 4 Mandatory Minimum-Price & Marketplace Scenarios', () => {
  const now = new Date('2026-12-06T10:00:00Z');
  const start = new Date('2026-12-01T00:00:00Z');
  const end = new Date('2026-12-31T23:59:59Z');

  const baseItem: PricingItemInput = {
    produkId: 1,
    produkVarianId: 10,
    nama: 'Dimsum Ayam 500gr (Original)',
    qty: 1,
    hargaNormal: 30_000,
    hargaMinimum: 22_000,
  };

  it('Scenario 1: Harga normal Rp30.000 + Promo 10% -> Rp27.000', () => {
    const promo10: PricingRuleInput = {
      id: 1,
      nama: 'Promo Frozen 10%',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 10,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: false,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [baseItem],
      rules: [promo10],
      now,
    });

    expect(res.subtotalNormal).toBe(30_000);
    expect(res.totalHargaMinimum).toBe(22_000);
    expect(res.diskonPromo).toBe(3_000);
    expect(res.diskonVoucher).toBe(0);
    expect(res.totalAkhir).toBe(27_000);
    expect(res.terkunciHargaMinimum).toBe(false);
    expect(res.ongkir).toBe(0);
  });

  it('Scenario 2: Promo 10% (stackable) + Voucher Rp2.000 (stackable) -> Rp25.000', () => {
    const promo10Stackable: PricingRuleInput = {
      id: 2,
      nama: 'Promo Gajian 10%',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 10,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };
    const voucher2k: VoucherInput = {
      id: 101,
      kode: 'HEMAT2K',
      nama: 'Voucher Potongan Rp2.000',
      tipePotongan: 'NOMINAL',
      nilai: 2_000,
      minBelanja: 0,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [baseItem],
      rules: [promo10Stackable],
      voucher: voucher2k,
      now,
    });

    expect(res.diskonPromo).toBe(3_000);
    expect(res.diskonVoucher).toBe(2_000);
    expect(res.totalDiskon).toBe(5_000);
    expect(res.totalAkhir).toBe(25_000);
    expect(res.terkunciHargaMinimum).toBe(false);
    expect(res.voucherDipakai?.kode).toBe('HEMAT2K');
  });

  it('Scenario 3: Guardrail harga minimum — Promo Rp5.000 + Voucher Rp5.000 di-clamp ke Rp22.000 (bukan Rp20.000)', () => {
    const promo5k: PricingRuleInput = {
      id: 3,
      nama: 'Flash Sale Potong Rp5.000',
      tipe: 'FLASH_SALE',
      tipePotongan: 'NOMINAL',
      nilai: 5_000,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };
    const voucher5k: VoucherInput = {
      id: 102,
      kode: 'SUPER5K',
      nama: 'Voucher Potong Rp5.000',
      tipePotongan: 'NOMINAL',
      nilai: 5_000,
      minBelanja: 0,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [baseItem],
      rules: [promo5k],
      voucher: voucher5k,
      now,
    });

    expect(res.totalHargaMinimum).toBe(22_000);
    expect(res.totalAkhir).toBe(22_000);
    expect(res.totalDiskon).toBe(8_000);
    expect(res.terkunciHargaMinimum).toBe(true);
  });

  it('Scenario 4: Non-stackable — Promo 10% (Rp3.000) vs Voucher Rp2.000 memilih kombinasi sah termurah Rp27.000', () => {
    const promoNonStack: PricingRuleInput = {
      id: 4,
      nama: 'Promo 10% Eksklusif',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 10,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: false,
      aktif: true,
    };
    const voucherNonStack: VoucherInput = {
      id: 103,
      kode: 'VOUCHER2K',
      nama: 'Voucher Rp2.000',
      tipePotongan: 'NOMINAL',
      nilai: 2_000,
      minBelanja: 0,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: false,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [baseItem],
      rules: [promoNonStack],
      voucher: voucherNonStack,
      now,
    });

    expect(res.totalAkhir).toBe(27_000);
    expect(res.diskonPromo).toBe(3_000);
    expect(res.diskonVoucher).toBe(0);
    expect(res.aturanDipakai).toHaveLength(1);
    expect(res.voucherDipakai).toBeNull();
  });

  it('applies grosir tier only when qty meets minQty and rejects voucher below minBelanja', () => {
    const grosirRule: PricingRuleInput = {
      id: 5,
      nama: 'Grosir Beli 5 Hemat Rp2.000/pack',
      tipe: 'GROSIR',
      tipePotongan: 'NOMINAL',
      nilai: 2_000,
      minQty: 5,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };
    const bigVoucher: VoucherInput = {
      id: 104,
      kode: 'BELANJA200K',
      nama: 'Voucher Belanja Min Rp200.000',
      tipePotongan: 'NOMINAL',
      nilai: 10_000,
      minBelanja: 200_000,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [{ ...baseItem, qty: 5 }],
      rules: [grosirRule],
      voucher: bigVoucher,
      now,
    });

    expect(res.subtotalNormal).toBe(150_000);
    expect(res.diskonPromo).toBe(10_000);
    expect(res.diskonVoucher).toBe(0);
    expect(res.totalAkhir).toBe(140_000);
    expect(res.alasanVoucherDitolak).toContain('Minimal belanja');
  });

  it('applies distinct specific-menu discounts to multiple items in one cart and combines with stackable voucher', () => {
    const itemA: PricingItemInput = {
      produkId: 12,
      nama: 'Sosis Bakar',
      qty: 2,
      hargaNormal: 10_000,
      hargaMinimum: 0,
    };
    const itemB: PricingItemInput = {
      produkId: 11,
      nama: 'Dimsum Balado',
      qty: 2,
      hargaNormal: 10_000,
      hargaMinimum: 0,
    };
    const ruleA: PricingRuleInput = {
      id: 21,
      nama: 'Diskon Sosis Bakar 20%',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 20,
      produkId: 12,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: false,
      aktif: true,
    };
    const ruleB: PricingRuleInput = {
      id: 22,
      nama: 'Diskon Dimsum Balado 10%',
      tipe: 'PROMO_PUBLIK',
      tipePotongan: 'PERSEN',
      nilai: 10,
      produkId: 11,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: false,
      aktif: true,
    };
    const voucherStackable: VoucherInput = {
      id: 109,
      kode: 'GABUNG5K',
      nama: 'Voucher Gabung 5Rb',
      tipePotongan: 'NOMINAL',
      nilai: 5_000,
      minBelanja: 20_000,
      berlakuMulai: start,
      berlakuSampai: end,
      bolehDigabung: true,
      aktif: true,
    };

    const res = evaluateMarketplacePricing({
      items: [itemA, itemB],
      rules: [ruleA, ruleB],
      voucher: voucherStackable,
      now,
    });

    // ItemA: 20.000 * 20% = 4.000; ItemB: 20.000 * 10% = 2.000 => promo 6.000
    // + voucher stackable 5.000 => total diskon 11.000 => totalAkhir 29.000
    expect(res.subtotalNormal).toBe(40_000);
    expect(res.diskonPromo).toBe(6_000);
    expect(res.diskonVoucher).toBe(5_000);
    expect(res.totalAkhir).toBe(29_000);
    expect(res.aturanDipakai).toHaveLength(2);
    expect(res.voucherDipakai?.kode).toBe('GABUNG5K');
  });
});
