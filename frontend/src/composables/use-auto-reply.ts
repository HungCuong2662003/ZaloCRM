// SPDX-License-Identifier: AGPL-3.0-or-later
import { ref } from 'vue';
import { api } from '@/api/index';

export interface BotAccountRow {
  accountId: string;
  zaloUid: string | null;
  displayName: string;
  avatarUrl: string | null;
  phone: string | null;
  connectionStatus: string;
  liveStatus: string;
  lastConnectedAt: string | null;
  botConfigId: string | null;
  enabled: boolean;
  overrideDefault: boolean;
  effectiveMode: string;
  effectiveProvider: string;
  effectiveModel: string;
  replyPrivateMessages: boolean;
  replyGroupMessages: boolean;
  todayTotal: number;
  todaySuccess: number;
  todayFailed: number;
  todayHandoff: number;
  needsHumanCount: number;
}

export interface WorkingHoursConfig {
  timezone: string;
  days: number[];
  start: string;
  end: string;
}

export interface BotConfigDto {
  id: string;
  orgId: string;
  zaloAccountId: string | null;
  isSystemDefault: boolean;
  overrideDefault: boolean;
  enabled: boolean;
  replyMode: 'keyword' | 'ai' | 'hybrid' | 'default';
  aiProvider: 'openai' | 'gemini' | 'openai_compat';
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
}

const BASE = '/auto-reply';

function cleanParams(obj: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === '' || v === null || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export function useAutoReply() {
  const bots = ref<BotAccountRow[]>([]);
  const systemDefault = ref<BotConfigDto | null>(null);
  const availableGroups = ref<Array<{ groupId: string; name: string; totalMembers: number }>>([]);
  const keywordRules = ref<any[]>([]);
  const knowledgeBases = ref<any[]>([]);
  const knowledgeItems = ref<any[]>([]);
  const inboxItems = ref<any[]>([]);
  const inboxTotal = ref(0);
  const activeConversation = ref<any | null>(null);
  const activeMessages = ref<any[]>([]);
  const logs = ref<any[]>([]);
  const logsTotal = ref(0);
  const stats = ref<any>({
    summary: {
      totalAccounts: 0,
      activeBots: 0,
      totalInbound: 0,
      totalReplied: 0,
      totalUnreplied: 0,
      totalFailed: 0,
      totalSkipped: 0,
      totalHandoff: 0,
      needsHumanCount: 0,
      totalTokens: 0,
      totalCostUsd: 0,
    },
    byAccount: [],
    byDay: [],
  });

  const loadingBots = ref(false);
  const loadingConfig = ref(false);
  const loadingKeywords = ref(false);
  const loadingKnowledge = ref(false);
  const loadingInbox = ref(false);
  const loadingMessages = ref(false);
  const loadingLogs = ref(false);
  const loadingStats = ref(false);
  const actionLoading = ref(false);

  async function fetchBots() {
    loadingBots.value = true;
    try {
      const res = await api.get(`${BASE}/bots`);
      bots.value = res.data?.bots ?? [];
      systemDefault.value = res.data?.systemDefault ?? null;
    } finally {
      loadingBots.value = false;
    }
  }

  async function fetchAvailableGroups() {
    const res = await api.get(`${BASE}/groups`);
    availableGroups.value = res.data?.items ?? [];
  }

  async function toggleBotAccount(accountId: string, enabled: boolean) {
    actionLoading.value = true;
    try {
      const res = await api.patch(`${BASE}/bots/${accountId}/toggle`, { enabled });
      await fetchBots();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function toggleAllBots(enabled: boolean) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/bots/toggle-all`, { enabled });
      await fetchBots();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function bulkApplyConfig(accountIds: string[], patch: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/bots/bulk-config`, { accountIds, patch });
      await fetchBots();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchDefaultConfig(): Promise<BotConfigDto> {
    loadingConfig.value = true;
    try {
      const res = await api.get(`${BASE}/configs/default`);
      systemDefault.value = res.data;
      return res.data;
    } finally {
      loadingConfig.value = false;
    }
  }

  async function saveDefaultConfig(patch: Record<string, any>): Promise<BotConfigDto> {
    actionLoading.value = true;
    try {
      const res = await api.put(`${BASE}/configs/default`, patch);
      systemDefault.value = res.data;
      await fetchBots();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchAccountConfig(accountId: string): Promise<{ raw: BotConfigDto; effective: BotConfigDto }> {
    loadingConfig.value = true;
    try {
      const res = await api.get(`${BASE}/configs/${accountId}`);
      return res.data;
    } finally {
      loadingConfig.value = false;
    }
  }

  async function saveAccountConfig(accountId: string, patch: Record<string, any>): Promise<BotConfigDto> {
    actionLoading.value = true;
    try {
      const res = await api.put(`${BASE}/configs/${accountId}`, patch);
      await fetchBots();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function testAiConnection(payload: {
    accountId?: string | null;
    provider: string;
    baseUrl?: string | null;
    apiKey?: string;
    model: string;
  }) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/configs/test-ai`, payload);
      return res.data as { ok: boolean; latencyMs: number; replyPreview?: string; error?: string; model: string; provider: string };
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchKeywordRules(filters: { botConfigId?: string; q?: string } = {}) {
    loadingKeywords.value = true;
    try {
      const res = await api.get(`${BASE}/keywords`, { params: cleanParams(filters) });
      keywordRules.value = res.data?.items ?? [];
    } finally {
      loadingKeywords.value = false;
    }
  }

  async function createKeywordRule(payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/keywords`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function updateKeywordRule(id: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.put(`${BASE}/keywords/${id}`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function deleteKeywordRule(id: string) {
    actionLoading.value = true;
    try {
      await api.delete(`${BASE}/keywords/${id}`);
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchKnowledgeBases(filters: { botConfigId?: string; isShared?: string } = {}) {
    loadingKnowledge.value = true;
    try {
      const res = await api.get(`${BASE}/knowledge-bases`, { params: cleanParams(filters) });
      knowledgeBases.value = res.data?.items ?? [];
    } finally {
      loadingKnowledge.value = false;
    }
  }

  async function createKnowledgeBase(payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/knowledge-bases`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function updateKnowledgeBase(id: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.put(`${BASE}/knowledge-bases/${id}`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function deleteKnowledgeBase(id: string) {
    actionLoading.value = true;
    try {
      await api.delete(`${BASE}/knowledge-bases/${id}`);
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchKnowledgeItems(kbId: string, filters: { q?: string; category?: string } = {}) {
    loadingKnowledge.value = true;
    try {
      const res = await api.get(`${BASE}/knowledge-bases/${kbId}/items`, { params: cleanParams(filters) });
      knowledgeItems.value = res.data?.items ?? [];
    } finally {
      loadingKnowledge.value = false;
    }
  }

  async function createKnowledgeItem(kbId: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/knowledge-bases/${kbId}/items`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function updateKnowledgeItem(kbId: string, itemId: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.put(`${BASE}/knowledge-bases/${kbId}/items/${itemId}`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function deleteKnowledgeItem(kbId: string, itemId: string) {
    actionLoading.value = true;
    try {
      await api.delete(`${BASE}/knowledge-bases/${kbId}/items/${itemId}`);
    } finally {
      actionLoading.value = false;
    }
  }

  async function importKnowledgeFile(kbId: string, file: File, category: string) {
    actionLoading.value = true;
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api.post(`${BASE}/knowledge-bases/${kbId}/import`, form, {
        params: { category },
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return res.data as { imported: number; skipped: number };
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchInbox(filters: Record<string, any> = {}) {
    loadingInbox.value = true;
    try {
      const res = await api.get(`${BASE}/inbox`, { params: cleanParams(filters) });
      inboxItems.value = res.data?.items ?? [];
      inboxTotal.value = res.data?.total ?? 0;
    } finally {
      loadingInbox.value = false;
    }
  }

  async function fetchConversationMessages(conversationId: string) {
    loadingMessages.value = true;
    try {
      const res = await api.get(`${BASE}/inbox/${conversationId}/messages`);
      activeConversation.value = res.data?.conversation ?? null;
      activeMessages.value = res.data?.messages ?? [];
    } finally {
      loadingMessages.value = false;
    }
  }

  async function sendManualInboxReply(conversationId: string, content: string) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/inbox/${conversationId}/reply`, { content });
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function updateConversationBotState(
    conversationId: string,
    payload: { botEnabled?: boolean; resumeBot?: boolean; needsHuman?: boolean },
  ) {
    actionLoading.value = true;
    try {
      const res = await api.patch(`${BASE}/inbox/${conversationId}/bot-state`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function simulateBotChat(payload: {
    accountId?: string | null;
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    isFirstInbound?: boolean;
    threadType?: 'user' | 'group';
  }) {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/simulate`, payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchLogs(filters: Record<string, any> = {}) {
    loadingLogs.value = true;
    try {
      const res = await api.get(`${BASE}/logs`, { params: cleanParams(filters) });
      logs.value = res.data?.items ?? [];
      logsTotal.value = res.data?.total ?? 0;
    } finally {
      loadingLogs.value = false;
    }
  }

  async function exportLogsExcel(filters: Record<string, any> = {}) {
    const res = await api.get(`${BASE}/logs/export`, {
      params: cleanParams(filters),
      responseType: 'blob',
    });
    const url = URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `zalo-bot-logs-${new Date().toISOString().slice(0, 10)}.xlsx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function cleanupExpiredLogs() {
    actionLoading.value = true;
    try {
      const res = await api.post(`${BASE}/logs/cleanup`);
      return res.data as { deleted: number };
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchStats(filters: { accountId?: string; fromDate?: string; toDate?: string } = {}) {
    loadingStats.value = true;
    try {
      const res = await api.get(`${BASE}/stats`, { params: cleanParams(filters) });
      stats.value = res.data;
    } finally {
      loadingStats.value = false;
    }
  }

  return {
    bots,
    systemDefault,
    availableGroups,
    keywordRules,
    knowledgeBases,
    knowledgeItems,
    inboxItems,
    inboxTotal,
    activeConversation,
    activeMessages,
    logs,
    logsTotal,
    stats,
    loadingBots,
    loadingConfig,
    loadingKeywords,
    loadingKnowledge,
    loadingInbox,
    loadingMessages,
    loadingLogs,
    loadingStats,
    actionLoading,
    fetchBots,
    fetchAvailableGroups,
    toggleBotAccount,
    toggleAllBots,
    bulkApplyConfig,
    fetchDefaultConfig,
    saveDefaultConfig,
    fetchAccountConfig,
    saveAccountConfig,
    testAiConnection,
    fetchKeywordRules,
    createKeywordRule,
    updateKeywordRule,
    deleteKeywordRule,
    fetchKnowledgeBases,
    createKnowledgeBase,
    updateKnowledgeBase,
    deleteKnowledgeBase,
    fetchKnowledgeItems,
    createKnowledgeItem,
    updateKnowledgeItem,
    deleteKnowledgeItem,
    importKnowledgeFile,
    fetchInbox,
    fetchConversationMessages,
    sendManualInboxReply,
    updateConversationBotState,
    simulateBotChat,
    fetchLogs,
    exportLogsExcel,
    cleanupExpiredLogs,
    fetchStats,
  };
}
