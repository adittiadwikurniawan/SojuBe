import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createLoginFailedLimiter } from '../src/middleware/security';
import { isOutOfScopeOrRefusalAnswer, OUT_OF_SCOPE_MARKER, REFUSAL_MESSAGE_ID } from '../src/services/ai/promptGuard';
import { createAiChatService } from '../src/services/ai/aiChatService';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    pengguna: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    pelanggan: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    pesananPelanggan: { findUnique: vi.fn(), update: vi.fn() },
    notifikasi: { create: vi.fn(), createMany: vi.fn() },
    pushSubscription: { findMany: vi.fn() },
    logAudit: { create: vi.fn() },
    jenisTransaksi: { findUnique: vi.fn() },
  },
}));

vi.mock('../src/utils/database', () => ({ default: prismaMock }));

import app from '../src/index';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key';
const makeAdminToken = (id = 1, email = 'owner@soju.test') =>
  jwt.sign({ id, email }, JWT_SECRET, { expiresIn: '1h' });

describe('SOJU v3.1 Stabilisasi Guardrails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.logAudit.create.mockResolvedValue({ id: 1 });
    prismaMock.pushSubscription.findMany.mockResolvedValue([]);
    prismaMock.notifikasi.create.mockResolvedValue({ id: 1 });
    prismaMock.notifikasi.createMany.mockResolvedValue({ count: 0 });
  });

  describe('AI 3-Layer Anti-Halusinasi Guardrail', () => {
    it('detects [OUT_OF_SCOPE] marker and refusal phrasing accurately', () => {
      expect(isOutOfScopeOrRefusalAnswer(`${OUT_OF_SCOPE_MARKER} Maaf saya tidak tahu.`)).toBe(true);
      expect(isOutOfScopeOrRefusalAnswer('Maaf, informasi tersebut tidak tersedia dalam data operasional SOJU.')).toBe(true);
      expect(isOutOfScopeOrRefusalAnswer('Pertanyaan ini berada di luar cakupan operasional SOJU.')).toBe(true);
      expect(isOutOfScopeOrRefusalAnswer('Harga Dimsum Ayam Original adalah Rp 18.000 per pack [D1].')).toBe(false);
    });

    it('forces REFUSAL with empty citations when LLM emits [OUT_OF_SCOPE] despite vector candidates', async () => {
      const chatPrisma = {
        aiConversation: {
          findFirst: vi.fn().mockResolvedValue({
            id: 9,
            penggunaId: 1,
            judul: 'Test',
            roleScope: 'ALL_ADMIN',
            pesan: [],
          }),
          create: vi.fn().mockResolvedValue({
            id: 9,
            penggunaId: 1,
            judul: 'Test',
            roleScope: 'ALL_ADMIN',
            pesan: [],
          }),
          findMany: vi.fn(),
          update: vi.fn().mockResolvedValue({ id: 9 }),
          deleteMany: vi.fn(),
        },
        aiMessage: {
          findMany: vi.fn().mockResolvedValue([]),
          create: vi.fn().mockImplementation(async ({ data }) => ({
            id: data.role === 'USER' ? 101 : 102,
            ...data,
            createdAt: new Date(),
            dibuatPada: new Date(),
          })),
        },
        aiActionDraft: {
          findFirst: vi.fn(),
          findMany: vi.fn(),
          create: vi.fn(),
          update: vi.fn(),
        },
      } as any;

      const vectorRetriever = {
        retrieve: vi.fn().mockResolvedValue({
          query: 'Bagaimana cara kerja mesin mobil listrik?',
          topK: 3,
          threshold: 0.68,
          totalCandidates: 1,
          totalQualified: 1,
          hasRelevantContext: true,
          chunks: [
            {
              chunkId: 1,
              documentId: 1,
              citationId: '[D1]',
              title: 'SOP Dapur SOJU',
              sourceType: 'SOP',
              sourceRef: null,
              roleScope: 'ALL_ADMIN',
              score: 0.77,
              content: 'Panduan operasional dapur SOJU.',
              snippet: 'Panduan operasional dapur SOJU.',
            },
          ],
          citations: [
            {
              id: '[D1]',
              documentId: 1,
              chunkId: 1,
              title: 'SOP Dapur SOJU',
              sourceType: 'SOP',
              sourceRef: null,
              roleScope: 'ALL_ADMIN',
              score: 0.77,
              snippet: 'Panduan operasional dapur SOJU.',
            },
          ],
        }),
      };

      const geminiClient = {
        embedText: vi.fn(),
        generateGroundedAnswer: vi
          .fn()
          .mockResolvedValue(
            `${OUT_OF_SCOPE_MARKER} Topik mesin mobil listrik tidak ada di dokumen SOJU.`
          ),
      };

      const service = createAiChatService({
        prisma: chatPrisma,
        vectorRetriever: vectorRetriever as any,
        geminiClient: geminiClient as any,
        sqlTools: {} as any,
        actionDraftService: {} as any,
        settingsService: {
          getActivePersona: vi.fn().mockResolvedValue({
            gayaBahasa: 'RAMAH_PROFESIONAL',
            instruksiKhusus: '',
          }),
        } as any,
      });

      const res = await service.sendMessage({
        conversationId: 9,
        penggunaId: 1,
        callerRole: 'ADMIN',
        message: 'Bagaimana cara kerja mesin mobil listrik?',
      });

      expect(res.routePath).toBe('REFUSAL');
      expect(res.citations).toEqual([]);
      expect(res.assistantMessage.content).toBe(REFUSAL_MESSAGE_ID);
      expect(res.assistantMessage.content).not.toContain('[D1]');
    });
  });

  describe('Auth Login Failed Limiter (5x per IP+email)', () => {
    it('locks after 5 failed attempts for the same email while allowing successful logins and other emails', async () => {
      const testApp = express();
      testApp.use(express.json());
      testApp.use('/login', createLoginFailedLimiter({ limit: 5, windowMs: 60_000 }));
      testApp.post('/login', (req, res) => {
        if (req.body.password === 'Correct#123') {
          return res.status(200).json({ success: true });
        }
        return res.status(401).json({ success: false, message: 'Email atau password salah.' });
      });

      // 6 successful logins never trigger lockout because skipSuccessfulRequests: true
      for (let i = 0; i < 6; i++) {
        const ok = await request(testApp)
          .post('/login')
          .send({ email: 'good@soju.test', password: 'Correct#123' });
        expect(ok.status).toBe(200);
      }

      // 5 failed attempts for user A -> 6th gets 429
      for (let i = 0; i < 5; i++) {
        const fail = await request(testApp)
          .post('/login')
          .send({ email: 'locked@soju.test', password: 'wrong' });
        expect(fail.status).toBe(401);
      }
      const locked = await request(testApp)
        .post('/login')
        .send({ email: 'locked@soju.test', password: 'wrong' });
      expect(locked.status).toBe(429);
      expect(locked.body.message).toContain('10 menit');

      // Different email on same IP is NOT locked
      const otherEmail = await request(testApp)
        .post('/login')
        .send({ email: 'other@soju.test', password: 'Correct#123' });
      expect(otherEmail.status).toBe(200);
    });
  });

  describe('Order Payment Settlement Guard & Transaction Nominal Cap', () => {
    it('blocks PATCH /api/v1/customer-orders/:id/status -> SELESAI with 409 if paymentStatus !== PAID', async () => {
      prismaMock.pengguna.findUnique.mockResolvedValue({
        id: 1,
        nama: 'Owner SOJU',
        email: 'owner@soju.test',
        peran: 'SUPER_ADMIN',
        aktif: true,
      });
      prismaMock.pesananPelanggan.findUnique.mockResolvedValue({
        id: 77,
        kode: 'ORD-TEST-001',
        pelangganId: 10,
        status: 'MENUNGGU_PEMBAYARAN',
        paymentStatus: 'UNPAID',
        namaPemesan: 'Kak Rani',
        pelanggan: { id: 10, nama: 'Kak Rani' },
      });

      const blocked = await request(app)
        .patch('/api/v1/customer-orders/77/status')
        .set('Authorization', `Bearer ${makeAdminToken(1, 'owner@soju.test')}`)
        .send({ status: 'SELESAI' });

      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toContain('belum lunas');
    });

    it('rejects POST /api/v1/transactions when nominal exceeds Rp 999.999.999', async () => {
      prismaMock.pengguna.findUnique.mockResolvedValue({
        id: 1,
        nama: 'Owner SOJU',
        email: 'owner@soju.test',
        peran: 'SUPER_ADMIN',
        aktif: true,
      });

      const res = await request(app)
        .post('/api/v1/transactions')
        .set('Authorization', `Bearer ${makeAdminToken(1, 'owner@soju.test')}`)
        .send({
          tanggal: '2026-12-07',
          jenis_transaksi_id: 1,
          nominal: 1_200_000_000,
        });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('999.999.999');
    });
  });
});
