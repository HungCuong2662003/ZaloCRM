// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { prisma } from '../../shared/database/prisma-client.js';
import { zaloPool } from '../zalo/zalo-pool.js';
import { decryptBotSecret, encryptBotSecret, maskSecret } from './auto-reply-crypto.js';

export type ReplyMode = 'keyword' | 'ai' | 'hybrid' | 'default';
export type AiProviderType = 'openai' | 'gemini' | 'openai_compat';

export interface WorkingHoursConfig {
  timezone: string;
  days: number[]; // 0=CN, 1..6 = T2..T7
  start: string; // HH:mm
  end: string; // HH:mm
}

export interface SanitizedBotConfig {
  id: string;
  orgId: string;
  zaloAccountId: string | null;
  isSystemDefault: boolean;
  overrideDefault: boolean;
  enabled: boolean;
  replyMode: ReplyMode;
  aiProvider: AiProviderType;
  aiBaseUrl: string | null;
  hasAiApiKey: boolean;
  aiApiKeyMask: string;
  aiModel: string;
  systemPrompt: string;
  maxReplyLength: number;
  maxHistoryMessages: number;
  temperature: number;
  greetingMessage: string;
  offHoursMessage: string;
  staffBusyMessage: string;
  fallbackMessage: string;
  handoffMessage: string;
  workingHoursEnabled: boolean;
  workingHoursJson: WorkingHoursConfig;
  staffBusyMode: boolean;
  replyPrivateMessages: boolean;
  replyGroupMessages: boolean;
  allowedGroupIds: string[];
  groupRequireMentionOrCommand: boolean;
  groupTriggerKeywords: string[];
  excludedUserUids: string[];
  excludedGroupIds: string[];
  useSharedKnowledge: boolean;
  knowledgeBaseIds: string[];
  strictKnowledgeOnly: boolean;
  handoffAutoPauseMinutes: number;
  logRetentionDays: number;
  replyCooldownSec: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface EffectiveBotConfig extends SanitizedBotConfig {
  effectiveConfigId: string;
  decryptedApiKey: string;
}

const DEFAULT_SYSTEM_PROMPT =
  'Bạn là trợ lý CSKH chuyên nghiệp, trả lời ngắn gọn, lịch sự bằng tiếng Việt và chỉ dựa trên thông tin được cung cấp trong Kho kiến thức.';

const DEFAULT_WORKING_HOURS: WorkingHoursConfig = {
  timezone: '+07:00',
  days: [1, 2, 3, 4, 5, 6],
  start: '08:00',
  end: '18:00',
};

function toStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => String(v).trim()).filter(Boolean);
}

function normalizeWorkingHours(val: unknown): WorkingHoursConfig {
  const obj = (val && typeof val === 'object' ? val : {}) as Record<string, any>;
  const days = Array.isArray(obj.days)
    ? obj.days.map((d: any) => Number(d)).filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6)
    : DEFAULT_WORKING_HOURS.days;
  return {
    timezone: typeof obj.timezone === 'string' && obj.timezone.trim() ? obj.timezone.trim() : '+07:00',
    days: days.length ? days : DEFAULT_WORKING_HOURS.days,
    start: typeof obj.start === 'string' && /^\d{2}:\d{2}$/.test(obj.start) ? obj.start : '08:00',
    end: typeof obj.end === 'string' && /^\d{2}:\d{2}$/.test(obj.end) ? obj.end : '18:00',
  };
}

export function sanitizeBotConfigRow(row: any): SanitizedBotConfig {
  let keyMask = '';
  let hasAiApiKey = false;
  if (row.aiApiKeyEncrypted) {
    try {
      const plain = decryptBotSecret(row.aiApiKeyEncrypted);
      if (plain) {
        hasAiApiKey = true;
        keyMask = maskSecret(plain);
      }
    } catch {
      hasAiApiKey = true;
      keyMask = '••••';
    }
  }

  return {
    id: row.id,
    orgId: row.orgId,
    zaloAccountId: row.zaloAccountId ?? null,
    isSystemDefault: Boolean(row.isSystemDefault),
    overrideDefault: Boolean(row.overrideDefault),
    enabled: Boolean(row.enabled),
    replyMode: (row.replyMode || 'hybrid') as ReplyMode,
    aiProvider: (row.aiProvider || 'openai') as AiProviderType,
    aiBaseUrl: row.aiBaseUrl ?? null,
    hasAiApiKey,
    aiApiKeyMask: keyMask,
    aiModel: row.aiModel || 'gpt-4o-mini',
    systemPrompt: row.systemPrompt || DEFAULT_SYSTEM_PROMPT,
    maxReplyLength: Number(row.maxReplyLength ?? 500),
    maxHistoryMessages: Number(row.maxHistoryMessages ?? 10),
    temperature: Number(row.temperature ?? 0.3),
    greetingMessage: row.greetingMessage ?? '',
    offHoursMessage: row.offHoursMessage ?? '',
    staffBusyMessage: row.staffBusyMessage ?? '',
    fallbackMessage: row.fallbackMessage ?? '',
    handoffMessage: row.handoffMessage ?? '',
    workingHoursEnabled: Boolean(row.workingHoursEnabled),
    workingHoursJson: normalizeWorkingHours(row.workingHoursJson),
    staffBusyMode: Boolean(row.staffBusyMode),
    replyPrivateMessages: Boolean(row.replyPrivateMessages),
    replyGroupMessages: Boolean(row.replyGroupMessages),
    allowedGroupIds: toStringArray(row.allowedGroupIds),
    groupRequireMentionOrCommand: Boolean(row.groupRequireMentionOrCommand),
    groupTriggerKeywords: toStringArray(row.groupTriggerKeywords),
    excludedUserUids: toStringArray(row.excludedUserUids),
    excludedGroupIds: toStringArray(row.excludedGroupIds),
    useSharedKnowledge: Boolean(row.useSharedKnowledge),
    knowledgeBaseIds: toStringArray(row.knowledgeBaseIds),
    strictKnowledgeOnly: Boolean(row.strictKnowledgeOnly),
    handoffAutoPauseMinutes: Number(row.handoffAutoPauseMinutes ?? 60),
    logRetentionDays: Number(row.logRetentionDays ?? 90),
    replyCooldownSec: Number(row.replyCooldownSec ?? 3),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getOrCreateSystemDefaultConfig(orgId: string) {
  const existing = await prisma.zaloBotConfig.findFirst({
    where: { orgId, zaloAccountId: null },
  });
  if (existing) return existing;

  try {
    return await prisma.zaloBotConfig.create({
      data: {
        id: randomUUID(),
        orgId,
        zaloAccountId: null,
        isSystemDefault: true,
        overrideDefault: false,
        enabled: false,
        replyMode: 'hybrid',
        aiProvider: 'openai',
        aiModel: 'gpt-4o-mini',
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        workingHoursJson: DEFAULT_WORKING_HOURS as any,
        groupTriggerKeywords: ['/bot', '@bot'],
      },
    });
  } catch {
    const retry = await prisma.zaloBotConfig.findFirst({
      where: { orgId, zaloAccountId: null },
    });
    if (retry) return retry;
    throw new Error('Không thể khởi tạo cấu hình bot mặc định');
  }
}

export async function getOrCreateAccountBotConfig(orgId: string, zaloAccountId: string) {
  const existing = await prisma.zaloBotConfig.findFirst({
    where: { orgId, zaloAccountId },
  });
  if (existing) return existing;

  const account = await prisma.zaloAccount.findFirst({
    where: { id: zaloAccountId, orgId },
    select: { id: true },
  });
  if (!account) throw new Error('Tài khoản Zalo không tồn tại trong tổ chức');

  try {
    return await prisma.zaloBotConfig.create({
      data: {
        id: randomUUID(),
        orgId,
        zaloAccountId,
        isSystemDefault: false,
        overrideDefault: false,
        enabled: false, // Bot mặc định TẮT khi tạo cấu hình mới
        replyMode: 'hybrid',
        aiProvider: 'openai',
        aiModel: 'gpt-4o-mini',
        systemPrompt: DEFAULT_SYSTEM_PROMPT,
        workingHoursJson: DEFAULT_WORKING_HOURS as any,
        groupTriggerKeywords: ['/bot', '@bot'],
      },
    });
  } catch {
    const retry = await prisma.zaloBotConfig.findFirst({
      where: { orgId, zaloAccountId },
    });
    if (retry) return retry;
    throw new Error('Không thể khởi tạo cấu hình bot cho tài khoản');
  }
}

export async function resolveEffectiveBotConfig(
  orgId: string,
  zaloAccountId: string,
): Promise<EffectiveBotConfig> {
  const [sysDefault, acctConfig] = await Promise.all([
    getOrCreateSystemDefaultConfig(orgId),
    getOrCreateAccountBotConfig(orgId, zaloAccountId),
  ]);

  const sourceRow = acctConfig.overrideDefault ? acctConfig : sysDefault;
  const sanitized = sanitizeBotConfigRow(sourceRow);

  // Giải mã key (nếu account override nhưng chưa nhập key riêng thì fallback key hệ thống)
  let decryptedApiKey = '';
  const encryptedRaw = sourceRow.aiApiKeyEncrypted || sysDefault.aiApiKeyEncrypted;
  if (encryptedRaw) {
    try {
      decryptedApiKey = decryptBotSecret(encryptedRaw);
    } catch {
      decryptedApiKey = '';
    }
  }

  return {
    ...sanitized,
    id: acctConfig.id,
    effectiveConfigId: sourceRow.id,
    zaloAccountId,
    isSystemDefault: false,
    overrideDefault: Boolean(acctConfig.overrideDefault),
    // Trạng thái bật/tắt luôn riêng theo từng tài khoản (mặc định OFF)
    enabled: Boolean(acctConfig.enabled),
    hasAiApiKey: Boolean(decryptedApiKey),
    aiApiKeyMask: decryptedApiKey ? maskSecret(decryptedApiKey) : '',
    decryptedApiKey,
  };
}

export type BotConfigUpsertInput = Partial<{
  enabled: boolean;
  overrideDefault: boolean;
  replyMode: ReplyMode;
  aiProvider: AiProviderType;
  aiBaseUrl: string | null;
  aiApiKey: string;
  clearApiKey: boolean;
  aiModel: string;
  systemPrompt: string;
  maxReplyLength: number;
  maxHistoryMessages: number;
  temperature: number;
  greetingMessage: string;
  offHoursMessage: string;
  staffBusyMessage: string;
  fallbackMessage: string;
  handoffMessage: string;
  workingHoursEnabled: boolean;
  workingHoursJson: WorkingHoursConfig;
  staffBusyMode: boolean;
  replyPrivateMessages: boolean;
  replyGroupMessages: boolean;
  allowedGroupIds: string[];
  groupRequireMentionOrCommand: boolean;
  groupTriggerKeywords: string[];
  excludedUserUids: string[];
  excludedGroupIds: string[];
  useSharedKnowledge: boolean;
  knowledgeBaseIds: string[];
  strictKnowledgeOnly: boolean;
  handoffAutoPauseMinutes: number;
  logRetentionDays: number;
  replyCooldownSec: number;
}>;

function clampFinite(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function buildConfigPatch(input: BotConfigUpsertInput) {
  const data: Record<string, any> = {};
  if (input.enabled !== undefined) data.enabled = Boolean(input.enabled);
  if (input.overrideDefault !== undefined) data.overrideDefault = Boolean(input.overrideDefault);
  if (input.replyMode !== undefined) data.replyMode = input.replyMode;
  if (input.aiProvider !== undefined) data.aiProvider = input.aiProvider;
  if (input.aiBaseUrl !== undefined) data.aiBaseUrl = input.aiBaseUrl ? input.aiBaseUrl.trim() : null;
  if (input.clearApiKey) {
    data.aiApiKeyEncrypted = null;
  } else if (typeof input.aiApiKey === 'string' && input.aiApiKey.trim()) {
    data.aiApiKeyEncrypted = encryptBotSecret(input.aiApiKey.trim());
  }
  if (input.aiModel !== undefined) data.aiModel = String(input.aiModel).trim() || 'gpt-4o-mini';
  if (input.systemPrompt !== undefined) data.systemPrompt = String(input.systemPrompt ?? '');
  if (input.maxReplyLength !== undefined) data.maxReplyLength = clampFinite(input.maxReplyLength, 50, 4000, 500);
  if (input.maxHistoryMessages !== undefined) data.maxHistoryMessages = clampFinite(input.maxHistoryMessages, 0, 30, 10);
  if (input.temperature !== undefined) data.temperature = clampFinite(input.temperature, 0, 1.5, 0.3);
  if (input.greetingMessage !== undefined) data.greetingMessage = String(input.greetingMessage ?? '');
  if (input.offHoursMessage !== undefined) data.offHoursMessage = String(input.offHoursMessage ?? '');
  if (input.staffBusyMessage !== undefined) data.staffBusyMessage = String(input.staffBusyMessage ?? '');
  if (input.fallbackMessage !== undefined) data.fallbackMessage = String(input.fallbackMessage ?? '');
  if (input.handoffMessage !== undefined) data.handoffMessage = String(input.handoffMessage ?? '');
  if (input.workingHoursEnabled !== undefined) data.workingHoursEnabled = Boolean(input.workingHoursEnabled);
  if (input.workingHoursJson !== undefined) data.workingHoursJson = normalizeWorkingHours(input.workingHoursJson);
  if (input.staffBusyMode !== undefined) data.staffBusyMode = Boolean(input.staffBusyMode);
  if (input.replyPrivateMessages !== undefined) data.replyPrivateMessages = Boolean(input.replyPrivateMessages);
  if (input.replyGroupMessages !== undefined) data.replyGroupMessages = Boolean(input.replyGroupMessages);
  if (input.allowedGroupIds !== undefined) data.allowedGroupIds = toStringArray(input.allowedGroupIds);
  if (input.groupRequireMentionOrCommand !== undefined) data.groupRequireMentionOrCommand = Boolean(input.groupRequireMentionOrCommand);
  if (input.groupTriggerKeywords !== undefined) data.groupTriggerKeywords = toStringArray(input.groupTriggerKeywords);
  if (input.excludedUserUids !== undefined) data.excludedUserUids = toStringArray(input.excludedUserUids);
  if (input.excludedGroupIds !== undefined) data.excludedGroupIds = toStringArray(input.excludedGroupIds);
  if (input.useSharedKnowledge !== undefined) data.useSharedKnowledge = Boolean(input.useSharedKnowledge);
  if (input.knowledgeBaseIds !== undefined) data.knowledgeBaseIds = toStringArray(input.knowledgeBaseIds);
  if (input.strictKnowledgeOnly !== undefined) data.strictKnowledgeOnly = Boolean(input.strictKnowledgeOnly);
  if (input.handoffAutoPauseMinutes !== undefined) data.handoffAutoPauseMinutes = clampFinite(input.handoffAutoPauseMinutes, 0, 10080, 60);
  if (input.logRetentionDays !== undefined) data.logRetentionDays = clampFinite(input.logRetentionDays, 1, 3650, 90);
  if (input.replyCooldownSec !== undefined) data.replyCooldownSec = clampFinite(input.replyCooldownSec, 0, 300, 3);
  return data;
}

export async function upsertBotConfig(
  orgId: string,
  zaloAccountId: string | null,
  input: BotConfigUpsertInput,
): Promise<SanitizedBotConfig> {
  const row = zaloAccountId
    ? await getOrCreateAccountBotConfig(orgId, zaloAccountId)
    : await getOrCreateSystemDefaultConfig(orgId);

  const patch = buildConfigPatch(input);
  if (!zaloAccountId) {
    // Cấu hình mặc định toàn hệ thống giữ isSystemDefault = true
    patch.isSystemDefault = true;
    patch.overrideDefault = false;
  }

  const updated = await prisma.zaloBotConfig.update({
    where: { id: row.id },
    data: patch,
  });
  return sanitizeBotConfigRow(updated);
}

export async function toggleBotAccount(orgId: string, zaloAccountId: string, enabled: boolean) {
  const row = await getOrCreateAccountBotConfig(orgId, zaloAccountId);
  const updated = await prisma.zaloBotConfig.update({
    where: { id: row.id },
    data: { enabled: Boolean(enabled) },
  });
  return sanitizeBotConfigRow(updated);
}

export async function toggleAllBots(orgId: string, enabled: boolean, allowedAccountIds?: string[]) {
  const accounts = await prisma.zaloAccount.findMany({
    where: {
      orgId,
      archivedAt: null,
      ...(allowedAccountIds ? { id: { in: allowedAccountIds } } : {}),
    },
    select: { id: true },
  });

  await Promise.all(accounts.map((a) => getOrCreateAccountBotConfig(orgId, a.id)));
  const res = await prisma.zaloBotConfig.updateMany({
    where: {
      orgId,
      zaloAccountId: { in: accounts.map((a) => a.id) },
    },
    data: { enabled: Boolean(enabled) },
  });

  return { updatedCount: res.count, enabled: Boolean(enabled) };
}

export async function bulkApplyBotConfig(
  orgId: string,
  accountIds: string[],
  input: BotConfigUpsertInput,
) {
  const cleanIds = [...new Set(accountIds.map(String).filter(Boolean))];
  if (!cleanIds.length) return { updatedCount: 0, configs: [] };

  const validAccounts = await prisma.zaloAccount.findMany({
    where: { orgId, archivedAt: null, id: { in: cleanIds } },
    select: { id: true },
  });

  const sysDefault = await getOrCreateSystemDefaultConfig(orgId);
  const patch = buildConfigPatch(input);
  const results: SanitizedBotConfig[] = [];
  for (const acc of validAccounts) {
    const row = await getOrCreateAccountBotConfig(orgId, acc.id);
    const dataToApply: Record<string, any> = { ...patch };
    // Khi lần đầu chuyển từ mặc định sang ghi đè qua cấu hình hàng loạt, kế thừa các mẫu câu hệ thống nếu chưa nhập
    if (patch.overrideDefault === true && !row.overrideDefault) {
      if (input.greetingMessage === undefined && !row.greetingMessage) dataToApply.greetingMessage = sysDefault.greetingMessage;
      if (input.offHoursMessage === undefined && !row.offHoursMessage) dataToApply.offHoursMessage = sysDefault.offHoursMessage;
      if (input.staffBusyMessage === undefined && !row.staffBusyMessage) dataToApply.staffBusyMessage = sysDefault.staffBusyMessage;
      if (input.fallbackMessage === undefined && !row.fallbackMessage) dataToApply.fallbackMessage = sysDefault.fallbackMessage;
      if (input.handoffMessage === undefined && !row.handoffMessage) dataToApply.handoffMessage = sysDefault.handoffMessage;
    }
    const updated = await prisma.zaloBotConfig.update({
      where: { id: row.id },
      data: dataToApply,
    });
    results.push(sanitizeBotConfigRow(updated));
  }
  return { updatedCount: results.length, configs: results };
}

export async function listBotsWithAccounts(orgId: string, allowedAccountIds?: string[]) {
  const [sysDefault, accounts] = await Promise.all([
    getOrCreateSystemDefaultConfig(orgId),
    prisma.zaloAccount.findMany({
      where: {
        orgId,
        archivedAt: null,
        ...(allowedAccountIds ? { id: { in: allowedAccountIds } } : {}),
      },
      select: {
        id: true,
        zaloUid: true,
        displayName: true,
        avatarUrl: true,
        phone: true,
        status: true,
        lastConnectedAt: true,
        botConfig: true,
      },
      orderBy: [{ displayName: 'asc' }, { createdAt: 'asc' }],
    }),
  ]);

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [todayLogs, humanCounts] = await Promise.all([
    prisma.zaloBotActivityLog.groupBy({
      by: ['zaloAccountId', 'status'],
      where: { orgId, isSimulation: false, createdAt: { gte: startOfDay } },
      _count: { _all: true },
    }),
    prisma.zaloBotConversationState.groupBy({
      by: ['zaloAccountId'],
      where: { orgId, needsHuman: true },
      _count: { _all: true },
    }),
  ]);

  const statsMap = new Map<string, { success: number; failed: number; handoff: number; total: number }>();
  for (const row of todayLogs) {
    const entry = statsMap.get(row.zaloAccountId) ?? { success: 0, failed: 0, handoff: 0, total: 0 };
    const cnt = row._count._all;
    entry.total += cnt;
    if (row.status === 'SUCCESS') entry.success += cnt;
    else if (row.status === 'FAILED') entry.failed += cnt;
    else if (row.status === 'HANDOFF') entry.handoff += cnt;
    statsMap.set(row.zaloAccountId, entry);
  }
  const humanMap = new Map(humanCounts.map((r) => [r.zaloAccountId, r._count._all]));

  const missingAccounts = accounts.filter((acc) => !acc.botConfig);
  const ensuredConfigsMap = new Map<string, any>();
  if (missingAccounts.length > 0) {
    const ensured = await Promise.all(
      missingAccounts.map((acc) => getOrCreateAccountBotConfig(orgId, acc.id)),
    );
    missingAccounts.forEach((acc, idx) => {
      ensuredConfigsMap.set(acc.id, ensured[idx]);
    });
  }

  const sysSanitized = sanitizeBotConfigRow(sysDefault);
  const items = accounts.map((acc) => {
    const poolInst = zaloPool.getInstance(acc.id);
    const liveStatus = poolInst?.api ? 'connected' : acc.status;
    const rawBotCfg = acc.botConfig ?? ensuredConfigsMap.get(acc.id);
    const cfg = rawBotCfg ? sanitizeBotConfigRow(rawBotCfg) : null;
    const effectiveMode = cfg?.overrideDefault ? cfg.replyMode : sysSanitized.replyMode;
    const effectiveProvider = cfg?.overrideDefault ? cfg.aiProvider : sysSanitized.aiProvider;
    const effectiveModel = cfg?.overrideDefault ? cfg.aiModel : sysSanitized.aiModel;
    const stats = statsMap.get(acc.id) ?? { success: 0, failed: 0, handoff: 0, total: 0 };

    return {
      accountId: acc.id,
      zaloUid: acc.zaloUid,
      displayName: acc.displayName || acc.phone || acc.zaloUid || 'Nick Zalo',
      avatarUrl: acc.avatarUrl,
      phone: acc.phone,
      connectionStatus: acc.status,
      liveStatus,
      lastConnectedAt: acc.lastConnectedAt,
      botConfigId: cfg?.id ?? null,
      enabled: cfg?.enabled ?? false,
      overrideDefault: cfg?.overrideDefault ?? false,
      effectiveMode,
      effectiveProvider,
      effectiveModel,
      replyPrivateMessages: cfg?.overrideDefault ? cfg.replyPrivateMessages : sysSanitized.replyPrivateMessages,
      replyGroupMessages: cfg?.overrideDefault ? cfg.replyGroupMessages : sysSanitized.replyGroupMessages,
      todayTotal: stats.total,
      todaySuccess: stats.success,
      todayFailed: stats.failed,
      todayHandoff: stats.handoff,
      needsHumanCount: humanMap.get(acc.id) ?? 0,
    };
  });

  return {
    systemDefault: sysSanitized,
    bots: items,
  };
}
