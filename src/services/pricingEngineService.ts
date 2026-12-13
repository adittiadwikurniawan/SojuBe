export type PricingRuleType = 'PROMO_PUBLIK' | 'FLASH_SALE' | 'GROSIR';
export type DiscountKind = 'NOMINAL' | 'PERSEN';

export interface PricingItemInput {
  produkId: number;
  produkVarianId?: number | null;
  nama: string;
  qty: number;
  hargaNormal: number;
  hargaMinimum: number;
}

export interface PricingRuleInput {
  id: number;
  nama: string;
  tipe: PricingRuleType;
  tipePotongan: DiscountKind;
  nilai: number;
  minQty?: number;
  produkId?: number | null;
  produkVarianId?: number | null;
  berlakuMulai: Date;
  berlakuSampai: Date;
  kuotaTotal?: number | null;
  terpakai?: number;
  prioritas?: number;
  bolehDigabung: boolean;
  aktif: boolean;
}

export interface VoucherInput {
  id: number;
  kode: string;
  nama: string;
  tipePotongan: DiscountKind;
  nilai: number;
  minBelanja: number;
  maksPotongan?: number | null;
  berlakuMulai: Date;
  berlakuSampai: Date;
  kuotaTotal?: number | null;
  terpakai?: number;
  bolehDigabung: boolean;
  aktif: boolean;
}

export interface AppliedRuleSummary {
  id: number;
  nama: string;
  tipe: PricingRuleType;
  potongan: number;
}

export interface AppliedVoucherSummary {
  id: number;
  kode: string;
  nama: string;
  potongan: number;
}

export interface PricingSimulationInput {
  items: PricingItemInput[];
  rules: PricingRuleInput[];
  voucher?: VoucherInput | null;
  now?: Date;
}

export interface PricingSimulationResult {
  subtotalNormal: number;
  totalHargaMinimum: number;
  ongkir: number;
  diskonPromo: number;
  diskonVoucher: number;
  totalDiskon: number;
  totalAkhir: number;
  terkunciHargaMinimum: boolean;
  aturanDipakai: AppliedRuleSummary[];
  voucherDipakai: AppliedVoucherSummary | null;
  alasanVoucherDitolak: string | null;
}

const RULE_TYPE_ORDER: Record<PricingRuleType, number> = {
  FLASH_SALE: 1,
  PROMO_PUBLIK: 2,
  GROSIR: 3,
};

function roundIdr(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

function isWithinSchedule(start: Date, end: Date, now: Date): boolean {
  return now.getTime() >= start.getTime() && now.getTime() <= end.getTime();
}

function hasRemainingQuota(kuotaTotal?: number | null, terpakai = 0): boolean {
  if (kuotaTotal === null || kuotaTotal === undefined) return true;
  return terpakai < kuotaTotal;
}

function ruleMatchesItem(rule: PricingRuleInput, item: PricingItemInput): boolean {
  if (!rule.aktif) return false;
  if ((rule.minQty ?? 1) > item.qty) return false;
  if (rule.produkVarianId != null && rule.produkVarianId !== item.produkVarianId) return false;
  if (rule.produkId != null && rule.produkId !== item.produkId) return false;
  return true;
}

function computeRuleDiscountForLine(rule: PricingRuleInput, currentLineTotal: number, qty: number): number {
  if (currentLineTotal <= 0 || qty <= 0) return 0;
  if (rule.tipePotongan === 'PERSEN') {
    const pct = Math.min(100, Math.max(0, Number(rule.nilai) || 0));
    return Math.min(currentLineTotal, roundIdr((currentLineTotal * pct) / 100));
  }
  const perUnitNominal = Math.max(0, Number(rule.nilai) || 0);
  return Math.min(currentLineTotal, roundIdr(perUnitNominal * qty));
}

function computeVoucherDiscount(voucher: VoucherInput, baseSubtotal: number, subtotalNormal: number, now: Date): {
  valid: boolean;
  discount: number;
  reason: string | null;
} {
  if (!voucher.aktif) {
    return { valid: false, discount: 0, reason: 'Voucher tidak aktif.' };
  }
  if (!isWithinSchedule(voucher.berlakuMulai, voucher.berlakuSampai, now)) {
    return { valid: false, discount: 0, reason: 'Voucher di luar periode berlaku.' };
  }
  if (!hasRemainingQuota(voucher.kuotaTotal, voucher.terpakai ?? 0)) {
    return { valid: false, discount: 0, reason: 'Kuota voucher sudah habis.' };
  }
  if (subtotalNormal < (Number(voucher.minBelanja) || 0)) {
    return {
      valid: false,
      discount: 0,
      reason: `Minimal belanja Rp${roundIdr(voucher.minBelanja).toLocaleString('id-ID')} untuk memakai voucher ${voucher.kode}.`,
    };
  }

  let discount = 0;
  if (voucher.tipePotongan === 'PERSEN') {
    const pct = Math.min(100, Math.max(0, Number(voucher.nilai) || 0));
    discount = roundIdr((baseSubtotal * pct) / 100);
    if (voucher.maksPotongan != null && voucher.maksPotongan > 0) {
      discount = Math.min(discount, roundIdr(voucher.maksPotongan));
    }
  } else {
    discount = roundIdr(Number(voucher.nilai) || 0);
  }
  discount = Math.min(baseSubtotal, discount);
  return { valid: true, discount, reason: null };
}

interface CandidateOutcome {
  diskonPromo: number;
  diskonVoucher: number;
  totalAkhir: number;
  terkunciHargaMinimum: boolean;
  aturanDipakai: AppliedRuleSummary[];
  voucherDipakai: AppliedVoucherSummary | null;
  priorityBias: number;
}

function clampOutcome(
  subtotalNormal: number,
  totalHargaMinimum: number,
  rawPromoDiscount: number,
  rawVoucherDiscount: number,
  aturanDipakai: AppliedRuleSummary[],
  voucherDipakai: AppliedVoucherSummary | null,
  priorityBias: number
): CandidateOutcome {
  const maxAllowedDiscount = Math.max(0, subtotalNormal - totalHargaMinimum);
  const rawTotalDiscount = rawPromoDiscount + rawVoucherDiscount;
  const terkunciHargaMinimum = rawTotalDiscount > maxAllowedDiscount;

  const effectiveTotalDiscount = Math.min(rawTotalDiscount, maxAllowedDiscount);
  const effectivePromo = Math.min(rawPromoDiscount, effectiveTotalDiscount);
  const effectiveVoucher = Math.max(0, effectiveTotalDiscount - effectivePromo);
  const totalAkhir = Math.max(totalHargaMinimum, subtotalNormal - effectiveTotalDiscount);

  return {
    diskonPromo: effectivePromo,
    diskonVoucher: effectiveVoucher,
    totalAkhir,
    terkunciHargaMinimum,
    aturanDipakai,
    voucherDipakai:
      voucherDipakai && effectiveVoucher > 0
        ? { ...voucherDipakai, potongan: effectiveVoucher }
        : voucherDipakai && terkunciHargaMinimum && rawVoucherDiscount > 0
          ? { ...voucherDipakai, potongan: effectiveVoucher }
          : null,
    priorityBias,
  };
}

/**
 * Pricing Engine Backend-Only SOJU v3.0.
 *
 * Menjamin:
 * 1. Urutan evaluasi deterministik (Flash Sale -> Promo Publik -> Grosir -> Member -> Voucher).
 * 2. Guardrail mutlak: totalAkhir TIDAK PERNAH lebih rendah dari totalHargaMinimum.
 * 3. Jika promo dan/atau voucher bersifat non-stackable (`bolehDigabung = false`),
 *    engine memilih kombinasi sah dengan totalAkhir paling hemat bagi pembeli.
 * 4. Ongkir selalu Rp 0 sesuai kebijakan SOJU dan tidak ikut dipotong diskon.
 */
export function evaluateMarketplacePricing(input: PricingSimulationInput): PricingSimulationResult {
  const now = input.now ?? new Date();
  const normalizedItems = input.items
    .filter((item) => item.qty > 0 && item.hargaNormal >= 0)
    .map((item) => {
      const hargaNormal = roundIdr(item.hargaNormal);
      const hargaMinimum = Math.min(hargaNormal, roundIdr(item.hargaMinimum));
      return { ...item, qty: Math.floor(item.qty), hargaNormal, hargaMinimum };
    });

  const subtotalNormal = normalizedItems.reduce((sum, i) => sum + i.hargaNormal * i.qty, 0);
  const totalHargaMinimum = normalizedItems.reduce((sum, i) => sum + i.hargaMinimum * i.qty, 0);

  if (normalizedItems.length === 0 || subtotalNormal <= 0) {
    return {
      subtotalNormal: 0,
      totalHargaMinimum: 0,
      ongkir: 0,
      diskonPromo: 0,
      diskonVoucher: 0,
      totalDiskon: 0,
      totalAkhir: 0,
      terkunciHargaMinimum: false,
      aturanDipakai: [],
      voucherDipakai: null,
      alasanVoucherDitolak: null,
    };
  }

  const eligibleRules = input.rules
    .filter(
      (rule) =>
        rule.aktif &&
        isWithinSchedule(rule.berlakuMulai, rule.berlakuSampai, now) &&
        hasRemainingQuota(rule.kuotaTotal, rule.terpakai ?? 0)
    )
    .sort((a, b) => {
      const typeDiff = RULE_TYPE_ORDER[a.tipe] - RULE_TYPE_ORDER[b.tipe];
      if (typeDiff !== 0) return typeDiff;
      return (a.prioritas ?? 10) - (b.prioritas ?? 10);
    });

  const stackableRules = eligibleRules.filter((r) => r.bolehDigabung);
  const nonStackableRules = eligibleRules.filter((r) => !r.bolehDigabung);

  const voucherCheckBase = input.voucher
    ? computeVoucherDiscount(input.voucher, subtotalNormal, subtotalNormal, now)
    : null;
  const alasanVoucherDitolak =
    voucherCheckBase && !voucherCheckBase.valid ? voucherCheckBase.reason : null;

  const candidates: CandidateOutcome[] = [];

  // Candidate 0: Baseline tanpa diskon
  candidates.push(clampOutcome(subtotalNormal, totalHargaMinimum, 0, 0, [], null, 0));

  // Candidate A: Rantai aturan stackable (+ voucher jika voucher juga bolehDigabung)
  {
    let totalPromoDiscount = 0;
    const appliedMap = new Map<number, AppliedRuleSummary>();

    for (const item of normalizedItems) {
      let runningLineTotal = item.hargaNormal * item.qty;
      for (const rule of stackableRules) {
        if (!ruleMatchesItem(rule, item)) continue;
        const d = computeRuleDiscountForLine(rule, runningLineTotal, item.qty);
        if (d <= 0) continue;
        runningLineTotal -= d;
        totalPromoDiscount += d;
        const prev = appliedMap.get(rule.id);
        appliedMap.set(rule.id, {
          id: rule.id,
          nama: rule.nama,
          tipe: rule.tipe,
          potongan: (prev?.potongan ?? 0) + d,
        });
      }
    }

    const appliedList = [...appliedMap.values()];
    const afterPromoSubtotal = Math.max(0, subtotalNormal - totalPromoDiscount);

    // Promo stackable saja
    if (totalPromoDiscount > 0) {
      candidates.push(
        clampOutcome(subtotalNormal, totalHargaMinimum, totalPromoDiscount, 0, appliedList, null, 2)
      );
    }

    // Promo stackable + Voucher (hanya jika voucher bolehDigabung === true)
    if (input.voucher && input.voucher.bolehDigabung && voucherCheckBase?.valid) {
      const vCheck = computeVoucherDiscount(input.voucher, afterPromoSubtotal, subtotalNormal, now);
      if (vCheck.valid && vCheck.discount > 0) {
        candidates.push(
          clampOutcome(
            subtotalNormal,
            totalHargaMinimum,
            totalPromoDiscount,
            vCheck.discount,
            appliedList,
            {
              id: input.voucher.id,
              kode: input.voucher.kode,
              nama: input.voucher.nama,
              potongan: vCheck.discount,
            },
            3
          )
        );
      }
    }
  }

  // Candidate B1: Evaluasi promo terbaik per-item (agar diskon menu spesifik untuk
  // produk berbeda di keranjang yang sama tetap bekerja bersamaan tanpa saling menggugurkan)
  if (eligibleRules.length > 0) {
    let perItemPromoDiscount = 0;
    const perItemAppliedMap = new Map<number, AppliedRuleSummary>();

    for (const item of normalizedItems) {
      const lineTotal = item.hargaNormal * item.qty;
      let bestRuleForItem: PricingRuleInput | null = null;
      let bestDiscountForItem = 0;

      for (const rule of eligibleRules) {
        if (!ruleMatchesItem(rule, item)) continue;
        const d = computeRuleDiscountForLine(rule, lineTotal, item.qty);
        if (d <= 0) continue;
        const isCurrentSpecific = rule.produkId != null || rule.produkVarianId != null;
        const isBestSpecific =
          bestRuleForItem != null &&
          (bestRuleForItem.produkId != null || bestRuleForItem.produkVarianId != null);
        if (
          d > bestDiscountForItem ||
          (d === bestDiscountForItem && isCurrentSpecific && !isBestSpecific)
        ) {
          bestDiscountForItem = d;
          bestRuleForItem = rule;
        }
      }

      if (bestRuleForItem && bestDiscountForItem > 0) {
        perItemPromoDiscount += bestDiscountForItem;
        const prev = perItemAppliedMap.get(bestRuleForItem.id);
        perItemAppliedMap.set(bestRuleForItem.id, {
          id: bestRuleForItem.id,
          nama: bestRuleForItem.nama,
          tipe: bestRuleForItem.tipe,
          potongan: (prev?.potongan ?? 0) + bestDiscountForItem,
        });
      }
    }

    if (perItemPromoDiscount > 0) {
      const appliedList = [...perItemAppliedMap.values()];
      candidates.push(
        clampOutcome(
          subtotalNormal,
          totalHargaMinimum,
          perItemPromoDiscount,
          0,
          appliedList,
          null,
          2
        )
      );

      // Jika voucher secara eksplisit diizinkan digabung (`bolehDigabung === true`),
      // gabungkan voucher dengan promo per-item sambil tetap mematuhi guardrail hargaMinimum.
      if (input.voucher && input.voucher.bolehDigabung && voucherCheckBase?.valid) {
        const afterPromoSubtotal = Math.max(0, subtotalNormal - perItemPromoDiscount);
        const vCheck = computeVoucherDiscount(
          input.voucher,
          afterPromoSubtotal,
          subtotalNormal,
          now
        );
        if (vCheck.valid && vCheck.discount > 0) {
          candidates.push(
            clampOutcome(
              subtotalNormal,
              totalHargaMinimum,
              perItemPromoDiscount,
              vCheck.discount,
              appliedList,
              {
                id: input.voucher.id,
                kode: input.voucher.kode,
                nama: input.voucher.nama,
                potongan: vCheck.discount,
              },
              3
            )
          );
        }
      }
    }
  }

  // Candidate B2: Setiap aturan non-stackable berdiri sendiri
  for (const rule of nonStackableRules) {
    let totalPromoDiscount = 0;
    for (const item of normalizedItems) {
      if (!ruleMatchesItem(rule, item)) continue;
      totalPromoDiscount += computeRuleDiscountForLine(rule, item.hargaNormal * item.qty, item.qty);
    }
    if (totalPromoDiscount > 0) {
      candidates.push(
        clampOutcome(
          subtotalNormal,
          totalHargaMinimum,
          totalPromoDiscount,
          0,
          [{ id: rule.id, nama: rule.nama, tipe: rule.tipe, potongan: totalPromoDiscount }],
          null,
          2
        )
      );
    }
  }

  // Candidate C: Voucher berdiri sendiri (berlaku baik untuk voucher non-stackable maupun stackable)
  if (input.voucher && voucherCheckBase?.valid && voucherCheckBase.discount > 0) {
    candidates.push(
      clampOutcome(
        subtotalNormal,
        totalHargaMinimum,
        0,
        voucherCheckBase.discount,
        [],
        {
          id: input.voucher.id,
          kode: input.voucher.kode,
          nama: input.voucher.nama,
          potongan: voucherCheckBase.discount,
        },
        1
      )
    );
  }

  // Pilih kandidat sah paling hemat (totalAkhir terkecil, tie-breaker priorityBias terbesar)
  candidates.sort((a, b) => {
    if (a.totalAkhir !== b.totalAkhir) return a.totalAkhir - b.totalAkhir;
    return b.priorityBias - a.priorityBias;
  });

  const best = candidates[0];
  const totalDiskon = best.diskonPromo + best.diskonVoucher;

  return {
    subtotalNormal,
    totalHargaMinimum,
    ongkir: 0,
    diskonPromo: best.diskonPromo,
    diskonVoucher: best.diskonVoucher,
    totalDiskon,
    totalAkhir: best.totalAkhir,
    terkunciHargaMinimum: best.terkunciHargaMinimum,
    aturanDipakai: best.aturanDipakai,
    voucherDipakai: best.voucherDipakai,
    alasanVoucherDitolak,
  };
}
