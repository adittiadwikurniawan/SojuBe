import { Prisma } from '@prisma/client';
import prisma from '../utils/database';
import {
  AppliedRuleSummary,
  AppliedVoucherSummary,
  evaluateMarketplacePricing,
  PricingItemInput,
  PricingRuleInput,
  VoucherInput,
} from './pricingEngineService';

export interface PublicProductPromo {
  hargaNormal: number;
  hargaPromo: number;
  diskonNominal: number;
  persenDiskon: number;
  badgeLabel: string;
  tipe: 'FLASH_SALE' | 'PROMO_PUBLIK' | 'GROSIR';
  namaPromo: string;
  grosirHint: string | null;
  berlakuSampai: Date | null;
}

export interface ProductWithVariantsForPromo {
  id: number;
  namaBarang: string;
  satuan: string;
  hargaDefault: Prisma.Decimal | number;
  varianList?: Array<{
    id: number;
    namaVarian: string;
    harga: Prisma.Decimal | number;
    hargaMinimum: Prisma.Decimal | number;
  }>;
}

export interface ValidatedCustomerCartLine {
  productId: number;
  varian: string;
  jumlah: number;
  catatan: string;
  product: ProductWithVariantsForPromo;
}

export interface CustomerAvailableVoucher {
  kode: string;
  nama: string;
  tipePotongan: 'NOMINAL' | 'PERSEN';
  nilai: number;
  minBelanja: number;
  maksPotongan: number | null;
  bolehDigabung: boolean;
  berlakuSampai: Date;
  memenuhiMinBelanja: boolean;
}

export interface CustomerCartPricingPublic {
  subtotalNormal: number;
  ongkir: number;
  diskonPromo: number;
  diskonVoucher: number;
  totalDiskon: number;
  totalAkhir: number;
  aturanDipakai: AppliedRuleSummary[];
  voucherDipakai: AppliedVoucherSummary | null;
  alasanVoucherDitolak: string | null;
  availableVouchers: CustomerAvailableVoucher[];
}

export interface CustomerCartPricingEvaluation {
  publicSummary: CustomerCartPricingPublic;
  resolvedItems: Array<{
    productId: number;
    produkVarianId: number | null;
    namaBarang: string;
    varian: string;
    satuan: string;
    jumlah: number;
    catatan: string;
    hargaNormal: number;
  }>;
  appliedVoucherId: number | null;
  appliedVoucherKuotaTotal: number | null;
  appliedRuleIds: number[];
  /** Kesalahan keras voucher (kode tidak ditemukan, tidak aktif, kedaluwarsa, kuota habis, min. belanja, limit/user). */
  voucherHardError: string | null;
}

export const toPricingRuleInput = (r: {
  id: number;
  nama: string;
  tipe: 'PROMO_PUBLIK' | 'FLASH_SALE' | 'GROSIR';
  tipePotongan: 'NOMINAL' | 'PERSEN';
  nilai: Prisma.Decimal | number;
  minQty: number;
  produkId: number | null;
  produkVarianId: number | null;
  berlakuMulai: Date;
  berlakuSampai: Date;
  kuotaTotal: number | null;
  terpakai: number;
  prioritas: number;
  bolehDigabung: boolean;
  aktif: boolean;
}): PricingRuleInput => ({
  id: r.id,
  nama: r.nama,
  tipe: r.tipe,
  tipePotongan: r.tipePotongan,
  nilai: Number(r.nilai),
  minQty: r.minQty,
  produkId: r.produkId,
  produkVarianId: r.produkVarianId,
  berlakuMulai: new Date(r.berlakuMulai),
  berlakuSampai: new Date(r.berlakuSampai),
  kuotaTotal: r.kuotaTotal,
  terpakai: r.terpakai,
  prioritas: r.prioritas,
  bolehDigabung: Boolean(r.bolehDigabung),
  aktif: Boolean(r.aktif),
});

export const toVoucherInput = (v: {
  id: number;
  kode: string;
  nama: string;
  tipePotongan: 'NOMINAL' | 'PERSEN';
  nilai: Prisma.Decimal | number;
  minBelanja: Prisma.Decimal | number;
  maksPotongan: Prisma.Decimal | number | null;
  berlakuMulai: Date;
  berlakuSampai: Date;
  kuotaTotal: number | null;
  terpakai: number;
  bolehDigabung: boolean;
  aktif: boolean;
}): VoucherInput => ({
  id: v.id,
  kode: v.kode,
  nama: v.nama,
  tipePotongan: v.tipePotongan,
  nilai: Number(v.nilai),
  minBelanja: Number(v.minBelanja),
  maksPotongan: v.maksPotongan !== null && v.maksPotongan !== undefined ? Number(v.maksPotongan) : null,
  berlakuMulai: new Date(v.berlakuMulai),
  berlakuSampai: new Date(v.berlakuSampai),
  kuotaTotal: v.kuotaTotal,
  terpakai: v.terpakai,
  bolehDigabung: Boolean(v.bolehDigabung),
  aktif: Boolean(v.aktif),
});

/**
 * Menghitung info badge promo & harga coret aman untuk katalog publik
 * (tanpa pernah membocorkan `hargaMinimum` ke publik).
 */
export function computePublicProductPromo(
  product: ProductWithVariantsForPromo,
  activeRules: PricingRuleInput[],
  now = new Date()
): PublicProductPromo | null {
  const hargaNormal = Math.round(Number(product.hargaDefault) || 0);
  if (hargaNormal <= 0 || activeRules.length === 0) return null;

  const variants = product.varianList ?? [];
  const matchingVariant =
    variants.find((v) => Math.round(Number(v.harga)) === hargaNormal) ?? variants[0] ?? null;
  const hargaMinimum = matchingVariant
    ? Math.min(hargaNormal, Math.round(Number(matchingVariant.hargaMinimum) || 0))
    : Math.round(hargaNormal * 0.8);

  const unitPublicRules = activeRules.filter(
    (r) => r.tipe === 'FLASH_SALE' || r.tipe === 'PROMO_PUBLIK'
  );

  const sim = evaluateMarketplacePricing({
    items: [
      {
        produkId: product.id,
        produkVarianId: matchingVariant?.id ?? null,
        nama: product.namaBarang,
        qty: 1,
        hargaNormal,
        hargaMinimum,
      },
    ],
    rules: unitPublicRules,
    voucher: null,
    now,
  });

  const grosirRules = activeRules
    .filter(
      (r) =>
        r.tipe === 'GROSIR' &&
        r.aktif &&
        now.getTime() >= r.berlakuMulai.getTime() &&
        now.getTime() <= r.berlakuSampai.getTime() &&
        (r.kuotaTotal == null || (r.terpakai ?? 0) < r.kuotaTotal) &&
        (r.produkId == null || r.produkId === product.id) &&
        (r.produkVarianId == null || r.produkVarianId === matchingVariant?.id) &&
        (r.minQty ?? 1) > 1
    )
    .sort((a, b) => (a.minQty ?? 1) - (b.minQty ?? 1));

  const topGrosir = grosirRules[0] ?? null;
  const unitLabel = product.satuan || 'pcs';
  const grosirHint = topGrosir
    ? topGrosir.tipePotongan === 'PERSEN'
      ? `Grosir min. ${topGrosir.minQty} ${unitLabel} -${Math.round(topGrosir.nilai)}%`
      : `Grosir min. ${topGrosir.minQty} ${unitLabel} hemat Rp${Math.round(topGrosir.nilai).toLocaleString('id-ID')}/${unitLabel}`
    : null;

  if (sim.diskonPromo > 0) {
    const primaryRule = sim.aturanDipakai[0];
    const matchedRuleObj = primaryRule
      ? unitPublicRules.find((r) => r.id === primaryRule.id) ?? null
      : null;
    const persenDiskon = Math.max(1, Math.min(99, Math.round((sim.diskonPromo / hargaNormal) * 100)));
    const tipe: 'FLASH_SALE' | 'PROMO_PUBLIK' =
      primaryRule?.tipe === 'FLASH_SALE' ? 'FLASH_SALE' : 'PROMO_PUBLIK';
    const badgeLabel =
      tipe === 'FLASH_SALE' ? `Flash Sale -${persenDiskon}%` : `Diskon ${persenDiskon}%`;

    return {
      hargaNormal,
      hargaPromo: sim.totalAkhir,
      diskonNominal: sim.diskonPromo,
      persenDiskon,
      badgeLabel,
      tipe,
      namaPromo: primaryRule?.nama || badgeLabel,
      grosirHint,
      berlakuSampai: matchedRuleObj?.berlakuSampai ?? null,
    };
  }

  if (topGrosir && grosirHint) {
    return {
      hargaNormal,
      hargaPromo: hargaNormal,
      diskonNominal: 0,
      persenDiskon: 0,
      badgeLabel: `Grosir min. ${topGrosir.minQty}`,
      tipe: 'GROSIR',
      namaPromo: topGrosir.nama,
      grosirHint,
      berlakuSampai: topGrosir.berlakuSampai ?? null,
    };
  }

  return null;
}

/**
 * Evaluasi harga keranjang pelanggan 100% di Backend menggunakan Pricing Engine
 * dengan guardrail harga minimum, pengecekan kuota, dan batas pemakaian per pelanggan.
 */
export async function evaluateCustomerCartPricing(params: {
  customerId: number;
  items: ValidatedCustomerCartLine[];
  voucherKode?: string;
  now?: Date;
}): Promise<CustomerCartPricingEvaluation> {
  const now = params.now ?? new Date();
  const normalizedCode =
    typeof params.voucherKode === 'string' ? params.voucherKode.trim().toUpperCase() : '';

  const resolvedItems: CustomerCartPricingEvaluation['resolvedItems'] = [];
  const pricingItems: PricingItemInput[] = [];

  for (const line of params.items) {
    const variants = line.product.varianList ?? [];
    const targetVariantName = line.varian.trim().toLowerCase();
    const matchedVariant = targetVariantName
      ? variants.find((v) => v.namaVarian.trim().toLowerCase() === targetVariantName) ?? null
      : variants.length === 1
        ? variants[0]
        : null;

    const hargaNormal = Math.round(
      matchedVariant ? Number(matchedVariant.harga) : Number(line.product.hargaDefault)
    );
    const hargaMinimum = Math.min(
      hargaNormal,
      Math.round(matchedVariant ? Number(matchedVariant.hargaMinimum) : hargaNormal * 0.8)
    );

    resolvedItems.push({
      productId: line.productId,
      produkVarianId: matchedVariant?.id ?? null,
      namaBarang: line.product.namaBarang,
      varian: line.varian,
      satuan: line.product.satuan,
      jumlah: line.jumlah,
      catatan: line.catatan,
      hargaNormal,
    });

    pricingItems.push({
      produkId: line.productId,
      produkVarianId: matchedVariant?.id ?? null,
      nama: matchedVariant
        ? `${line.product.namaBarang} (${matchedVariant.namaVarian})`
        : line.product.namaBarang,
      qty: line.jumlah,
      hargaNormal,
      hargaMinimum,
    });
  }

  const [dbRules, requestedVoucher, activeVouchers, customerUsageRows] = await Promise.all([
    prisma.aturanHarga.findMany({ where: { aktif: true } }),
    normalizedCode
      ? prisma.voucher.findUnique({ where: { kode: normalizedCode } })
      : Promise.resolve(null),
    prisma.voucher.findMany({
      where: {
        aktif: true,
        berlakuMulai: { lte: now },
        berlakuSampai: { gte: now },
      },
      orderBy: [{ nilai: 'desc' }, { dibuatPada: 'desc' }],
    }),
    prisma.voucherPakai.groupBy({
      by: ['voucherId'],
      where: { pelangganId: params.customerId },
      _count: { voucherId: true },
    }),
  ]);

  const usageByVoucherId = new Map<number, number>(
    customerUsageRows.map((row) => [row.voucherId, row._count.voucherId])
  );

  let voucherInput: VoucherInput | null = null;
  let precheckVoucherError: string | null = null;

  if (normalizedCode) {
    if (!requestedVoucher) {
      precheckVoucherError = `Kode voucher "${normalizedCode}" tidak ditemukan.`;
    } else {
      const usedByCustomer = usageByVoucherId.get(requestedVoucher.id) ?? 0;
      if (requestedVoucher.limitPerUser > 0 && usedByCustomer >= requestedVoucher.limitPerUser) {
        precheckVoucherError = `Batas pemakaian voucher ${requestedVoucher.kode} (${requestedVoucher.limitPerUser}×) untuk akun Anda sudah tercapai.`;
      } else {
        voucherInput = toVoucherInput(requestedVoucher);
      }
    }
  }

  const pricing = evaluateMarketplacePricing({
    items: pricingItems,
    rules: dbRules.map(toPricingRuleInput),
    voucher: voucherInput,
    now,
  });

  const voucherHardError = precheckVoucherError || pricing.alasanVoucherDitolak || null;

  let alasanVoucherDitolak = voucherHardError;
  if (!alasanVoucherDitolak && normalizedCode && requestedVoucher && !pricing.voucherDipakai) {
    alasanVoucherDitolak = `Promo otomatis saat ini sudah lebih hemat dibanding voucher ${requestedVoucher.kode} (tidak dapat digabung).`;
  }

  const availableVouchers: CustomerAvailableVoucher[] = activeVouchers
    .filter((v) => {
      if (v.kuotaTotal != null && v.terpakai >= v.kuotaTotal) return false;
      const used = usageByVoucherId.get(v.id) ?? 0;
      if (v.limitPerUser > 0 && used >= v.limitPerUser) return false;
      return true;
    })
    .map((v) => ({
      kode: v.kode,
      nama: v.nama,
      tipePotongan: v.tipePotongan,
      nilai: Number(v.nilai),
      minBelanja: Number(v.minBelanja),
      maksPotongan: v.maksPotongan !== null && v.maksPotongan !== undefined ? Number(v.maksPotongan) : null,
      bolehDigabung: Boolean(v.bolehDigabung),
      berlakuSampai: v.berlakuSampai,
      memenuhiMinBelanja: pricing.subtotalNormal >= Number(v.minBelanja),
    }));

  return {
    publicSummary: {
      subtotalNormal: pricing.subtotalNormal,
      ongkir: pricing.ongkir,
      diskonPromo: pricing.diskonPromo,
      diskonVoucher: pricing.diskonVoucher,
      totalDiskon: pricing.totalDiskon,
      totalAkhir: pricing.totalAkhir,
      aturanDipakai: pricing.aturanDipakai,
      voucherDipakai: pricing.voucherDipakai,
      alasanVoucherDitolak,
      availableVouchers,
    },
    resolvedItems,
    appliedVoucherId: pricing.voucherDipakai ? pricing.voucherDipakai.id : null,
    appliedVoucherKuotaTotal:
      pricing.voucherDipakai && requestedVoucher ? requestedVoucher.kuotaTotal : null,
    appliedRuleIds: pricing.aturanDipakai.map((r) => r.id),
    voucherHardError,
  };
}
