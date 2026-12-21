<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="inbox-layout">
    <!-- Cột trái: Danh sách hội thoại tập trung đa tài khoản -->
    <v-card variant="outlined" class="inbox-list-card d-flex flex-column">
      <div class="pa-3 border-b d-flex flex-column gap-2">
        <v-text-field
          v-model="filters.q"
          label="Tìm tên khách, SĐT, nhóm, UID..."
          prepend-inner-icon="mdi-magnify"
          density="compact"
          variant="outlined"
          clearable
          hide-details
          @keyup.enter="applyFilter(1)"
        />
        <div class="inbox-filter-row">
          <v-select
            v-model="filters.accountId"
            :items="accountOptions"
            density="compact"
            variant="outlined"
            hide-details
            @update:model-value="applyFilter(1)"
          />
          <v-select
            v-model="quickMode"
            :items="[
              { title: 'Tất cả hội thoại', value: 'all' },
              { title: 'Chưa trả lời', value: 'unreplied' },
              { title: 'Cần nhân viên hỗ trợ', value: 'needsHuman' },
              { title: 'Chưa đọc', value: 'unread' },
            ]"
            density="compact"
            variant="outlined"
            hide-details
            @update:model-value="applyFilter(1)"
          />
        </div>
        <div class="d-flex align-center justify-space-between text-caption text-medium-emphasis">
          <span>Tổng <b>{{ total }}</b> hội thoại</span>
          <v-btn size="x-small" variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="applyFilter(1)">
            Làm mới
          </v-btn>
        </div>
      </div>

      <v-list lines="three" density="compact" class="inbox-conv-scroll pa-2">
        <v-list-item
          v-for="item in items"
          :key="item.conversationId"
          rounded="lg"
          :active="selectedConvId === item.conversationId"
          color="primary"
          class="mb-1 inbox-conv-item"
          @click="selectConv(item.conversationId)"
        >
          <template #prepend>
            <v-avatar :image="item.senderAvatar || undefined" size="38" color="primary">
              <span v-if="!item.senderAvatar" class="text-white text-caption font-weight-bold">
                {{ (item.senderDisplayName || 'K').slice(0, 2).toUpperCase() }}
              </span>
            </v-avatar>
          </template>

          <v-list-item-title class="d-flex align-center justify-space-between gap-1">
            <span class="font-weight-semibold text-truncate">{{ item.senderDisplayName }}</span>
            <span class="text-caption text-medium-emphasis flex-none">{{ formatShortTime(item.lastMessageAt) }}</span>
          </v-list-item-title>

          <v-list-item-subtitle class="mt-1">
            <div class="text-truncate text-body-2">{{ formatMessageText(item.lastMessageContent, item.lastMessageType) }}</div>
            <div class="d-flex align-center gap-1 mt-1 flex-wrap">
              <v-chip size="x-small" color="primary" variant="tonal">{{ item.accountName }}</v-chip>
              <v-chip v-if="!item.isRead" size="x-small" color="error" variant="tonal">Chưa đọc ({{ item.unreadCount }})</v-chip>
              <v-chip v-if="item.botReplied" size="x-small" color="success" variant="tonal">Bot đã rep</v-chip>
              <v-chip v-else-if="!item.isReplied" size="x-small" color="warning" variant="tonal">Chưa rep</v-chip>
              <v-chip v-if="item.needsHuman" size="x-small" color="error" variant="tonal">Cần NV</v-chip>
              <v-chip v-if="!item.botEnabled" size="x-small" variant="tonal">Bot tắt</v-chip>
              <v-chip v-else-if="item.botPaused" size="x-small" color="info" variant="tonal">NV tiếp nhận</v-chip>
            </div>
          </v-list-item-subtitle>
        </v-list-item>
        <div v-if="!loading && !items.length" class="pa-8 text-center text-caption text-medium-emphasis">
          Không có hội thoại khớp bộ lọc.
        </div>
      </v-list>

      <div v-if="total > limit" class="pa-2 border-t d-flex align-center justify-space-between text-caption">
        <v-btn size="x-small" variant="outlined" :disabled="page <= 1" @click="goPage(page - 1)">Trước</v-btn>
        <span>Trang {{ page }} / {{ Math.max(1, Math.ceil(total / limit)) }}</span>
        <v-btn size="x-small" variant="outlined" :disabled="page * limit >= total" @click="goPage(page + 1)">Sau</v-btn>
      </div>
    </v-card>

    <!-- Cột phải: Lịch sử tin nhắn & điều khiển Bot + Trả lời thủ công -->
    <v-card variant="outlined" class="inbox-thread-card d-flex flex-column">
      <div v-if="!activeConversation" class="pa-12 text-center text-medium-emphasis my-auto">
        <v-icon size="52" color="primary" class="mb-2">mdi-forum-outline</v-icon>
        <div class="text-subtitle-1 font-weight-semibold">Chọn một hội thoại bên trái để xem lịch sử &amp; trả lời</div>
        <div class="text-caption mt-1">Khi nhân viên trả lời thủ công, bot sẽ tự động tạm dừng để tránh trả lời trùng.</div>
      </div>

      <template v-else>
        <!-- Header hội thoại -->
        <div class="d-flex align-center gap-2 px-4 py-3 border-b flex-wrap">
          <div>
            <div class="text-subtitle-1 font-weight-bold d-flex align-center gap-2 flex-wrap">
              <span>{{ activePeerTitle }}</span>
              <v-chip size="x-small" color="primary" variant="tonal">
                Nick: {{ activeConversation.zaloAccount?.displayName }}
              </v-chip>
              <v-chip v-if="activeConversation.botState?.needsHuman" size="x-small" color="error" variant="tonal">
                Cần nhân viên hỗ trợ
              </v-chip>
            </div>
            <div class="text-caption text-medium-emphasis">
              ID: {{ activeConversation.externalThreadId }}
              <span v-if="activeConversation.botState?.needsHumanReason"> · {{ activeConversation.botState.needsHumanReason }}</span>
            </div>
          </div>
          <v-spacer />
          <v-switch
            :model-value="activeConversation.botState ? activeConversation.botState.botEnabled : true"
            label="Bot cho hội thoại này"
            color="success"
            density="compact"
            hide-details
            @update:model-value="(val) => emit('updateBotState', { conversationId: activeConversation.id, botEnabled: Boolean(val) })"
          />
          <v-btn
            v-if="isConversationPaused"
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-play"
            :loading="actionLoading"
            @click="emit('updateBotState', { conversationId: activeConversation.id, resumeBot: true })"
          >
            Bàn giao lại cho Bot
          </v-btn>
          <v-btn
            v-else-if="activeConversation.botState?.needsHuman"
            size="small"
            color="success"
            variant="outlined"
            prepend-icon="mdi-check"
            :loading="actionLoading"
            @click="emit('updateBotState', { conversationId: activeConversation.id, needsHuman: false })"
          >
            Đã hỗ trợ xong
          </v-btn>
        </div>

        <!-- Luồng tin nhắn -->
        <div ref="messagesScrollEl" class="inbox-messages-scroll pa-4 d-flex flex-column gap-3">
          <v-progress-linear v-if="loadingMessages" indeterminate color="primary" />
          <div
            v-for="msg in messages"
            :key="msg.id"
            class="msg-bubble-row"
            :class="msg.senderType === 'self' ? 'is-self' : 'is-peer'"
          >
            <div class="msg-bubble">
              <div class="msg-meta">
                <span class="font-weight-bold">
                  {{ msg.senderType === 'self' ? (msg.sentVia === 'auto_reply_bot' ? '🤖 Auto Bot' : `👤 ${msg.senderName || 'Nhân viên'}`) : (msg.senderName || 'Khách') }}
                </span>
                <span>{{ formatShortTime(msg.sentAt) }}</span>
              </div>
              <div class="msg-text">{{ formatMessageText(msg.content, msg.contentType) }}</div>
            </div>
          </div>
          <div v-if="!loadingMessages && !messages.length" class="text-center text-caption text-medium-emphasis py-8">
            Chưa có tin nhắn nào trong hội thoại này.
          </div>
        </div>

        <!-- Khung nhập trả lời thủ công -->
        <div class="pa-3 border-t d-flex align-end gap-2">
          <v-textarea
            v-model="replyText"
            label="Trả lời thủ công qua Zalo (gửi xong bot tự tạm dừng cho hội thoại này)..."
            rows="2"
            auto-grow
            max-rows="4"
            variant="outlined"
            density="compact"
            hide-details
            class="flex-1-1"
            @keydown.ctrl.enter="submitReply"
          />
          <v-btn
            color="primary"
            variant="flat"
            prepend-icon="mdi-send"
            :loading="actionLoading"
            :disabled="!replyText.trim()"
            @click="submitReply"
          >
            Gửi
          </v-btn>
        </div>
      </template>
    </v-card>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  items: any[];
  total: number;
  page: number;
  limit: number;
  bots: BotAccountRow[];
  activeConversation: any | null;
  messages: any[];
  loading: boolean;
  loadingMessages: boolean;
  actionLoading: boolean;
  onSendReply: (payload: { conversationId: string; content: string }) => Promise<boolean>;
}>();

const emit = defineEmits<{
  reload: [filters: Record<string, any>];
  selectConversation: [conversationId: string];
  updateBotState: [payload: { conversationId: string; botEnabled?: boolean; resumeBot?: boolean; needsHuman?: boolean }];
}>();

const filters = reactive({ q: '', accountId: '' });
const quickMode = ref<'all' | 'unreplied' | 'needsHuman' | 'unread'>('all');
const selectedConvId = ref('');
const replyText = ref('');
const messagesScrollEl = ref<HTMLElement | null>(null);

watch(
  () => props.messages.length,
  async () => {
    await nextTick();
    if (messagesScrollEl.value) {
      messagesScrollEl.value.scrollTop = messagesScrollEl.value.scrollHeight;
    }
  },
);

const accountOptions = computed(() => [
  { title: 'Tất cả tài khoản Zalo', value: '' },
  ...props.bots.map((b) => ({ title: b.displayName, value: b.accountId })),
]);

const activePeerTitle = computed(() => {
  const c = props.activeConversation;
  if (!c) return '';
  if (c.threadType === 'group') return c.groupName || c.externalThreadId || 'Nhóm Zalo';
  return c.contact?.crmName || c.contact?.fullName || c.externalThreadId || 'Khách hàng';
});

const isConversationPaused = computed(() => {
  const pu = props.activeConversation?.botState?.botPausedUntil;
  return Boolean(pu && new Date(pu).getTime() > Date.now());
});

function applyFilter(targetPage = 1) {
  const params: Record<string, any> = {
    q: filters.q,
    accountId: filters.accountId,
    page: targetPage,
    limit: props.limit || 25,
  };
  if (quickMode.value === 'unreplied') params.unreplied = 'true';
  if (quickMode.value === 'needsHuman') params.needsHuman = 'true';
  if (quickMode.value === 'unread') params.unread = 'true';
  emit('reload', params);
}

function goPage(nextPage: number) {
  applyFilter(Math.max(1, nextPage));
}

function selectConv(id: string) {
  selectedConvId.value = id;
  emit('selectConversation', id);
}

async function submitReply() {
  if (!props.activeConversation || !replyText.value.trim() || props.actionLoading) return;
  const text = replyText.value.trim();
  const ok = await props.onSendReply({ conversationId: props.activeConversation.id, content: text });
  if (ok) {
    replyText.value = '';
    await nextTick();
    if (messagesScrollEl.value) {
      messagesScrollEl.value.scrollTop = messagesScrollEl.value.scrollHeight;
    }
  }
}

function formatMessageText(content: string | null | undefined, contentType?: string) {
  const raw = String(content ?? '').trim();
  if (!raw) {
    const map: Record<string, string> = {
      image: '[Hình ảnh]',
      photo: '[Hình ảnh]',
      video: '[Video]',
      file: '[Tệp đính kèm]',
      sticker: '[Sticker]',
      voice: '[Tin nhắn thoại]',
      link: '[Liên kết]',
    };
    return map[contentType || ''] || (contentType ? `[${contentType}]` : '—');
  }
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed?.title) return String(parsed.title);
      if (parsed?.description) return String(parsed.description);
      if (parsed?.href) return `[Liên kết] ${parsed.href}`;
    } catch {
      // keep raw
    }
  }
  return raw;
}

function formatShortTime(val: string | null | undefined) {
  if (!val) return '';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
}
</script>

<style scoped>
.gap-1 { gap: 4px; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.border-t { border-top: 1px solid var(--line, #e7eaf0); }
.inbox-layout {
  display: grid;
  grid-template-columns: 390px minmax(0, 1fr);
  gap: 16px;
  min-height: 620px;
}
.inbox-list-card,
.inbox-thread-card {
  height: calc(100vh - 230px);
  min-height: 540px;
}
.inbox-filter-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.inbox-conv-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
}
.inbox-messages-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  background: #f8fafc;
}
.msg-bubble-row {
  display: flex;
}
.msg-bubble-row.is-self {
  justify-content: flex-end;
}
.msg-bubble-row.is-peer {
  justify-content: flex-start;
}
.msg-bubble {
  max-width: 72%;
  padding: 10px 14px;
  border-radius: 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
}
.msg-bubble-row.is-self .msg-bubble {
  background: #e0f2fe;
  border-color: #bae6fd;
}
.msg-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 11px;
  color: #475569;
  margin-bottom: 4px;
}
.msg-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13.5px;
  color: #0f172a;
}
@media (max-width: 980px) {
  .inbox-layout { grid-template-columns: 1fr; }
  .inbox-list-card, .inbox-thread-card { height: 500px; }
}
</style>
