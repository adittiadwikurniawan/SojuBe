import type { AiDocumentSourceType, AiRoleScope } from '@prisma/client';
import defaultPrisma from '../../utils/database';
import {
  getActiveEmbeddingModel,
  getActiveGenerationModel,
  isGeminiConfigured,
  resolveAiProvider,
} from './geminiClient';

export const AI_PERSONA_CMS_KEY = 'ai_system_persona' as const;

export type AiTonePreset = 'ramah_profesional' | 'ringkas' | 'formal';

export interface AiPersonaConfig {
  tone: AiTonePreset;
  customInstructions: string;
  updatedAt: string | null;
}

export interface AiDocumentListItem {
  id: number;
  title: string;
  sourceType: AiDocumentSourceType;
  sourceRef: string | null;
  roleScope: AiRoleScope;
  aktif: boolean;
  chunkCount: number;
  contentPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiSystemStatusDto {
  provider: 'gemini' | 'openrouter';
  generationModel: string;
  embeddingModel: string;
  keyLoaded: boolean;
  documentsCount: number;
  chunksCount: number;
  expectedEmbeddingDim: number;
  detectedEmbeddingDim: number | null;
  needsReindex: boolean;
}

const VALID_TONES = new Set<AiTonePreset>(['ramah_profesional', 'ringkas', 'formal']);

const TONE_DIRECTIVES: Record<AiTonePreset, string> = {
  ramah_profesional:
    'Gunakan gaya komunikasi ramah, hangat, dan profesional khas tim operasional SOJU FnB.',
  ringkas:
    'Gunakan gaya komunikasi super ringkas, padat, langsung ke poin utama dengan daftar poin dan angka jelas.',
  formal:
    'Gunakan gaya komunikasi formal dan terstruktur seperti laporan manajerial resmi.',
};

export const DEFAULT_AI_PERSONA_CONFIG: AiPersonaConfig = {
  tone: 'ramah_profesional',
  customInstructions:
    'Jawab langsung ke inti pertanyaan dengan bahasa percakapan yang natural dan jelas, prioritaskan akurasi angka rupiah (format Rp), dan sebutkan perintah /add atau /ask hanya jika relevan dengan pertanyaan pengguna.',
  updatedAt: null,
};

export function normalizeTonePreset(raw: unknown): AiTonePreset {
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase() as AiTonePreset;
    if (VALID_TONES.has(normalized)) {
      return normalized;
    }
  }
  return DEFAULT_AI_PERSONA_CONFIG.tone;
}

export function formatPersonaDirective(config: AiPersonaConfig): string {
  const parts: string[] = [TONE_DIRECTIVES[config.tone] ?? TONE_DIRECTIVES.ramah_profesional];
  const extra = config.customInstructions.trim();
  if (extra) {
    parts.push(`Instruksi Bisnis Tambahan dari Super Admin SOJU:\n${extra.slice(0, 1200)}`);
  }
  return parts.join('\n');
}

export async function getAiPersonaConfig(): Promise<AiPersonaConfig> {
  try {
    const record = await defaultPrisma.cmsContent.findUnique({
      where: { key: AI_PERSONA_CMS_KEY },
      select: { konten: true, diubahPada: true },
    });
    if (!record?.konten) {
      return { ...DEFAULT_AI_PERSONA_CONFIG };
    }
    const parsed = JSON.parse(record.konten) as {
      tone?: unknown;
      customInstructions?: unknown;
    };
    return {
      tone: normalizeTonePreset(parsed.tone),
      customInstructions:
        typeof parsed.customInstructions === 'string'
          ? parsed.customInstructions.trim().slice(0, 1200)
          : DEFAULT_AI_PERSONA_CONFIG.customInstructions,
      updatedAt: record.diubahPada ? record.diubahPada.toISOString() : null,
    };
  } catch {
    return { ...DEFAULT_AI_PERSONA_CONFIG };
  }
}

export async function saveAiPersonaConfig(input: {
  actorId: number;
  tone?: unknown;
  customInstructions?: unknown;
}): Promise<AiPersonaConfig> {
  const tone = normalizeTonePreset(input.tone);
  const customInstructions =
    typeof input.customInstructions === 'string'
      ? input.customInstructions.trim().slice(0, 1200)
      : '';

  const payload = JSON.stringify({ tone, customInstructions });

  const saved = await defaultPrisma.cmsContent.upsert({
    where: { key: AI_PERSONA_CMS_KEY },
    update: {
      judul: 'Konfigurasi Persona & Instruksi SOJU AI',
      subJudul: tone,
      konten: payload,
      aktif: true,
    },
    create: {
      key: AI_PERSONA_CMS_KEY,
      judul: 'Konfigurasi Persona & Instruksi SOJU AI',
      subJudul: tone,
      konten: payload,
      aktif: true,
      dibuatOleh: input.actorId,
    },
    select: { diubahPada: true },
  });

  return {
    tone,
    customInstructions,
    updatedAt: saved.diubahPada ? saved.diubahPada.toISOString() : new Date().toISOString(),
  };
}

export async function listAiDocuments(): Promise<AiDocumentListItem[]> {
  const docs = await defaultPrisma.aiDocument.findMany({
    where: { aktif: true },
    orderBy: [{ sourceType: 'asc' }, { updatedAt: 'desc' }],
    select: {
      id: true,
      title: true,
      sourceType: true,
      sourceRef: true,
      roleScope: true,
      aktif: true,
      content: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: { chunks: true },
      },
    },
  });

  return docs.map((doc) => ({
    id: doc.id,
    title: doc.title,
    sourceType: doc.sourceType,
    sourceRef: doc.sourceRef,
    roleScope: doc.roleScope,
    aktif: doc.aktif,
    chunkCount: doc._count.chunks,
    contentPreview: doc.content.replace(/\s+/g, ' ').trim().slice(0, 180),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  }));
}

export async function deleteManualAiDocument(id: number): Promise<{ id: number; title: string }> {
  const existing = await defaultPrisma.aiDocument.findUnique({
    where: { id },
    select: { id: true, title: true, sourceType: true },
  });

  if (!existing) {
    const err = new Error('Dokumen pengetahuan AI tidak ditemukan.') as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  if (existing.sourceType === 'PRODUK' || existing.sourceType === 'CMS') {
    const err = new Error(
      'Dokumen otomatis dari Produk/CMS tidak dapat dihapus langsung. Ubah datanya di CMS lalu jalankan Reindex.'
    ) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  await defaultPrisma.aiDocument.delete({ where: { id } });
  return { id: existing.id, title: existing.title };
}

export async function getAiSystemStatus(): Promise<AiSystemStatusDto> {
  const provider = resolveAiProvider();
  const generationModel = getActiveGenerationModel(provider);
  const embeddingModel = getActiveEmbeddingModel(provider);
  const expectedEmbeddingDim = provider === 'gemini' ? 3072 : 1536;

  let documentsCount = 0;
  let chunksCount = 0;
  let detectedEmbeddingDim: number | null = null;

  try {
    const [docCount, chunkCount, sampleChunk] = await Promise.all([
      defaultPrisma.aiDocument.count({ where: { aktif: true } }),
      defaultPrisma.aiChunk.count(),
      defaultPrisma.aiChunk.findFirst({
        select: { embedding: true },
        orderBy: { id: 'desc' },
      }),
    ]);

    documentsCount = docCount;
    chunksCount = chunkCount;
    if (sampleChunk && Array.isArray(sampleChunk.embedding)) {
      detectedEmbeddingDim = sampleChunk.embedding.length;
    }
  } catch {
    // Allow status endpoint to degrade gracefully when DB tables are mocked or empty
  }

  const needsReindex =
    chunksCount === 0 ||
    (detectedEmbeddingDim !== null && detectedEmbeddingDim !== expectedEmbeddingDim);

  return {
    provider,
    generationModel,
    embeddingModel,
    keyLoaded: isGeminiConfigured(),
    documentsCount,
    chunksCount,
    expectedEmbeddingDim,
    detectedEmbeddingDim,
    needsReindex,
  };
}
