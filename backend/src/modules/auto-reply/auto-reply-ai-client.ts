// SPDX-License-Identifier: AGPL-3.0-or-later
import { sanitizeSecretFromText } from './auto-reply-crypto.js';

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiGenerateParams {
  provider: string;
  baseUrl?: string | null;
  apiKey: string;
  model: string;
  systemPrompt: string;
  history: AiChatMessage[];
  userMessage: string;
  maxTokens?: number;
  temperature?: number;
}

export interface AiGenerateResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  model: string;
  provider: string;
}

export interface AiProviderClient {
  generateReply(params: AiGenerateParams): Promise<AiGenerateResult>;
}

const DEFAULT_OPENAI_BASE = 'https://api.openai.com';
const DEFAULT_GEMINI_BASE = 'https://generativelanguage.googleapis.com';

// Bảng giá tham khảo USD / 1M tokens (input, output) để ước tính chi phí hiển thị Dashboard
const TOKEN_PRICING_PER_MILLION: Array<{ match: RegExp; input: number; output: number }> = [
  { match: /^gpt-4o-mini/i, input: 0.15, output: 0.6 },
  { match: /^gpt-4o/i, input: 2.5, output: 10.0 },
  { match: /^gpt-4\.1-nano/i, input: 0.1, output: 0.4 },
  { match: /^gpt-4\.1-mini/i, input: 0.4, output: 1.6 },
  { match: /^gpt-4\.1/i, input: 2.0, output: 8.0 },
  { match: /^gpt-5-mini/i, input: 0.25, output: 2.0 },
  { match: /^gpt-5/i, input: 1.25, output: 10.0 },
  { match: /^gemini-2\.5-flash/i, input: 0.15, output: 0.6 },
  { match: /^gemini-2\.5-pro/i, input: 1.25, output: 10.0 },
  { match: /^gemini-2\.0-flash/i, input: 0.1, output: 0.4 },
  { match: /^gemini-1\.5-flash/i, input: 0.075, output: 0.3 },
];

export function estimateAiCostUsd(model: string, promptTokens: number, completionTokens: number): number {
  const row = TOKEN_PRICING_PER_MILLION.find((item) => item.match.test(model));
  if (!row) return 0;
  const cost = (promptTokens / 1_000_000) * row.input + (completionTokens / 1_000_000) * row.output;
  return Number(cost.toFixed(6));
}

export function resolveOpenAiCompatUrl(baseUrl?: string | null): string {
  const raw = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!raw) return `${DEFAULT_OPENAI_BASE}/v1/chat/completions`;
  if (/\/chat\/completions$/i.test(raw)) return raw;
  if (/\/v\d+$/i.test(raw) || /\/compatible-mode\/v\d+$/i.test(raw)) return `${raw}/chat/completions`;
  return `${raw}/v1/chat/completions`;
}

async function callOpenAiCompat(params: AiGenerateParams): Promise<AiGenerateResult> {
  const url = resolveOpenAiCompatUrl(params.baseUrl);
  const maxTokens = Math.max(32, Math.min(4096, Number(params.maxTokens ?? 400)));
  const usesMaxCompletionTokens = /^(gpt-5|o1|o3|o4)/i.test(params.model);

  const messages: Array<{ role: string; content: string }> = [
    { role: 'system', content: params.systemPrompt || 'Bạn là trợ lý CSKH.' },
    ...params.history.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content,
    })),
    { role: 'user', content: params.userMessage },
  ];

  const body: Record<string, unknown> = {
    model: params.model,
    messages,
    [usesMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens']: maxTokens,
  };
  if (!usesMaxCompletionTokens && typeof params.temperature === 'number') {
    body.temperature = params.temperature;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(sanitizeSecretFromText(`AI HTTP ${response.status}: ${errBody.slice(0, 220)}`));
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const text = String(data.choices?.[0]?.message?.content ?? '').trim();
    if (!text) throw new Error('Nhà cung cấp AI trả về nội dung rỗng');

    const promptTokens = Number(data.usage?.prompt_tokens ?? 0);
    const completionTokens = Number(data.usage?.completion_tokens ?? 0);
    const totalTokens = Number(data.usage?.total_tokens ?? promptTokens + completionTokens);

    return {
      text,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: estimateAiCostUsd(params.model, promptTokens, completionTokens),
      model: params.model,
      provider: params.provider,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function callGemini(params: AiGenerateParams): Promise<AiGenerateResult> {
  const baseUrl = String(params.baseUrl || DEFAULT_GEMINI_BASE).trim().replace(/\/+$/, '');
  const model = params.model || 'gemini-2.5-flash';
  const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const maxOutputTokens = Math.max(32, Math.min(4096, Number(params.maxTokens ?? 400)));

  const contents = [
    ...params.history.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    })),
    { role: 'user', parts: [{ text: params.userMessage }] },
  ];

  const generationConfig: Record<string, unknown> = {
    temperature: typeof params.temperature === 'number' ? params.temperature : 0.3,
    maxOutputTokens,
  };
  if (/^gemini-2\.5/i.test(model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt || 'Bạn là trợ lý CSKH.' }] },
        contents,
        generationConfig,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(sanitizeSecretFromText(`Gemini HTTP ${response.status}: ${errBody.slice(0, 220)}`));
    }

    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const text = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) {
      throw new Error(`Gemini trả về rỗng (finishReason=${data.candidates?.[0]?.finishReason || 'unknown'})`);
    }

    const promptTokens = Number(data.usageMetadata?.promptTokenCount ?? 0);
    const completionTokens = Number(data.usageMetadata?.candidatesTokenCount ?? 0);
    const totalTokens = Number(data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens);

    return {
      text,
      promptTokens,
      completionTokens,
      totalTokens,
      estimatedCostUsd: estimateAiCostUsd(model, promptTokens, completionTokens),
      model,
      provider: params.provider,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const defaultAiProviderClient: AiProviderClient = {
  async generateReply(params: AiGenerateParams): Promise<AiGenerateResult> {
    if (!params.apiKey?.trim()) {
      throw new Error('Chưa cấu hình API Key cho nhà cung cấp AI');
    }
    if (params.provider === 'gemini') {
      return callGemini(params);
    }
    if (params.provider === 'openai' || params.provider === 'openai_compat') {
      return callOpenAiCompat(params);
    }
    throw new Error(`Nhà cung cấp AI không được hỗ trợ: ${params.provider}`);
  },
};

export async function testAiProviderConnection(
  params: {
    provider: string;
    baseUrl?: string | null;
    apiKey: string;
    model: string;
  },
  aiClient: AiProviderClient = defaultAiProviderClient,
): Promise<{
  ok: boolean;
  latencyMs: number;
  replyPreview?: string;
  model: string;
  provider: string;
  error?: string;
}> {
  const started = Date.now();
  try {
    const res = await aiClient.generateReply({
      provider: params.provider,
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      model: params.model,
      systemPrompt: 'Chỉ trả lời ngắn gọn: OK',
      history: [],
      userMessage: 'Kiểm tra kết nối.',
      maxTokens: 32,
      temperature: 0,
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      replyPreview: res.text.slice(0, 120),
      model: res.model,
      provider: res.provider,
    };
  } catch (err: any) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      model: params.model,
      provider: params.provider,
      error: sanitizeSecretFromText(err?.message ?? 'Kết nối AI thất bại'),
    };
  }
}
