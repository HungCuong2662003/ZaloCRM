<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="ar-page d-flex flex-column">
    <div class="mkt-top">
      <div>
        <div class="ar-breadcrumb">Marketing / Zalo Auto Reply Bot</div>
        <h1 class="mtt">Zalo Auto Reply Bot</h1>
        <div class="mts">
          Bot trả lời tự động đa tài khoản theo từ khóa, AI, kho kiến thức dùng chung/riêng &amp; Inbox tập trung chuyển tiếp nhân viên.
        </div>
      </div>
      <div class="d-flex align-center gap-2 flex-wrap">
        <v-btn
          :color="showGuide ? 'primary' : undefined"
          :variant="showGuide ? 'tonal' : 'outlined'"
          prepend-icon="mdi-help-circle-outline"
          @click="toggleGuide"
        >
          Hướng dẫn dùng
        </v-btn>
        <v-btn
          color="primary"
          variant="tonal"
          prepend-icon="mdi-chat-processing-outline"
          @click="openTestChat('')"
        >
          Chat thử Bot
        </v-btn>
        <v-btn
          variant="outlined"
          prepend-icon="mdi-refresh"
          :loading="loadingBots"
          @click="reloadCurrentTab"
        >
          Làm mới
        </v-btn>
      </div>
    </div>

    <div v-if="showGuide" class="px-6 pt-3">
      <v-card variant="outlined" class="pa-4 guide-card">
        <div class="d-flex align-center justify-space-between gap-2 mb-3 flex-wrap">
          <div class="d-flex align-center gap-2">
            <v-icon color="primary" size="20">mdi-compass-outline</v-icon>
            <span class="text-subtitle-2 font-weight-bold">Hướng dẫn thiết lập Zalo Auto Reply Bot (4 bước đơn giản)</span>
          </div>
          <v-btn size="x-small" variant="text" prepend-icon="mdi-close" @click="toggleGuide">
            Ẩn hướng dẫn
          </v-btn>
        </div>
        <div class="guide-steps-grid">
          <div class="guide-step">
            <div class="guide-step-num">Bước 1 · Tạo câu trả lời</div>
            <div class="guide-step-desc">Thêm <b>Quy tắc từ khóa</b> (không cần AI) hoặc nạp FAQ/bảng giá vào <b>Kho kiến thức</b>.</div>
            <div class="d-flex gap-2 mt-2 flex-wrap">
              <v-btn size="x-small" color="primary" variant="tonal" @click="switchTab('keywords')">3. Quy tắc từ khóa</v-btn>
              <v-btn size="x-small" variant="outlined" @click="switchTab('knowledge')">4. Kho kiến thức</v-btn>
            </div>
          </div>
          <div class="guide-step">
            <div class="guide-step-num">Bước 2 · Chọn chế độ Bot</div>
            <div class="guide-step-desc">Chọn <b>Chỉ theo từ khóa</b> (chạy ngay) hoặc <b>Kết hợp AI</b> (nhập API Key OpenAI/Gemini) rồi bấm Lưu.</div>
            <div class="d-flex gap-2 mt-2">
              <v-btn size="x-small" color="primary" variant="tonal" @click="switchTab('config')">2. Cấu hình Bot</v-btn>
            </div>
          </div>
          <div class="guide-step">
            <div class="guide-step-num">Bước 3 · Chat thử trước</div>
            <div class="guide-step-desc">Nhắn thử để kiểm tra Bot khớp từ khóa, tra kho kiến thức hoặc chuyển nhân viên trước khi bật thật.</div>
            <div class="d-flex gap-2 mt-2">
              <v-btn size="x-small" color="primary" variant="tonal" @click="openTestChat('')">Mở Chat thử</v-btn>
            </div>
          </div>
          <div class="guide-step">
            <div class="guide-step-num">Bước 4 · Bật Bot &amp; Theo dõi</div>
            <div class="guide-step-desc">Gạt bật Bot cho từng nick ở Danh sách Bot; khi nhân viên vào nhắn tay, Bot tự tạm dừng ở Inbox.</div>
            <div class="d-flex gap-2 mt-2 flex-wrap">
              <v-btn size="x-small" color="success" variant="tonal" @click="switchTab('bots')">1. Danh sách Bot</v-btn>
              <v-btn size="x-small" variant="outlined" @click="switchTab('inbox')">5. Inbox tập trung</v-btn>
            </div>
          </div>
        </div>
      </v-card>
    </div>

    <div class="ar-tabs-bar px-6 pt-3">
      <v-tabs v-model="activeTab" color="primary" density="comfortable" show-arrows @update:model-value="onTabChange">
        <v-tab value="bots" prepend-icon="mdi-robot-outline">1. Danh sách Bot</v-tab>
        <v-tab value="config" prepend-icon="mdi-cog-outline">2. Cấu hình Bot</v-tab>
        <v-tab value="keywords" prepend-icon="mdi-tag-text-outline">3. Quy tắc từ khóa</v-tab>
        <v-tab value="knowledge" prepend-icon="mdi-book-open-variant-outline">4. Kho kiến thức</v-tab>
        <v-tab value="inbox" prepend-icon="mdi-inbox-multiple-outline">5. Inbox tập trung</v-tab>
        <v-tab value="logs" prepend-icon="mdi-history">6. Nhật ký</v-tab>
        <v-tab value="stats" prepend-icon="mdi-chart-box-outline">7. Thống kê</v-tab>
      </v-tabs>
    </div>

    <div class="mkt-body">
      <AutoReplyBotsTab
        v-if="activeTab === 'bots'"
        :bots="bots"
        :loading="loadingBots"
        :action-loading="actionLoading"
        @reload="fetchBots"
        @toggle-one="handleToggleOne"
        @toggle-all="handleToggleAll"
        @bulk-apply="handleBulkApply"
        @configure="handleConfigureAccount"
        @test-chat="openTestChat"
      />

      <AutoReplyConfigTab
        v-else-if="activeTab === 'config'"
        :target-account-id="configTargetAccountId"
        :bots="bots"
        :config="editingConfig"
        :groups="availableGroups"
        :knowledge-bases="knowledgeBases"
        :loading="loadingConfig"
        :action-loading="actionLoading"
        :on-test-ai="testAiConnection"
        @select-target="loadTargetConfig"
        @save="handleSaveConfig"
      />

      <AutoReplyKeywordsTab
        v-else-if="activeTab === 'keywords'"
        :rules="keywordRules"
        :bots="bots"
        :loading="loadingKeywords"
        :action-loading="actionLoading"
        @reload="(f) => fetchKeywordRules(f)"
        @save="handleSaveKeyword"
        @toggle="handleToggleKeyword"
        @remove="handleDeleteKeyword"
      />

      <AutoReplyKnowledgeTab
        v-else-if="activeTab === 'knowledge'"
        :knowledge-bases="knowledgeBases"
        :knowledge-items="knowledgeItems"
        :bots="bots"
        :loading="loadingKnowledge"
        :action-loading="actionLoading"
        @select-kb="handleSelectKb"
        @save-kb="handleSaveKb"
        @delete-kb="handleDeleteKb"
        @save-item="handleSaveKbItem"
        @delete-item="handleDeleteKbItem"
        @import-file="handleImportKbFile"
      />

      <AutoReplyInboxTab
        v-else-if="activeTab === 'inbox'"
        :items="inboxItems"
        :total="inboxTotal"
        :page="lastInboxFilter.page || 1"
        :limit="lastInboxFilter.limit || 25"
        :bots="bots"
        :active-conversation="activeConversation"
        :messages="activeMessages"
        :loading="loadingInbox"
        :loading-messages="loadingMessages"
        :action-loading="actionLoading"
        :on-send-reply="handleSendInboxReply"
        @reload="handleReloadInbox"
        @select-conversation="fetchConversationMessages"
        @update-bot-state="handleUpdateConvBotState"
      />

      <AutoReplyLogsTab
        v-else-if="activeTab === 'logs'"
        :items="logs"
        :total="logsTotal"
        :page="lastLogsFilter.page || 1"
        :limit="lastLogsFilter.limit || 25"
        :bots="bots"
        :loading="loadingLogs"
        :action-loading="actionLoading"
        @reload="handleReloadLogs"
        @export="exportLogsExcel"
        @cleanup="handleCleanupLogs"
      />

      <AutoReplyStatsTab
        v-else-if="activeTab === 'stats'"
        :stats="stats"
        :bots="bots"
        :loading="loadingStats"
        @reload="(f) => fetchStats(f)"
      />
    </div>

    <AutoReplyTestChatDialog
      v-model="testChatDialog.show"
      :bots="bots"
      :initial-account-id="testChatDialog.accountId"
      :on-simulate="simulateBotChat"
    />

    <v-snackbar v-model="snack.show" :color="snack.color" timeout="3500" location="bottom end">
      {{ snack.message }}
    </v-snackbar>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import { useAutoReply, type BotConfigDto } from '@/composables/use-auto-reply';
import AutoReplyBotsTab from '@/components/auto-reply/AutoReplyBotsTab.vue';
import AutoReplyConfigTab from '@/components/auto-reply/AutoReplyConfigTab.vue';
import AutoReplyKeywordsTab from '@/components/auto-reply/AutoReplyKeywordsTab.vue';
import AutoReplyKnowledgeTab from '@/components/auto-reply/AutoReplyKnowledgeTab.vue';
import AutoReplyInboxTab from '@/components/auto-reply/AutoReplyInboxTab.vue';
import AutoReplyLogsTab from '@/components/auto-reply/AutoReplyLogsTab.vue';
import AutoReplyStatsTab from '@/components/auto-reply/AutoReplyStatsTab.vue';
import AutoReplyTestChatDialog from '@/components/auto-reply/AutoReplyTestChatDialog.vue';

const {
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
} = useAutoReply();

type TabKey = 'bots' | 'config' | 'keywords' | 'knowledge' | 'inbox' | 'logs' | 'stats';
const activeTab = ref<TabKey>('bots');
const GUIDE_KEY = 'zalo-crm.auto-reply.hide-guide';
function readInitialShowGuide(): boolean {
  try {
    return localStorage.getItem(GUIDE_KEY) !== '1';
  } catch {
    return true;
  }
}
const showGuide = ref(readInitialShowGuide());

function toggleGuide() {
  showGuide.value = !showGuide.value;
  try {
    localStorage.setItem(GUIDE_KEY, showGuide.value ? '0' : '1');
  } catch {
    // ignore storage quota errors
  }
}

async function switchTab(tab: TabKey) {
  activeTab.value = tab;
  await onTabChange(tab);
}

const configTargetAccountId = ref<string>('__default__');
const editingConfig = ref<BotConfigDto | null>(null);
const lastInboxFilter = ref<Record<string, any>>({ page: 1, limit: 25 });
const lastLogsFilter = ref<Record<string, any>>({ page: 1, limit: 25 });
const testChatDialog = reactive({ show: false, accountId: '' });
const snack = reactive({ show: false, message: '', color: 'success' });

function notify(message: string, color = 'success') {
  snack.message = message;
  snack.color = color;
  snack.show = true;
}

async function loadTargetConfig(targetId: string) {
  configTargetAccountId.value = targetId;
  if (targetId === '__default__') {
    editingConfig.value = await fetchDefaultConfig();
  } else {
    const res = await fetchAccountConfig(targetId);
    editingConfig.value = res.raw;
  }
}

async function onTabChange(tab: unknown) {
  if (tab === 'bots') await fetchBots();
  else if (tab === 'config') {
    await Promise.all([
      loadTargetConfig(configTargetAccountId.value),
      fetchAvailableGroups(),
      fetchKnowledgeBases(),
    ]);
  } else if (tab === 'keywords') await fetchKeywordRules();
  else if (tab === 'knowledge') await fetchKnowledgeBases();
  else if (tab === 'inbox') await fetchInbox(lastInboxFilter.value);
  else if (tab === 'logs') await fetchLogs(lastLogsFilter.value);
  else if (tab === 'stats') await fetchStats();
}

async function reloadCurrentTab() {
  await onTabChange(activeTab.value);
}

function openTestChat(accountId = '') {
  testChatDialog.accountId = accountId;
  testChatDialog.show = true;
}

async function handleToggleOne(payload: { accountId: string; enabled: boolean }) {
  try {
    await toggleBotAccount(payload.accountId, payload.enabled);
    notify(payload.enabled ? 'Đã bật Bot cho tài khoản' : 'Đã tắt Bot cho tài khoản');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Thao tác thất bại', 'error');
  }
}

async function handleToggleAll(enabled: boolean) {
  try {
    const res = await toggleAllBots(enabled);
    notify(`${enabled ? 'Đã bật' : 'Đã tắt'} ${res.updatedCount} bot tài khoản`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Thao tác thất bại', 'error');
  }
}

async function handleBulkApply(payload: { accountIds: string[]; patch: Record<string, any> }) {
  try {
    const res = await bulkApplyConfig(payload.accountIds, payload.patch);
    notify(`Đã áp dụng cấu hình chung cho ${res.updatedCount} tài khoản`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Cấu hình hàng loạt thất bại', 'error');
  }
}

async function handleConfigureAccount(accountId: string) {
  activeTab.value = 'config';
  await Promise.all([loadTargetConfig(accountId), fetchAvailableGroups(), fetchKnowledgeBases()]);
}

async function handleSaveConfig(payload: { targetAccountId: string; patch: Record<string, any> }) {
  try {
    if (payload.targetAccountId === '__default__') {
      editingConfig.value = await saveDefaultConfig(payload.patch);
    } else {
      editingConfig.value = await saveAccountConfig(payload.targetAccountId, payload.patch);
    }
    notify('Đã lưu cấu hình Auto Reply Bot');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Lưu cấu hình thất bại', 'error');
  }
}

async function handleSaveKeyword(payload: { id?: string; data: Record<string, any> }) {
  try {
    if (payload.id) await updateKeywordRule(payload.id, payload.data);
    else await createKeywordRule(payload.data);
    await fetchKeywordRules();
    notify('Đã lưu quy tắc từ khóa');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Lưu quy tắc thất bại', 'error');
  }
}

async function handleToggleKeyword(payload: { id: string; enabled: boolean }) {
  try {
    await updateKeywordRule(payload.id, { enabled: payload.enabled });
    await fetchKeywordRules();
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Cập nhật thất bại', 'error');
  }
}

async function handleDeleteKeyword(id: string) {
  try {
    await deleteKeywordRule(id);
    await fetchKeywordRules();
    notify('Đã xóa quy tắc từ khóa');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Xóa thất bại', 'error');
  }
}

async function handleSelectKb(payload: { kbId: string; filters?: { q?: string; category?: string } }) {
  await fetchKnowledgeItems(payload.kbId, payload.filters ?? {});
}

async function handleSaveKb(payload: { id?: string; data: Record<string, any> }) {
  try {
    const saved = payload.id
      ? await updateKnowledgeBase(payload.id, payload.data)
      : await createKnowledgeBase(payload.data);
    await fetchKnowledgeBases();
    if (saved?.id) {
      await fetchKnowledgeItems(saved.id);
    }
    notify('Đã lưu bộ kiến thức');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Lưu bộ kiến thức thất bại', 'error');
  }
}

async function handleDeleteKb(id: string) {
  try {
    await deleteKnowledgeBase(id);
    knowledgeItems.value = [];
    await fetchKnowledgeBases();
    notify('Đã xóa bộ kiến thức');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Xóa thất bại', 'error');
  }
}

async function handleSaveKbItem(payload: { kbId: string; itemId?: string; data: Record<string, any> }) {
  try {
    if (payload.itemId) await updateKnowledgeItem(payload.kbId, payload.itemId, payload.data);
    else await createKnowledgeItem(payload.kbId, payload.data);
    await Promise.all([fetchKnowledgeItems(payload.kbId), fetchKnowledgeBases()]);
    notify('Đã lưu mục kiến thức');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Lưu mục kiến thức thất bại', 'error');
  }
}

async function handleDeleteKbItem(payload: { kbId: string; itemId: string }) {
  try {
    await deleteKnowledgeItem(payload.kbId, payload.itemId);
    await Promise.all([fetchKnowledgeItems(payload.kbId), fetchKnowledgeBases()]);
    notify('Đã xóa mục kiến thức');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Xóa mục thất bại', 'error');
  }
}

async function handleImportKbFile(payload: { kbId: string; file: File; category: string }) {
  try {
    const res = await importKnowledgeFile(payload.kbId, payload.file, payload.category);
    await Promise.all([fetchKnowledgeItems(payload.kbId), fetchKnowledgeBases()]);
    notify(`Đã import ${res.imported} mục kiến thức (bỏ qua ${res.skipped})`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Import kiến thức thất bại', 'error');
  }
}

async function handleReloadInbox(filters: Record<string, any>) {
  lastInboxFilter.value = filters;
  await fetchInbox(filters);
}

async function handleSendInboxReply(payload: { conversationId: string; content: string }): Promise<boolean> {
  try {
    await sendManualInboxReply(payload.conversationId, payload.content);
    await Promise.all([fetchConversationMessages(payload.conversationId), fetchInbox(lastInboxFilter.value)]);
    notify('Đã gửi tin thủ công & tạm dừng Bot cho hội thoại này');
    return true;
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Gửi tin nhắn thất bại', 'error');
    return false;
  }
}

async function handleUpdateConvBotState(payload: {
  conversationId: string;
  botEnabled?: boolean;
  resumeBot?: boolean;
  needsHuman?: boolean;
}) {
  try {
    await updateConversationBotState(payload.conversationId, payload);
    await Promise.all([fetchConversationMessages(payload.conversationId), fetchInbox(lastInboxFilter.value)]);
    notify('Đã cập nhật trạng thái Bot của hội thoại');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Cập nhật thất bại', 'error');
  }
}

async function handleReloadLogs(filters: Record<string, any>) {
  lastLogsFilter.value = filters;
  await fetchLogs(filters);
}

async function handleCleanupLogs() {
  try {
    const res = await cleanupExpiredLogs();
    await fetchLogs(lastLogsFilter.value);
    notify(`Đã dọn ${res.deleted} bản ghi nhật ký quá hạn`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Dọn log thất bại', 'error');
  }
}

onMounted(async () => {
  await Promise.all([fetchBots(), fetchDefaultConfig()]);
  editingConfig.value = systemDefault.value;
});
</script>

<style scoped>
.gap-2 { gap: 8px; }
.ar-page {
  background: var(--surface-2, #f7f9fc);
  min-height: 100%;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: hidden;
}
.ar-page .mkt-top { max-width: 100%; padding: 16px 24px; }
.ar-page .mkt-body { padding: 18px 24px 28px; min-width: 0; max-width: 100%; }
.ar-breadcrumb { font-size: 11.5px; font-weight: 600; color: #475569; margin-bottom: 2px; }
.ar-page .mkt-top .mts { color: #475569; }
.ar-tabs-bar {
  background: var(--surface, #ffffff);
  border-bottom: 1px solid var(--line, #e7eaf0);
  max-width: 100%;
}
.ar-tabs-bar :deep(.v-tab:not(.v-tab--selected)) { color: #334155; opacity: 1; }
.guide-card {
  background: #ffffff;
  border-color: #dbeafe !important;
}
.guide-steps-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}
.guide-step {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
}
.guide-step-num {
  font-size: 13px;
  font-weight: 700;
  color: #0b5880;
  margin-bottom: 4px;
}
.guide-step-desc {
  font-size: 12px;
  line-height: 1.45;
  color: #334155;
  flex: 1;
}
@media (max-width: 1120px) {
  .guide-steps-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 680px) {
  .guide-steps-grid {
    grid-template-columns: 1fr;
  }
}
</style>
