// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import { prisma } from '../../shared/database/prisma-client.js';
import { zaloOps, ZaloOpError } from '../../shared/zalo-operations.js';
import { emitChatMessage } from '../../shared/realtime/emit-chat.js';
import { logger } from '../../shared/utils/logger.js';
import {
  defaultAiProviderClient,
  type AiChatMessage,
  type AiProviderClient,
} from './auto-reply-ai-client.js';
import {
  resolveEffectiveBotConfig,
  type EffectiveBotConfig,
  type WorkingHoursConfig,
} from './auto-reply-config-service.js';
import { sanitizeSecretFromText } from './auto-reply-crypto.js';
import { retrieveRelevantKnowledge } from './auto-reply-knowledge-service.js';

export interface AutoReplyDispatchResult {
  ok: boolean;
  outboundMessageId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface AutoReplyDispatchAdapter {
  sendMessage: (
    accountId: string,
    threadId: string,
    threadType: 'user' | 'group',
    message: string,
  ) => Promise<AutoReplyDispatchResult>;
}

export const defaultAutoReplyDispatchAdapter: AutoReplyDispatchAdapter = {
  async sendMessage(accountId, threadId, threadType, message) {
    try {
      const zType = threadType === 'group' ? 1 : 0;
      const res = await zaloOps.sendMessage(accountId, threadId, zType, { msg: message }, null);
      if (!res) {
        return {
          ok: false,
          errorCode: 'NO_CONFIRMATION',
          errorMessage: 'Zalo API không trả về xác nhận gửi tin',
        };
      }
      const sr = res as {
        message?: { msgId?: string | number; cliMsgId?: string | number } | null;
        attachment?: Array<{ msgId?: string | number }>;
      };
      const outboundId = String(sr?.message?.msgId ?? sr?.message?.cliMsgId ?? sr?.attachment?.[0]?.msgId ?? '').trim();
      return {
        ok: true,
        outboundMessageId: outboundId || undefined,
      };
    } catch (err: any) {
      if (err instanceof ZaloOpError) {
        return {
          ok: false,
          errorCode: err.code,
          errorMessage: sanitizeSecretFromText(err.message),
        };
      }
      return {
        ok: false,
        errorCode: 'SEND_FAILED',
        errorMessage: sanitizeSecretFromText(err?.message ?? 'Gửi tin nhắn thất bại'),
      };
    }
  },
};

// Track msgIds do bot gửi trong RAM (TTL 10 phút) để nhận diện tức thì khi selfListen echo về
const BOT_SENT_TTL_MS = 10 * 60_000;
const botSentMsgCache = new Map<string, number>();

function botSentCacheKey(accountId: string, msgId: string): string {
  return `${accountId}:${msgId}`;
}

export function markBotSentMessageId(accountId: string, msgId: string | null | undefined): void {
  const id = String(msgId ?? '').trim();
  if (!accountId || !id) return;
  const now = Date.now();
  botSentMsgCache.set(botSentCacheKey(accountId, id), now + BOT_SENT_TTL_MS);
  if (botSentMsgCache.size > 5000) {
    for (const [k, exp] of botSentMsgCache.entries()) {
      if (exp < now) botSentMsgCache.delete(k);
    }
  }
}

export async function isBotSentMessage(accountId: string, msgId: string | null | undefined): Promise<boolean> {
  const id = String(msgId ?? '').trim();
  if (!accountId || !id) return false;
  const key = botSentCacheKey(accountId, id);
  const exp = botSentMsgCache.get(key);
  if (exp && exp >= Date.now()) return true;
  if (exp) botSentMsgCache.delete(key);

  const hit = await prisma.zaloBotActivityLog.findFirst({
    where: { zaloAccountId: accountId, outboundMessageId: id },
    select: { id: true },
  });
  return Boolean(hit);
}

export async function recordHumanTakeover(
  orgId: string,
  conversationId: string,
  zaloAccountId: string,
  userId?: string | null,
  pauseMinutes?: number,
): Promise<void> {
  try {
    if (!prisma?.zaloBotConversationState?.upsert) return;
    const config = await resolveEffectiveBotConfig(orgId, zaloAccountId).catch(() => null);
    const mins = pauseMinutes ?? config?.handoffAutoPauseMinutes ?? 60;
    const pausedUntil =
      mins <= 0 ? new Date('2099-01-01T00:00:00Z') : new Date(Date.now() + mins * 60_000);

    await prisma.zaloBotConversationState.upsert({
      where: { conversationId },
      create: {
        id: randomUUID(),
        orgId,
        conversationId,
        zaloAccountId,
        botEnabled: true,
        needsHuman: false,
        humanTakeoverAt: new Date(),
        humanTakeoverByUserId: userId ?? null,
        botPausedUntil: pausedUntil,
        lastBotStatus: 'human_takeover',
      },
      update: {
        needsHuman: false,
        humanTakeoverAt: new Date(),
        humanTakeoverByUserId: userId ?? undefined,
        botPausedUntil: pausedUntil,
        lastBotStatus: 'human_takeover',
      },
    });
  } catch (err: any) {
    logger.warn(`[auto-reply] recordHumanTakeover ignored error: ${err?.message ?? err}`);
  }
}

export async function handleSelfMessageForAutoReply(
  orgId: string,
  conversationId: string,
  zaloAccountId: string,
  msgId: string | null | undefined,
): Promise<void> {
  if (!orgId || !conversationId || !zaloAccountId) return;
  if (await isBotSentMessage(zaloAccountId, msgId)) return;
  await recordHumanTakeover(orgId, conversationId, zaloAccountId, null);
}

function parseOffsetMinutes(tz: string): number {
  const m = String(tz ?? '+07:00').match(/^([+-])(\d{2}):(\d{2})$/);
  if (!m) return 7 * 60;
  const sign = m[1] === '-' ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

export function isWithinWorkingHours(wh: WorkingHoursConfig, now = new Date()): boolean {
  const offsetMin = parseOffsetMinutes(wh.timezone || '+07:00');
  const shifted = new Date(now.getTime() + offsetMin * 60_000);
  const day = shifted.getUTCDay();
  const days = Array.isArray(wh.days) ? wh.days : [1, 2, 3, 4, 5, 6];
  if (!days.includes(day)) return false;

  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  const cur = `${hh}:${mm}`;
  const start = wh.start || '08:00';
  const end = wh.end || '18:00';
  return cur >= start && cur <= end;
}

function normalizeMatchText(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function stripPunctuationForExact(text: string): string {
  return normalizeMatchText(text).replace(/^[?!.,;:'"()]+|[?!.,;:'"()]+$/g, '').trim();
}

function truncateReply(text: string, maxLength: number): string {
  const clean = String(text ?? '').trim();
  const limit = Math.max(50, maxLength || 500);
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, Math.max(1, limit - 3)).trimEnd()}...`;
}

export interface EvaluateBotReplyInput {
  orgId: string;
  config: EffectiveBotConfig;
  zaloAccountId: string;
  conversationId?: string | null;
  inboundText: string;
  isFirstInbound?: boolean;
  historyOverride?: AiChatMessage[];
  now?: Date;
}

export interface EvaluateBotReplyOutput {
  shouldReply: boolean;
  replyText: string;
  replyMode: string;
  status: 'SUCCESS' | 'FAILED' | 'HANDOFF' | 'SKIPPED' | 'UNREPLIED';
  needsHuman: boolean;
  needsHumanReason?: string;
  aiProvider?: string | null;
  aiModel?: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  matchedRuleName?: string;
  knowledgeUsedCount: number;
  errorCode?: string;
  errorMessage?: string;
}

async function matchKeywordRule(orgId: string, effectiveConfigId: string, inboundText: string) {
  const rules = await prisma.zaloBotKeywordRule.findMany({
    where: {
      orgId,
      enabled: true,
      OR: [{ botConfigId: null }, { botConfigId: effectiveConfigId }],
    },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
  });

  const normalized = normalizeMatchText(inboundText);
  const exactClean = stripPunctuationForExact(inboundText);
  if (!normalized) return null;

  for (const rule of rules) {
    const kws = Array.isArray(rule.keywords)
      ? rule.keywords.map((k) => String(k)).filter(Boolean)
      : [];
    const hit = kws.some((kw) => {
      const kwNorm = normalizeMatchText(kw);
      if (!kwNorm) return false;
      if (rule.matchType === 'exact') {
        return exactClean === stripPunctuationForExact(kwNorm);
      }
      return normalized.includes(kwNorm);
    });
    if (hit) return rule;
  }
  return null;
}

async function loadConversationHistoryForAi(
  conversationId: string,
  zaloAccountId: string,
  limit: number,
  excludeMessageId?: string,
): Promise<AiChatMessage[]> {
  if (!conversationId || limit <= 0) return [];
  const rows = await prisma.message.findMany({
    where: {
      conversationId,
      isDeleted: false,
      contentType: 'text',
      ...(excludeMessageId ? { id: { not: excludeMessageId } } : {}),
      conversation: { zaloAccountId },
    },
    orderBy: { sentAt: 'desc' },
    take: limit,
    select: { senderType: true, content: true },
  });
  return [...rows]
    .reverse()
    .filter((r) => Boolean(r.content?.trim()))
    .map((r) => ({
      role: r.senderType === 'self' ? 'assistant' : 'user',
      content: String(r.content ?? '').trim(),
    }));
}

export async function evaluateBotReply(
  input: EvaluateBotReplyInput,
  deps: { aiClient?: AiProviderClient; excludeMessageId?: string } = {},
): Promise<EvaluateBotReplyOutput> {
  const { orgId, config, inboundText } = input;
  const now = input.now ?? new Date();
  const aiClient = deps.aiClient ?? defaultAiProviderClient;

  // 1. Kiểm tra chế độ mặc định / ngoài giờ / nhân viên bận
  if (config.workingHoursEnabled && !isWithinWorkingHours(config.workingHoursJson, now)) {
    const offMsg = config.offHoursMessage.trim();
    if (offMsg) {
      return {
        shouldReply: true,
        replyText: truncateReply(offMsg, config.maxReplyLength),
        replyMode: 'default',
        status: 'SUCCESS',
        needsHuman: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        knowledgeUsedCount: 0,
      };
    }
  }

  if (config.staffBusyMode && config.staffBusyMessage.trim()) {
    return {
      shouldReply: true,
      replyText: truncateReply(config.staffBusyMessage, config.maxReplyLength),
      replyMode: 'default',
      status: 'SUCCESS',
      needsHuman: true,
      needsHumanReason: 'Nhân viên đang bận',
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      knowledgeUsedCount: 0,
    };
  }

  if (config.replyMode === 'default') {
    const msg =
      (input.isFirstInbound && config.greetingMessage.trim()) ||
      config.greetingMessage.trim() ||
      config.staffBusyMessage.trim() ||
      config.offHoursMessage.trim() ||
      config.fallbackMessage.trim();
    if (!msg) {
      return {
        shouldReply: false,
        replyText: '',
        replyMode: 'default',
        status: 'UNREPLIED',
        needsHuman: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        knowledgeUsedCount: 0,
        errorMessage: 'Chưa cấu hình nội dung trả lời mặc định',
      };
    }
    return {
      shouldReply: true,
      replyText: truncateReply(msg, config.maxReplyLength),
      replyMode: 'default',
      status: 'SUCCESS',
      needsHuman: false,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      knowledgeUsedCount: 0,
    };
  }

  // 2. Chế độ keyword hoặc ưu tiên keyword trong chế độ kết hợp (hybrid)
  if (config.replyMode === 'keyword' || config.replyMode === 'hybrid') {
    const matched = await matchKeywordRule(orgId, config.effectiveConfigId, inboundText);
    if (matched) {
      return {
        shouldReply: true,
        replyText: truncateReply(matched.replyContent, config.maxReplyLength),
        replyMode: 'keyword',
        status: 'SUCCESS',
        needsHuman: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        matchedRuleName: matched.name,
        knowledgeUsedCount: 0,
      };
    }

    if (config.replyMode === 'keyword') {
      return {
        shouldReply: false,
        replyText: '',
        replyMode: 'keyword',
        status: 'UNREPLIED',
        needsHuman: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        knowledgeUsedCount: 0,
      };
    }
  }

  // 3. Chế độ AI hoặc nhánh AI trong chế độ hybrid
  const kbResult = await retrieveRelevantKnowledge(
    orgId,
    {
      botConfigId: config.effectiveConfigId,
      useSharedKnowledge: config.useSharedKnowledge,
      knowledgeBaseIds: config.knowledgeBaseIds,
    },
    inboundText,
    5,
  );

  // Chống bịa đặt khi strictKnowledgeOnly = true và kho kiến thức hoàn toàn không có thông tin khớp
  if (config.strictKnowledgeOnly && (!kbResult.hasRelevantMatch || kbResult.chunks.length === 0)) {
    const handoff = config.handoffMessage.trim();
    return {
      shouldReply: Boolean(handoff),
      replyText: handoff ? truncateReply(handoff, config.maxReplyLength) : '',
      replyMode: config.replyMode,
      status: 'HANDOFF',
      needsHuman: true,
      needsHumanReason: 'Không có dữ liệu trong Kho kiến thức để trả lời chính xác',
      aiProvider: config.aiProvider,
      aiModel: config.aiModel,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      knowledgeUsedCount: 0,
    };
  }

  const history =
    input.historyOverride ??
    (input.conversationId
      ? await loadConversationHistoryForAi(
          input.conversationId,
          input.zaloAccountId,
          config.maxHistoryMessages,
          deps.excludeMessageId,
        )
      : []);

  const knowledgeBlock = kbResult.chunks.length
    ? kbResult.chunks
        .map((c, i) => `[${i + 1}] (${c.category} - ${c.title}): ${c.content}`)
        .join('\n')
    : '(Không có dữ liệu kiến thức)';

  const composedSystemPrompt = [
    config.systemPrompt,
    'QUY TẮC BẮT BUỘC:',
    '- Chỉ trả lời dựa trên Kho kiến thức bên dưới và lịch sử hội thoại, KHÔNG tự bịa giá, chính sách hoặc thông số ngoài dữ liệu được cung cấp.',
    config.strictKnowledgeOnly
      ? '- Nếu Kho kiến thức không đủ thông tin để trả lời chắc chắn câu hỏi của khách, hãy trả lời đúng chuỗi "[NEED_HUMAN]" để chuyển nhân viên hỗ trợ.'
      : '- Nếu không chắc chắn về thông tin cụ thể, hãy lịch sự hẹn nhân viên kiểm tra lại.',
    `- Giới hạn độ dài câu trả lời tối đa khoảng ${config.maxReplyLength} ký tự.`,
    '',
    'KHO KIẾN THỨC:',
    knowledgeBlock,
  ].join('\n');

  try {
    const aiRes = await aiClient.generateReply({
      provider: config.aiProvider,
      baseUrl: config.aiBaseUrl,
      apiKey: config.decryptedApiKey,
      model: config.aiModel,
      systemPrompt: composedSystemPrompt,
      history,
      userMessage: inboundText,
      maxTokens: Math.min(2000, Math.max(120, Math.ceil(config.maxReplyLength * 1.2))),
      temperature: config.temperature,
    });

    if (/\[NEED_HUMAN\]/i.test(aiRes.text)) {
      const handoff = config.handoffMessage.trim();
      return {
        shouldReply: Boolean(handoff),
        replyText: handoff ? truncateReply(handoff, config.maxReplyLength) : '',
        replyMode: 'ai',
        status: 'HANDOFF',
        needsHuman: true,
        needsHumanReason: 'AI xác định cần nhân viên tư vấn thêm',
        aiProvider: aiRes.provider,
        aiModel: aiRes.model,
        promptTokens: aiRes.promptTokens,
        completionTokens: aiRes.completionTokens,
        totalTokens: aiRes.totalTokens,
        estimatedCostUsd: aiRes.estimatedCostUsd,
        knowledgeUsedCount: kbResult.chunks.length,
      };
    }

    return {
      shouldReply: true,
      replyText: truncateReply(aiRes.text, config.maxReplyLength),
      replyMode: 'ai',
      status: 'SUCCESS',
      needsHuman: false,
      aiProvider: aiRes.provider,
      aiModel: aiRes.model,
      promptTokens: aiRes.promptTokens,
      completionTokens: aiRes.completionTokens,
      totalTokens: aiRes.totalTokens,
      estimatedCostUsd: aiRes.estimatedCostUsd,
      knowledgeUsedCount: kbResult.chunks.length,
    };
  } catch (err: any) {
    const errMsg = sanitizeSecretFromText(err?.message ?? 'Lỗi gọi AI');
    if (config.replyMode === 'hybrid' && config.fallbackMessage.trim()) {
      return {
        shouldReply: true,
        replyText: truncateReply(config.fallbackMessage, config.maxReplyLength),
        replyMode: 'hybrid_fallback',
        status: 'SUCCESS',
        needsHuman: true,
        needsHumanReason: `AI lỗi, đã dùng câu trả lời dự phòng: ${errMsg}`,
        aiProvider: config.aiProvider,
        aiModel: config.aiModel,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        knowledgeUsedCount: kbResult.chunks.length,
        errorCode: 'AI_ERROR_FALLBACK',
        errorMessage: errMsg,
      };
    }

    return {
      shouldReply: false,
      replyText: '',
      replyMode: 'ai',
      status: 'FAILED',
      needsHuman: true,
      needsHumanReason: `AI lỗi: ${errMsg}`,
      aiProvider: config.aiProvider,
      aiModel: config.aiModel,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
      knowledgeUsedCount: kbResult.chunks.length,
      errorCode: 'AI_ERROR',
      errorMessage: errMsg,
    };
  }
}

export interface IncomingBotMessagePayload {
  orgId: string;
  zaloAccountId: string;
  conversationId: string;
  inboundMessageId: string;
  messageDbId?: string;
  senderUid?: string | null;
  senderName?: string | null;
  content: string;
  contentType: string;
  threadId: string;
  threadType: 'user' | 'group';
  mentions?: Array<{ uid: string; pos?: number; len?: number; type?: number }>;
  receivedAt?: string;
  isSelf?: boolean;
  isBackfill?: boolean;
}

export interface ProcessBotDeps {
  adapter?: AutoReplyDispatchAdapter;
  aiClient?: AiProviderClient;
  io?: Server | null;
  now?: Date;
}

function checkGroupTriggerMatched(
  payload: IncomingBotMessagePayload,
  config: EffectiveBotConfig,
  accountZaloUid: string | null,
  accountDisplayName: string | null,
): boolean {
  if (!config.groupRequireMentionOrCommand) return true;
  if (
    accountZaloUid &&
    Array.isArray(payload.mentions) &&
    payload.mentions.some((m) => String(m.uid) === String(accountZaloUid))
  ) {
    return true;
  }
  const lower = String(payload.content ?? '').toLowerCase();
  if (accountDisplayName && lower.includes(`@${accountDisplayName.toLowerCase()}`)) {
    return true;
  }
  return config.groupTriggerKeywords.some((cmd) => {
    const clean = String(cmd ?? '').trim().toLowerCase();
    return Boolean(clean && lower.includes(clean));
  });
}

export async function processIncomingMessageForBot(
  payload: IncomingBotMessagePayload,
  deps: ProcessBotDeps = {},
): Promise<{ status: string; skippedReason?: string; logId?: string }> {
  const started = Date.now();
  const now = deps.now ?? new Date();
  const adapter = deps.adapter ?? defaultAutoReplyDispatchAdapter;

  if (payload.isBackfill) {
    return { status: 'SKIPPED', skippedReason: 'backfill' };
  }
  if (payload.isSelf) {
    if (!(await isBotSentMessage(payload.zaloAccountId, payload.inboundMessageId))) {
      await recordHumanTakeover(payload.orgId, payload.conversationId, payload.zaloAccountId);
    }
    return { status: 'SKIPPED', skippedReason: 'self_message' };
  }

  const account = await prisma.zaloAccount.findFirst({
    where: { id: payload.zaloAccountId, orgId: payload.orgId, archivedAt: null },
    select: { id: true, zaloUid: true, displayName: true, privacyMode: true, ownerUserId: true },
  });
  if (!account) {
    return { status: 'SKIPPED', skippedReason: 'account_not_found' };
  }

  const config = await resolveEffectiveBotConfig(payload.orgId, payload.zaloAccountId);
  if (!config.enabled) {
    return { status: 'SKIPPED', skippedReason: 'bot_disabled' };
  }

  // Chống xử lý trùng Message ID theo (orgId, zaloAccountId, inboundMessageId)
  const inboundMsgId = String(payload.inboundMessageId || payload.messageDbId || randomUUID()).trim();
  const existingLog = await prisma.zaloBotActivityLog.findFirst({
    where: {
      orgId: payload.orgId,
      zaloAccountId: payload.zaloAccountId,
      inboundMessageId: inboundMsgId,
    },
    select: { id: true, status: true },
  });
  if (existingLog) {
    return { status: 'SKIPPED', skippedReason: 'duplicate_message_id', logId: existingLog.id };
  }

  const expiresAt = new Date(now.getTime() + Math.max(1, config.logRetentionDays) * 86_400_000);
  const logId = randomUUID();
  try {
    await prisma.zaloBotActivityLog.create({
      data: {
        id: logId,
        orgId: payload.orgId,
        botConfigId: config.id,
        zaloAccountId: payload.zaloAccountId,
        accountName: account.displayName || null,
        conversationId: payload.conversationId,
        externalThreadId: payload.threadId,
        threadType: payload.threadType,
        senderUid: payload.senderUid ?? null,
        senderName: payload.senderName ?? null,
        inboundMessageId: inboundMsgId,
        receivedAt: payload.receivedAt ? new Date(payload.receivedAt) : now,
        inboundContent: String(payload.content ?? '').slice(0, 4000),
        replyMode: config.replyMode,
        status: 'SKIPPED',
        expiresAt,
      },
    });
  } catch (err: any) {
    if (err?.code === 'P2002') {
      return { status: 'SKIPPED', skippedReason: 'duplicate_message_id_race' };
    }
    throw err;
  }

  const finishLog = async (patch: Record<string, any>) => {
    await prisma.zaloBotActivityLog.update({
      where: { id: logId },
      data: {
        processingMs: Date.now() - started,
        ...patch,
      },
    });
  };

  // Chống vòng lặp giữa các bot / tài khoản Zalo nội bộ cùng org
  if (payload.senderUid) {
    const internalBotAccount = await prisma.zaloAccount.findFirst({
      where: { orgId: payload.orgId, zaloUid: payload.senderUid, archivedAt: null },
      select: { id: true },
    });
    if (internalBotAccount) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'BOT_LOOP_GUARD',
        errorMessage: 'Bỏ qua tin từ tài khoản nội bộ trong hệ thống để chống vòng lặp bot',
      });
      return { status: 'SKIPPED', skippedReason: 'internal_account_loop_guard', logId };
    }
  }

  // Phạm vi & danh sách loại trừ
  if (payload.senderUid && config.excludedUserUids.includes(payload.senderUid)) {
    await finishLog({
      status: 'SKIPPED',
      errorCode: 'EXCLUDED_USER',
      errorMessage: 'Người gửi nằm trong danh sách loại trừ',
    });
    return { status: 'SKIPPED', skippedReason: 'excluded_user', logId };
  }

  if (payload.threadType === 'user') {
    if (!config.replyPrivateMessages) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'PRIVATE_SCOPE_DISABLED',
        errorMessage: 'Bot tắt trả lời tin nhắn riêng',
      });
      return { status: 'SKIPPED', skippedReason: 'private_scope_disabled', logId };
    }
  } else {
    if (!config.replyGroupMessages) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'GROUP_SCOPE_DISABLED',
        errorMessage: 'Bot tắt trả lời tin nhắn nhóm',
      });
      return { status: 'SKIPPED', skippedReason: 'group_scope_disabled', logId };
    }
    if (config.excludedGroupIds.includes(payload.threadId)) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'EXCLUDED_GROUP',
        errorMessage: 'Nhóm nằm trong danh sách loại trừ',
      });
      return { status: 'SKIPPED', skippedReason: 'excluded_group', logId };
    }
    if (config.allowedGroupIds.length > 0 && !config.allowedGroupIds.includes(payload.threadId)) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'GROUP_NOT_ALLOWED',
        errorMessage: 'Nhóm chưa được cấp quyền trả lời',
      });
      return { status: 'SKIPPED', skippedReason: 'group_not_allowed', logId };
    }
    if (!checkGroupTriggerMatched(payload, config, account.zaloUid, account.displayName)) {
      await finishLog({
        status: 'SKIPPED',
        errorCode: 'GROUP_NO_TRIGGER',
        errorMessage: 'Tin nhắn nhóm chưa nhắc tên hoặc gọi lệnh kích hoạt bot',
      });
      return { status: 'SKIPPED', skippedReason: 'group_no_trigger', logId };
    }
  }

  if (payload.contentType !== 'text' || !String(payload.content ?? '').trim()) {
    await finishLog({
      status: 'SKIPPED',
      errorCode: 'UNSUPPORTED_CONTENT',
      errorMessage: `Bỏ qua tin loại ${payload.contentType || 'empty'}`,
    });
    return { status: 'SKIPPED', skippedReason: 'non_text_message', logId };
  }

  // Kiểm tra trạng thái bot riêng của hội thoại & tạm dừng khi nhân viên tiếp nhận
  const convState = await prisma.zaloBotConversationState.upsert({
    where: { conversationId: payload.conversationId },
    create: {
      id: randomUUID(),
      orgId: payload.orgId,
      conversationId: payload.conversationId,
      zaloAccountId: payload.zaloAccountId,
      botEnabled: true,
      lastInboundAt: now,
    },
    update: {
      lastInboundAt: now,
    },
  });

  if (!convState.botEnabled) {
    await finishLog({
      status: 'SKIPPED',
      errorCode: 'CONV_BOT_DISABLED',
      errorMessage: 'Bot đang tắt riêng cho hội thoại này',
    });
    return { status: 'SKIPPED', skippedReason: 'conversation_bot_disabled', logId };
  }

  if (convState.botPausedUntil && convState.botPausedUntil.getTime() > now.getTime()) {
    await finishLog({
      status: 'SKIPPED',
      errorCode: 'HUMAN_TAKEOVER_PAUSED',
      errorMessage: 'Bot đang tạm dừng vì nhân viên đã tiếp nhận hội thoại',
    });
    return { status: 'SKIPPED', skippedReason: 'human_takeover_paused', logId };
  }

  if (
    config.replyCooldownSec > 0 &&
    convState.lastBotReplyAt &&
    now.getTime() - convState.lastBotReplyAt.getTime() < config.replyCooldownSec * 1000
  ) {
    await finishLog({
      status: 'SKIPPED',
      errorCode: 'COOLDOWN_ACTIVE',
      errorMessage: `Giãn nhịp trả lời (${config.replyCooldownSec}s)`,
    });
    return { status: 'SKIPPED', skippedReason: 'cooldown_active', logId };
  }

  // Đánh giá câu trả lời
  const evalRes = await evaluateBotReply(
    {
      orgId: payload.orgId,
      config,
      zaloAccountId: payload.zaloAccountId,
      conversationId: payload.conversationId,
      inboundText: payload.content,
      now,
    },
    { aiClient: deps.aiClient, excludeMessageId: payload.messageDbId },
  );

  if (!evalRes.shouldReply || !evalRes.replyText) {
    await prisma.zaloBotConversationState.update({
      where: { id: convState.id },
      data: {
        needsHuman: evalRes.needsHuman ? true : convState.needsHuman,
        needsHumanReason: evalRes.needsHumanReason ?? convState.needsHumanReason,
        lastBotStatus: evalRes.status === 'FAILED' ? 'error' : evalRes.status.toLowerCase(),
      },
    });
    await finishLog({
      replyMode: evalRes.replyMode,
      aiProvider: evalRes.aiProvider ?? null,
      aiModel: evalRes.aiModel ?? null,
      status: evalRes.status,
      errorCode: evalRes.errorCode ?? null,
      errorMessage: evalRes.errorMessage ?? evalRes.needsHumanReason ?? null,
      promptTokens: evalRes.promptTokens,
      completionTokens: evalRes.completionTokens,
      totalTokens: evalRes.totalTokens,
      estimatedCostUsd: evalRes.estimatedCostUsd,
    });
    return { status: evalRes.status, logId };
  }

  // Gửi qua adapter được cấp phép
  const dispatch = await adapter.sendMessage(
    payload.zaloAccountId,
    payload.threadId,
    payload.threadType,
    evalRes.replyText,
  );

  if (!dispatch.ok) {
    await prisma.zaloBotConversationState.update({
      where: { id: convState.id },
      data: {
        needsHuman: true,
        needsHumanReason: dispatch.errorMessage || 'Bot gửi tin thất bại',
        lastBotStatus: 'error',
      },
    });
    await finishLog({
      replyContent: evalRes.replyText,
      replyMode: evalRes.replyMode,
      aiProvider: evalRes.aiProvider ?? null,
      aiModel: evalRes.aiModel ?? null,
      status: 'FAILED',
      errorCode: dispatch.errorCode ?? 'SEND_FAILED',
      errorMessage: sanitizeSecretFromText(dispatch.errorMessage ?? 'Không gửi được tin trả lời'),
      promptTokens: evalRes.promptTokens,
      completionTokens: evalRes.completionTokens,
      totalTokens: evalRes.totalTokens,
      estimatedCostUsd: evalRes.estimatedCostUsd,
    });
    return { status: 'FAILED', logId };
  }

  const outboundZaloMsgId = dispatch.outboundMessageId || `bot:${randomUUID()}`;
  markBotSentMessageId(payload.zaloAccountId, outboundZaloMsgId);

  // Lưu tin nhắn do Bot gửi vào bảng Message để đồng bộ lịch sử & giao diện Inbox
  const sentAt = new Date();
  let createdMsg: any = null;
  try {
    createdMsg = await prisma.message.create({
      data: {
        id: randomUUID(),
        conversationId: payload.conversationId,
        zaloMsgId: outboundZaloMsgId,
        senderType: 'self',
        senderUid: account.zaloUid || '',
        senderName: account.displayName || 'Bot',
        content: evalRes.replyText,
        contentType: 'text',
        sentAt,
        isLocal: !dispatch.outboundMessageId,
        sentVia: 'auto_reply_bot',
        metadata: {
          sender: {
            kind: 'auto_reply_bot',
            name: 'Auto Reply Bot',
            botConfigId: config.id,
            replyMode: evalRes.replyMode,
          },
        },
      },
    });

    await prisma.conversation.update({
      where: { id: payload.conversationId },
      data: { lastMessageAt: sentAt, isReplied: true, unreadCount: 0 },
    });

    if (deps.io) {
      await emitChatMessage({
        io: deps.io,
        orgId: payload.orgId,
        accountId: payload.zaloAccountId,
        conversationId: payload.conversationId,
        message: { ...createdMsg, zaloMsgIdNum: createdMsg.zaloMsgIdNum?.toString() ?? null },
        privacyMode: account.privacyMode,
        ownerUserId: account.ownerUserId,
      });
    }
  } catch (err: any) {
    logger.warn(`[auto-reply] lưu Message bot gửi bị lỗi (không làm rớt log): ${err?.message ?? err}`);
  }

  const finalStatus = evalRes.status === 'HANDOFF' ? 'HANDOFF' : 'SUCCESS';
  await prisma.zaloBotConversationState.update({
    where: { id: convState.id },
    data: {
      lastBotReplyAt: sentAt,
      lastBotStatus: finalStatus === 'HANDOFF' ? 'handoff' : 'replied',
      needsHuman: evalRes.needsHuman,
      needsHumanReason: evalRes.needsHuman ? (evalRes.needsHumanReason ?? 'Cần nhân viên hỗ trợ') : null,
    },
  });

  await finishLog({
    outboundMessageId: outboundZaloMsgId,
    replyContent: evalRes.replyText,
    replyMode: evalRes.replyMode,
    aiProvider: evalRes.aiProvider ?? null,
    aiModel: evalRes.aiModel ?? null,
    status: finalStatus,
    errorCode: evalRes.errorCode ?? null,
    errorMessage: evalRes.errorMessage ?? null,
    promptTokens: evalRes.promptTokens,
    completionTokens: evalRes.completionTokens,
    totalTokens: evalRes.totalTokens,
    estimatedCostUsd: evalRes.estimatedCostUsd,
  });

  return { status: finalStatus, logId };
}

export async function cleanupExpiredBotLogs(orgId?: string): Promise<number> {
  const res = await prisma.zaloBotActivityLog.deleteMany({
    where: {
      ...(orgId ? { orgId } : {}),
      expiresAt: { not: null, lt: new Date() },
    },
  });
  return res.count;
}
