import { Router, Response } from 'express';
import { AksiLog, ArahTransaksi, SumberInput } from '@prisma/client';
import prisma from '../utils/database';
import { authenticate, authorizeRoles, AuthRequest } from '../middleware/auth';
import { errorResponse, successResponse } from '../utils/response';
import { generateReadableTransactionCode } from '../utils/transactionCode';
import { KODE_JENIS_BAWAAN } from '../utils/jenisBawaan';
import { logManualAction } from '../services/auditLogService';
import {
  evaluateMarketplacePricing,
  PricingItemInput,
  PricingRuleInput,
  VoucherInput,
} from '../services/pricingEngineService';

const router = Router();
router.use(authenticate, authorizeRoles('ADMIN', 'SUPER_ADMIN'));

/**
 * POST /api/v1/pos/orders
 * Menyimpan transaksi kasir / pesanan WhatsApp / Ambil di Toko dari Tab-Based MDI Workspace.
 * - Menghitung harga 100% di backend dengan guardrail harga_minimum.
 * - Mengurangi stok ProdukVarian secara atomik bila varian tertaut.
 * - Mencatat tepat 1 entri Transaksi Penjualan Frozen Food (INV-YYYYMMDD-NNN).
 */
router.post('/orders', async (req: AuthRequest, res: Response, next) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      throw errorResponse('Minimal 1 item menu harus dipilih untuk menyimpan pesanan kasir', 400);
    }

    const namaPelanggan =
      typeof req.body?.namaPelanggan === 'string' && req.body.namaPelanggan.trim()
        ? req.body.namaPelanggan.trim().slice(0, 100)
        : 'Pelanggan Kasir';
    const kanal =
      typeof req.body?.kanal === 'string' && req.body.kanal.trim()
        ? req.body.kanal.trim().slice(0, 40)
        : 'Ambil di Toko';
    const metodeBayar =
      typeof req.body?.metodeBayar === 'string' && req.body.metodeBayar.trim()
        ? req.body.metodeBayar.trim().slice(0, 40)
        : 'Tunai';
    const catatan =
      typeof req.body?.catatan === 'string' ? req.body.catatan.trim().slice(0, 200) : '';
    const voucherKode =
      typeof req.body?.voucherKode === 'string'
        ? req.body.voucherKode.trim().toUpperCase()
        : '';

    const productIds: number[] = [
      ...new Set<number>(
        rawItems
          .map((it: any) => Number(it?.produkId))
          .filter((id: number) => Number.isInteger(id) && id > 0)
      ),
    ];

    const products = await prisma.produk.findMany({
      where: { id: { in: productIds }, aktif: true },
      include: { varianList: true },
    });
    const productMap = new Map(products.map((p) => [p.id, p]));

    const pricingItems: PricingItemInput[] = [];
    const stockDeductions: Array<{ variantId: number; qty: number; label: string }> = [];
    const summaryLines: string[] = [];

    for (const raw of rawItems) {
      const produkId = Number(raw?.produkId);
      const qty = Math.floor(Number(raw?.qty) || 0);
      const produkVarianId = raw?.produkVarianId ? Number(raw.produkVarianId) : null;

      if (!Number.isInteger(produkId) || qty < 1 || qty > 999) {
        throw errorResponse('Produk dan jumlah item (1-999) wajib valid', 400);
      }

      const prod = productMap.get(produkId);
      if (!prod) {
        throw errorResponse(`Produk #${produkId} tidak ditemukan atau nonaktif`, 400);
      }

      const variant = produkVarianId
        ? prod.varianList.find((v) => v.id === produkVarianId)
        : prod.varianList.length === 1
          ? prod.varianList[0]
          : null;

      const hargaNormal = variant ? Number(variant.harga) : Number(prod.hargaDefault);
      const hargaMinimum = variant
        ? Number(variant.hargaMinimum)
        : Math.round(hargaNormal * 0.8);
      const label = variant
        ? `${prod.namaBarang} (${variant.namaVarian})`
        : prod.namaBarang;

      if (variant && variant.stok < qty) {
        throw errorResponse(
          `Stok ${label} tidak mencukupi (tersisa ${variant.stok}, diminta ${qty})`,
          400
        );
      }

      if (variant) {
        stockDeductions.push({ variantId: variant.id, qty, label });
      }

      pricingItems.push({
        produkId: prod.id,
        produkVarianId: variant?.id ?? null,
        nama: label,
        qty,
        hargaNormal,
        hargaMinimum,
      });
      summaryLines.push(`${qty}x ${label}`);
    }

    const [activeRules, foundVoucher, jenisFrozen] = await Promise.all([
      prisma.aturanHarga.findMany({ where: { aktif: true } }),
      voucherKode ? prisma.voucher.findUnique({ where: { kode: voucherKode } }) : Promise.resolve(null),
      prisma.jenisTransaksi.findFirst({
        where: { kode: KODE_JENIS_BAWAAN.PENDAPATAN_FROZEN },
      }),
    ]);

    if (!jenisFrozen) {
      throw errorResponse('Kategori Penjualan Frozen Food belum tersedia di database', 500);
    }

    const ruleInputs: PricingRuleInput[] = activeRules.map((r) => ({
      id: r.id,
      nama: r.nama,
      tipe: r.tipe,
      tipePotongan: r.tipePotongan,
      nilai: Number(r.nilai),
      minQty: r.minQty,
      produkId: r.produkId,
      produkVarianId: r.produkVarianId,
      berlakuMulai: r.berlakuMulai,
      berlakuSampai: r.berlakuSampai,
      kuotaTotal: r.kuotaTotal,
      terpakai: r.terpakai,
      prioritas: r.prioritas,
      bolehDigabung: r.bolehDigabung,
      aktif: r.aktif,
    }));

    const voucherInput: VoucherInput | null = foundVoucher
      ? {
          id: foundVoucher.id,
          kode: foundVoucher.kode,
          nama: foundVoucher.nama,
          tipePotongan: foundVoucher.tipePotongan,
          nilai: Number(foundVoucher.nilai),
          minBelanja: Number(foundVoucher.minBelanja),
          maksPotongan: foundVoucher.maksPotongan ? Number(foundVoucher.maksPotongan) : null,
          berlakuMulai: foundVoucher.berlakuMulai,
          berlakuSampai: foundVoucher.berlakuSampai,
          kuotaTotal: foundVoucher.kuotaTotal,
          terpakai: foundVoucher.terpakai,
          bolehDigabung: foundVoucher.bolehDigabung,
          aktif: foundVoucher.aktif,
        }
      : null;

    const pricing = evaluateMarketplacePricing({
      items: pricingItems,
      rules: ruleInputs,
      voucher: voucherInput,
      isMember: req.body?.isMember === true,
    });

    const today = new Date();
    const result = await prisma.$transaction(async (tx) => {
      for (const ded of stockDeductions) {
        const updated = await tx.produkVarian.updateMany({
          where: { id: ded.variantId, stok: { gte: ded.qty } },
          data: { stok: { decrement: ded.qty } },
        });
        if (updated.count === 0) {
          throw errorResponse(`Stok ${ded.label} berubah dan tidak mencukupi`, 409);
        }
      }

      if (pricing.voucherDipakai && foundVoucher) {
        await tx.voucher.update({
          where: { id: foundVoucher.id },
          data: { terpakai: { increment: 1 } },
        });
      }

      const kode = await generateReadableTransactionCode(tx, ArahTransaksi.PEMASUKAN, today);
      const detailParts = [
        `[${kanal}] ${namaPelanggan}: ${summaryLines.join(', ')}`,
        pricing.totalDiskon > 0 ? `(Diskon Rp${pricing.totalDiskon.toLocaleString('id-ID')})` : '',
        catatan ? `— ${catatan}` : '',
      ].filter(Boolean);

      const transaksi = await tx.transaksi.create({
        data: {
          kode,
          tanggal: today,
          jenisTransaksiId: jenisFrozen.id,
          namaTransaksi: jenisFrozen.namaTransaksi,
          detail: detailParts.join(' ').slice(0, 1000),
          jenisKas: metodeBayar,
          nominal: pricing.totalAkhir,
          sumberInput: SumberInput.MANUAL,
          dibuatOleh: req.user!.id,
        },
        include: {
          jenisTransaksi: { select: { id: true, kode: true, namaTransaksi: true, arah: true } },
        },
      });

      return transaksi;
    });

    await logManualAction(
      req.user!.id,
      'transaksi',
      AksiLog.TAMBAH,
      result.kode,
      `Pesanan kasir MDI (${kanal}) disimpan: ${result.kode} — Rp${pricing.totalAkhir.toLocaleString('id-ID')}`,
      result.id
    );

    res.status(201).json(
      successResponse({
        transaksi: result,
        pricing,
      })
    );
  } catch (error) {
    next(error);
  }
});

export default router;
