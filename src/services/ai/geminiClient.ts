import { GoogleGenAI } from '@google/genai';

export const GEMINI_GENERATION_MODEL = 'gemini-3.8-flash' as const;
export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001' as const;
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1' as const;
export const DEFAULT_OPENROUTER_MODEL = 'google/gemini-2.5-flash' as const;
export const DEFAULT_OPENROUTER_EMBEDDING_MODEL = 'openai/text-embedding-3-small' as const;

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

export function isOpenRouterConfigured(apiKey = process.env.OPENROUTER_API_KEY): boolean {
  const trimmed = apiKey?.trim();
  return Boolean(trimmed && trimmed !== 'CHANGE_ME_OPENROUTER_API_KEY');
}

export function resolveAiProvider(): AiProvider {
  const explicit = process.env.AI_PROVIDER?.trim().toLowerCase();
  if (explicit === 'openrouter') {
    return 'openrouter';
  }
  if (explicit === 'gemini') {
    return 'gemini';
  }
  return isOpenRouterConfigured() ? 'openrouter' : 'gemini';
}

export function isGeminiConfigured(apiKey?: string): boolean {
  if (apiKey !== undefined) {
    const trimmed = apiKey.trim();
    return Boolean(trimmed && trimmed !== 'CHANGE_ME_GEMINI_API_KEY');
  }
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGemini = Boolean(geminiKey && geminiKey !== 'CHANGE_ME_GEMINI_API_KEY');
  return hasGemini || isOpenRouterConfigured();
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

      const response = await getSdk().models.embedContent({
        model: GEMINI_EMBEDDING_MODEL,
        contents: normalized,
        config,
      });

      const values = response.embeddings?.[0]?.values;
      if (!Array.isArray(values) || values.length === 0) {
        throw new Error('Gemini embedding response tidak mengembalikan vektor yang valid.');
      }

      return values;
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

      const interaction = await getSdk().interactions.create({
        model: GEMINI_GENERATION_MODEL,
        input: prompt,
        store: false,
        ...(params.systemInstruction?.trim()
          ? { system_instruction: params.systemInstruction.trim() }
          : {}),
        ...(Object.keys(generationConfig).length > 0
          ? { generation_config: generationConfig }
          : {}),
      });

      return (interaction.output_text ?? '').trim();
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
