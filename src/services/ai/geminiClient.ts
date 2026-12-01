import { GoogleGenAI } from '@google/genai';

export const GEMINI_GENERATION_MODEL = 'gemini-3.8-flash' as const;
export const GEMINI_FALLBACK_GENERATION_MODEL = 'gemini-3.5-flash-lite' as const;
export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001' as const;
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1' as const;
export const DEFAULT_OPENROUTER_MODEL = 'google/gemini-3.5-flash-lite' as const;
export const DEFAULT_OPENROUTER_EMBEDDING_MODEL = 'openai/text-embedding-3-small' as const;
const PRIMARY_GEMINI_TIMEOUT_MS = 12_000;

export type AiProvider = 'gemini' | 'openrouter';

export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

export interface EmbedTextOptions {
  title?: string;
}

export interface GenerateGroundedAnswerParams {
  prompt: string;
  systemInstruction?: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface GeminiSdkLike {
  models: {
    embedContent(params: {
      model: string;
      contents: string;
      config?: {
        taskType?: string;
        title?: string;
      };
    }): Promise<{
      embeddings?: Array<{ values?: number[] }>;
    }>;
  };
  interactions: {
    create(params: {
      model: string;
      input: string;
      store: false;
      system_instruction?: string;
      generation_config?: {
        temperature?: number;
        max_output_tokens?: number;
      };
    }): Promise<{
      output_text?: string | null;
    }>;
  };
}

export interface GeminiClient {
  embedText(
    text: string,
    taskType: EmbeddingTaskType,
    options?: EmbedTextOptions
  ): Promise<number[]>;
  generateGroundedAnswer(params: GenerateGroundedAnswerParams): Promise<string>;
}

export interface CreateGeminiClientOptions {
  apiKey?: string;
  sdk?: GeminiSdkLike;
}

export function isGeminiApiKeyConfigured(apiKey = process.env.GEMINI_API_KEY): boolean {
  const trimmed = apiKey?.trim();
  return Boolean(trimmed && trimmed !== 'CHANGE_ME_GEMINI_API_KEY');
}

export function isOpenRouterConfigured(apiKey = process.env.OPENROUTER_API_KEY): boolean {
  const trimmed = apiKey?.trim();
  return Boolean(trimmed && trimmed !== 'CHANGE_ME_OPENROUTER_API_KEY');
}

export function resolveAiProvider(): AiProvider {
  const explicit = process.env.AI_PROVIDER?.trim().toLowerCase();
  if (explicit === 'openrouter') {
    return 'openrouter';
  }
  return 'gemini';
}

export function getActiveGenerationModel(provider: AiProvider = resolveAiProvider()): string {
  if (provider === 'openrouter') {
    return process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;
  }
  return process.env.GEMINI_MODEL?.trim() || GEMINI_GENERATION_MODEL;
}

export function getActiveEmbeddingModel(provider: AiProvider = resolveAiProvider()): string {
  if (provider === 'openrouter') {
    return process.env.OPENROUTER_EMBEDDING_MODEL?.trim() || DEFAULT_OPENROUTER_EMBEDDING_MODEL;
  }
  return process.env.GEMINI_EMBEDDING_MODEL?.trim() || GEMINI_EMBEDDING_MODEL;
}

export function isGeminiConfigured(apiKey?: string): boolean {
  if (apiKey !== undefined) {
    const trimmed = apiKey.trim();
    return Boolean(trimmed && trimmed !== 'CHANGE_ME_GEMINI_API_KEY');
  }
  if (resolveAiProvider() === 'openrouter') {
    return isOpenRouterConfigured();
  }
  return isGeminiApiKeyConfigured();
}

function getOpenRouterApiKey(): string {
  const apiKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
  if (!isOpenRouterConfigured(apiKey)) {
    throw new Error('OPENROUTER_API_KEY belum dikonfigurasi pada environment backend.');
  }
  return apiKey;
}

function getOpenRouterHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': process.env.WEB_APP_URL?.trim() || 'http://localhost:3000',
    'X-Title': 'SOJU FnB AI',
  };
}

async function openRouterEmbedText(text: string): Promise<number[]> {
  const apiKey = getOpenRouterApiKey();
  const model =
    process.env.OPENROUTER_EMBEDDING_MODEL?.trim() || DEFAULT_OPENROUTER_EMBEDDING_MODEL;

  const response = await fetch(`${OPENROUTER_BASE_URL}/embeddings`, {
    method: 'POST',
    headers: getOpenRouterHeaders(apiKey),
    body: JSON.stringify({
      model,
      input: text,
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`OpenRouter embedding gagal (HTTP ${response.status}): ${errText.slice(0, 200)}`);
  }

  const json = (await response.json()) as {
    data?: Array<{ embedding?: number[] }>;
  };
  const values = json.data?.[0]?.embedding;
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('OpenRouter embedding response tidak mengembalikan vektor yang valid.');
  }
  return values;
}

async function openRouterGenerateAnswer(params: GenerateGroundedAnswerParams): Promise<string> {
  const apiKey = getOpenRouterApiKey();
  const model = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [];
  if (params.systemInstruction?.trim()) {
    messages.push({ role: 'system', content: params.systemInstruction.trim() });
  }
  messages.push({ role: 'user', content: params.prompt.trim() });

  const body: Record<string, unknown> = {
    model,
    messages,
  };
  if (params.temperature !== undefined) {
    body.temperature = params.temperature;
  }
  const envMaxTokens = Number(process.env.OPENROUTER_MAX_TOKENS);
  const defaultMaxTokens =
    Number.isFinite(envMaxTokens) && envMaxTokens > 0 ? envMaxTokens : 2048;
  body.max_tokens = params.maxOutputTokens ?? defaultMaxTokens;

  const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: getOpenRouterHeaders(apiKey),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`OpenRouter chat gagal (HTTP ${response.status}): ${errText.slice(0, 200)}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  return (json.choices?.[0]?.message?.content ?? '').trim();
}

function isRetryableGeminiError(error: unknown): boolean {
  const status = typeof (error as { status?: unknown })?.status === 'number'
    ? (error as { status: number }).status
    : undefined;
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(429|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|TIMEOUT)\b/i.test(
    message
  );
}

function formatGeminiError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  if (/\b(401|403|API_KEY_INVALID|PERMISSION_DENIED|API key not valid)\b/i.test(message)) {
    return new Error(
      'GEMINI_API_KEY Google AI Studio tidak valid atau ditolak. Periksa API key pada konfigurasi backend.'
    );
  }
  if (/\b(429|RESOURCE_EXHAUSTED|quota)\b/i.test(message)) {
    return new Error(
      'Kuota Gemini API Google AI Studio sedang mencapai batas sementara. Coba lagi beberapa saat lagi.'
    );
  }
  if (/\b(503|UNAVAILABLE|high demand|overloaded)\b/i.test(message)) {
    return new Error(
      'Server Gemini Google AI Studio sedang mengalami lonjakan trafik sementara. Silakan kirim ulang pesan Anda.'
    );
  }
  return error instanceof Error ? error : new Error(message);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`GEMINI_TIMEOUT after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

function resolveSdk(options?: CreateGeminiClientOptions): GeminiSdkLike {
  if (options?.sdk) {
    return options.sdk;
  }

  const apiKey = (options?.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!isGeminiConfigured(apiKey)) {
    throw new Error('GEMINI_API_KEY belum dikonfigurasi pada environment backend.');
  }

  return new GoogleGenAI({ apiKey }) as unknown as GeminiSdkLike;
}

export function createGeminiClient(options?: CreateGeminiClientOptions): GeminiClient {
  let cachedSdk: GeminiSdkLike | null = options?.sdk ?? null;

  const shouldUseOpenRouter = (): boolean =>
    !options?.sdk && !options?.apiKey && resolveAiProvider() === 'openrouter';

  const getSdk = (): GeminiSdkLike => {
    if (!cachedSdk) {
      cachedSdk = resolveSdk(options);
    }
    return cachedSdk;
  };

  return {
    async embedText(
      text: string,
      taskType: EmbeddingTaskType,
      embedOptions?: EmbedTextOptions
    ): Promise<number[]> {
      const normalized = text.trim();
      if (!normalized) {
        throw new Error('Teks untuk embedding tidak boleh kosong.');
      }

      if (shouldUseOpenRouter()) {
        return openRouterEmbedText(normalized);
      }

      const config: { taskType: EmbeddingTaskType; title?: string } = {
        taskType,
      };
      if (taskType === 'RETRIEVAL_DOCUMENT' && embedOptions?.title?.trim()) {
        config.title = embedOptions.title.trim();
      }

      const embeddingModel = options?.sdk
        ? GEMINI_EMBEDDING_MODEL
        : getActiveEmbeddingModel('gemini');

      try {
        const response = await getSdk().models.embedContent({
          model: embeddingModel,
          contents: normalized,
          config,
        });

        const values = response.embeddings?.[0]?.values;
        if (!Array.isArray(values) || values.length === 0) {
          throw new Error('Gemini embedding response tidak mengembalikan vektor yang valid.');
        }

        return values;
      } catch (error) {
        if (options?.sdk) {
          throw error;
        }
        throw formatGeminiError(error);
      }
    },

    async generateGroundedAnswer(params: GenerateGroundedAnswerParams): Promise<string> {
      const prompt = params.prompt.trim();
      if (!prompt) {
        throw new Error('Prompt untuk Gemini tidak boleh kosong.');
      }

      if (shouldUseOpenRouter()) {
        return openRouterGenerateAnswer(params);
      }

      const generationConfig: {
        temperature?: number;
        max_output_tokens?: number;
      } = {};

      if (params.temperature !== undefined) {
        generationConfig.temperature = params.temperature;
      }
      if (params.maxOutputTokens !== undefined) {
        generationConfig.max_output_tokens = params.maxOutputTokens;
      }

      const basePayload = {
        input: prompt,
        store: false as const,
        ...(params.systemInstruction?.trim()
          ? { system_instruction: params.systemInstruction.trim() }
          : {}),
        ...(Object.keys(generationConfig).length > 0
          ? { generation_config: generationConfig }
          : {}),
      };

      if (options?.sdk) {
        const interaction = await getSdk().interactions.create({
          model: GEMINI_GENERATION_MODEL,
          ...basePayload,
        });
        return (interaction.output_text ?? '').trim();
      }

      const primaryModel = getActiveGenerationModel('gemini');
      const candidateModels = Array.from(
        new Set([primaryModel, GEMINI_FALLBACK_GENERATION_MODEL, GEMINI_GENERATION_MODEL])
      );

      let lastError: unknown;
      for (let idx = 0; idx < candidateModels.length; idx += 1) {
        const model = candidateModels[idx];
        const hasFallback = idx < candidateModels.length - 1;
        try {
          const call = getSdk().interactions.create({
            model,
            ...basePayload,
          });
          const interaction = hasFallback
            ? await withTimeout(call, PRIMARY_GEMINI_TIMEOUT_MS)
            : await call;
          return (interaction.output_text ?? '').trim();
        } catch (error) {
          lastError = error;
          if (hasFallback && isRetryableGeminiError(error)) {
            console.warn(
              `[GeminiClient] Model "${model}" tidak tersedia sementara, beralih ke "${candidateModels[idx + 1]}".`
            );
            continue;
          }
          throw formatGeminiError(error);
        }
      }

      throw formatGeminiError(lastError);
    },
  };
}

const defaultGeminiClient = createGeminiClient();

export function embedText(
  text: string,
  taskType: EmbeddingTaskType,
  options?: EmbedTextOptions
): Promise<number[]> {
  return defaultGeminiClient.embedText(text, taskType, options);
}

export function generateGroundedAnswer(params: GenerateGroundedAnswerParams): Promise<string> {
  return defaultGeminiClient.generateGroundedAnswer(params);
}

export default defaultGeminiClient;
