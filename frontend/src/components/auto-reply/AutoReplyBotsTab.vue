<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <!-- Thanh hành động tổng quan -->
    <v-card variant="outlined" class="pa-4">
      <div class="d-flex align-center gap-3 flex-wrap">
        <div class="d-flex align-center gap-2 flex-wrap">
          <v-chip color="primary" variant="tonal">
            Tổng nick: <b class="ml-1">{{ bots.length }}</b>
          </v-chip>
          <v-chip color="success" variant="tonal">
            Bot đang bật: <b class="ml-1">{{ activeCount }}</b>
          </v-chip>
          <v-chip color="warning" variant="tonal">
            Cần nhân viên: <b class="ml-1">{{ totalNeedsHuman }}</b>
          </v-chip>
        </div>
        <v-spacer />
        <v-btn
          color="success"
          variant="tonal"
          prepend-icon="mdi-play-circle-outline"
          :loading="actionLoading"
          @click="confirmToggleAll(true)"
        >
          Bật tất cả bot
        </v-btn>
        <v-btn
          color="warning"
          variant="outlined"
          prepend-icon="mdi-pause-circle-outline"
          :loading="actionLoading"
          @click="confirmToggleAll(false)"
        >
          Tắt tất cả bot
        </v-btn>
        <v-btn
          color="primary"
          variant="flat"
          prepend-icon="mdi-cog-transfer-outline"
          :disabled="!selectedIds.length"
          @click="openBulkDialog"
        >
          Cấu hình chung ({{ selectedIds.length }} nick)
        </v-btn>
      </div>
    </v-card>

    <!-- Bảng danh sách tài khoản Zalo & trạng thái Bot -->
    <v-card variant="outlined">
      <div class="d-flex align-center gap-3 pa-4 border-b flex-wrap">
        <v-text-field
          v-model="search"
          label="Tìm tên nick, SĐT hoặc UID"
          prepend-inner-icon="mdi-magnify"
          density="compact"
          variant="outlined"
          clearable
          hide-details
          style="max-width: 300px; min-width: 220px"
        />
        <v-select
          v-model="statusFilter"
          :items="[
            { title: 'Tất cả trạng thái bot', value: 'all' },
            { title: 'Đang bật bot', value: 'on' },
            { title: 'Đang tắt bot', value: 'off' },
            { title: 'Đang ghi đè mặc định', value: 'override' },
          ]"
          density="compact"
          variant="outlined"
          hide-details
          style="max-width: 220px"
        />
        <v-spacer />
        <v-btn variant="outlined" size="small" prepend-icon="mdi-refresh" :loading="loading" @click="emit('reload')">
          Làm mới
        </v-btn>
      </div>

      <v-data-table
        v-model="selectedIds"
        :headers="headers"
        :items="filteredBots"
        :loading="loading"
        item-value="accountId"
        show-select
        density="comfortable"
        :items-per-page="15"
      >
        <template #item.account="{ item }">
          <div class="d-flex align-center gap-2 py-1">
            <v-avatar :image="item.avatarUrl || undefined" size="34" color="primary">
              <span v-if="!item.avatarUrl" class="text-white text-caption font-weight-bold">
                {{ (item.displayName || 'Z').slice(0, 2).toUpperCase() }}
              </span>
            </v-avatar>
            <div>
              <div class="font-weight-semibold">{{ item.displayName }}</div>
              <div class="text-caption text-medium-emphasis">{{ item.phone || item.zaloUid || item.accountId }}</div>
            </div>
          </div>
        </template>

        <template #item.liveStatus="{ item }">
          <v-chip size="small" :color="item.liveStatus === 'connected' ? 'success' : 'error'" variant="tonal">
            {{ item.liveStatus === 'connected' ? 'Online' : 'Offline' }}
          </v-chip>
        </template>

        <template #item.enabled="{ item }">
          <div class="d-flex align-center gap-2">
            <v-switch
              :model-value="item.enabled"
              color="success"
              density="compact"
              hide-details
              :disabled="actionLoading"
              @update:model-value="(val) => emit('toggleOne', { accountId: item.accountId, enabled: Boolean(val) })"
            />
            <v-chip size="x-small" :color="item.enabled ? 'success' : 'default'" variant="tonal">
              {{ item.enabled ? 'Đang bật' : 'Đã tắt' }}
            </v-chip>
          </div>
        </template>

        <template #item.configMode="{ item }">
          <div class="d-flex flex-column gap-1 py-1">
            <div class="d-flex align-center gap-1 flex-wrap">
              <v-chip size="x-small" color="primary" variant="tonal">
                {{ modeLabel(item.effectiveMode) }}
              </v-chip>
              <v-chip size="x-small" :color="item.overrideDefault ? 'warning' : 'default'" variant="tonal">
                {{ item.overrideDefault ? 'Ghi đè riêng' : 'Theo mặc định' }}
              </v-chip>
            </div>
            <div class="text-caption text-medium-emphasis">
              AI: {{ item.effectiveProvider }} / {{ item.effectiveModel }}
            </div>
          </div>
        </template>

        <template #item.scope="{ item }">
          <div class="d-flex gap-1 flex-wrap">
            <v-chip size="x-small" :color="item.replyPrivateMessages ? 'success' : 'default'" variant="tonal">
              1-1: {{ item.replyPrivateMessages ? 'Bật' : 'Tắt' }}
            </v-chip>
            <v-chip size="x-small" :color="item.replyGroupMessages ? 'info' : 'default'" variant="tonal">
              Nhóm: {{ item.replyGroupMessages ? 'Bật' : 'Tắt' }}
            </v-chip>
          </div>
        </template>

        <template #item.today="{ item }">
          <div class="text-caption">
            <span>OK: <b class="text-success">{{ item.todaySuccess }}</b></span>
            <span class="ml-2">Lỗi: <b class="text-error">{{ item.todayFailed }}</b></span>
            <span v-if="item.needsHumanCount" class="ml-2 text-warning font-weight-bold">
              Cần NV: {{ item.needsHumanCount }}
            </span>
          </div>
        </template>

        <template #item.actions="{ item }">
          <div class="d-flex gap-1">
            <v-btn
              size="small"
              variant="outlined"
              prepend-icon="mdi-cog-outline"
              @click="emit('configure', item.accountId)"
            >
              Cấu hình
            </v-btn>
            <v-btn
              size="small"
              color="primary"
              variant="tonal"
              prepend-icon="mdi-chat-processing-outline"
              @click="emit('testChat', item.accountId)"
            >
              Chat thử
            </v-btn>
          </div>
        </template>
      </v-data-table>
    </v-card>

    <!-- Dialog xác nhận Bật/Tắt toàn bộ Bot -->
    <v-dialog v-model="confirmDialog.show" max-width="440">
      <v-card>
        <v-card-title class="d-flex align-center gap-2">
          <v-icon :color="confirmDialog.enable ? 'success' : 'warning'">
            {{ confirmDialog.enable ? 'mdi-play-circle-outline' : 'mdi-pause-circle-outline' }}
          </v-icon>
          <span>{{ confirmDialog.enable ? 'Xác nhận bật toàn bộ Bot' : 'Xác nhận tắt toàn bộ Bot' }}</span>
        </v-card-title>
        <v-card-text>
          <p class="text-body-2 mb-0">
            {{ confirmDialog.enable
              ? `Bot tự động trả lời sẽ được BẬT cho toàn bộ ${bots.length} tài khoản Zalo theo cấu hình đang áp dụng.`
              : `Bot tự động trả lời sẽ được TẮT cho toàn bộ ${bots.length} tài khoản Zalo.` }}
          </p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="confirmDialog.show = false">Hủy</v-btn>
          <v-btn
            :color="confirmDialog.enable ? 'success' : 'warning'"
            variant="flat"
            :loading="actionLoading"
            @click="executeToggleAll"
          >
            {{ confirmDialog.enable ? 'Bật tất cả' : 'Tắt tất cả' }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Dialog cấu hình chung nhiều tài khoản -->
    <v-dialog v-model="bulkDialog.show" max-width="580">
      <v-card>
        <v-card-title class="d-flex align-center gap-2">
          <v-icon color="primary">mdi-cog-transfer-outline</v-icon>
          <span>Cấu hình chung cho {{ selectedIds.length }} tài khoản Zalo</span>
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-4">
          <v-switch v-model="bulkDialog.overrideDefault" label="Ghi đè cấu hình mặc định cho các tài khoản đã chọn" color="primary" density="compact" hide-details />
          <v-select
            v-model="bulkDialog.replyMode"
            :items="modeItems"
            label="Chế độ trả lời"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-select
            v-model="bulkDialog.aiProvider"
            :items="[
              { title: 'OpenAI', value: 'openai' },
              { title: 'Google Gemini', value: 'gemini' },
              { title: 'OpenAI Compatible (Endpoint tùy chỉnh)', value: 'openai_compat' },
            ]"
            label="Nhà cung cấp AI"
            variant="outlined"
            density="compact"
            hide-details
            @update:model-value="onBulkProviderChange"
          />
          <v-text-field
            v-model="bulkDialog.aiModel"
            label="Model AI (ví dụ gpt-4o-mini, gemini-2.5-flash)"
            variant="outlined"
            density="compact"
            hide-details
          />
          <div class="d-flex flex-column gap-2 pt-1">
            <v-switch v-model="bulkDialog.replyPrivateMessages" label="Trả lời tin nhắn riêng (1-1)" color="primary" density="compact" hide-details />
            <v-switch v-model="bulkDialog.replyGroupMessages" label="Trả lời trong nhóm được cấp quyền" color="primary" density="compact" hide-details />
            <v-switch v-model="bulkDialog.applyEnabled" label="Cập nhật luôn trạng thái Bật/Tắt bot" color="warning" density="compact" hide-details />
            <v-switch v-if="bulkDialog.applyEnabled" v-model="bulkDialog.enabled" label="Bật bot cho các nick này" color="success" density="compact" hide-details />
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="bulkDialog.show = false">Hủy</v-btn>
          <v-btn color="primary" variant="flat" :loading="actionLoading" @click="submitBulk">Áp dụng cho {{ selectedIds.length }} nick</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  bots: BotAccountRow[];
  loading: boolean;
  actionLoading: boolean;
}>();

const emit = defineEmits<{
  reload: [];
  toggleOne: [payload: { accountId: string; enabled: boolean }];
  toggleAll: [enabled: boolean];
  bulkApply: [payload: { accountIds: string[]; patch: Record<string, any> }];
  configure: [accountId: string];
  testChat: [accountId: string];
}>();

const search = ref('');
const statusFilter = ref<'all' | 'on' | 'off' | 'override'>('all');
const selectedIds = ref<string[]>([]);

const headers = [
  { title: 'Tài khoản Zalo', key: 'account', sortable: false },
  { title: 'Kết nối', key: 'liveStatus', width: 95 },
  { title: 'Bot', key: 'enabled', width: 150 },
  { title: 'Chế độ & AI', key: 'configMode', sortable: false },
  { title: 'Phạm vi', key: 'scope', sortable: false, width: 145 },
  { title: 'Hôm nay', key: 'today', sortable: false, width: 145 },
  { title: 'Thao tác', key: 'actions', sortable: false, width: 195 },
];

const modeItems = [
  { title: 'Kết hợp (Từ khóa → AI → Dự phòng)', value: 'hybrid' },
  { title: 'Chỉ theo từ khóa', value: 'keyword' },
  { title: 'Trả lời bằng AI', value: 'ai' },
  { title: 'Trả lời mặc định (Chào / Ngoài giờ / Bận)', value: 'default' },
];

const activeCount = computed(() => props.bots.filter((b) => b.enabled).length);
const totalNeedsHuman = computed(() => props.bots.reduce((sum, b) => sum + (b.needsHumanCount || 0), 0));

const filteredBots = computed(() => {
  const q = search.value.trim().toLowerCase();
  return props.bots.filter((b) => {
    if (statusFilter.value === 'on' && !b.enabled) return false;
    if (statusFilter.value === 'off' && b.enabled) return false;
    if (statusFilter.value === 'override' && !b.overrideDefault) return false;
    if (!q) return true;
    return (
      b.displayName.toLowerCase().includes(q) ||
      String(b.phone || '').toLowerCase().includes(q) ||
      String(b.zaloUid || '').toLowerCase().includes(q)
    );
  });
});

function modeLabel(mode: string) {
  return ({
    hybrid: 'Kết hợp',
    keyword: 'Từ khóa',
    ai: 'AI',
    default: 'Mặc định',
  } as Record<string, string>)[mode] ?? mode;
}

const confirmDialog = reactive({
  show: false,
  enable: true,
});

function confirmToggleAll(enable: boolean) {
  confirmDialog.enable = enable;
  confirmDialog.show = true;
}

function executeToggleAll() {
  emit('toggleAll', confirmDialog.enable);
  confirmDialog.show = false;
}

const bulkDialog = reactive({
  show: false,
  overrideDefault: true,
  replyMode: 'hybrid',
  aiProvider: 'openai',
  aiModel: 'gpt-4o-mini',
  replyPrivateMessages: true,
  replyGroupMessages: false,
  applyEnabled: false,
  enabled: false,
});

function onBulkProviderChange(provider: string) {
  if (provider === 'gemini' && (!bulkDialog.aiModel || bulkDialog.aiModel === 'gpt-4o-mini')) {
    bulkDialog.aiModel = 'gemini-2.5-flash';
  } else if (provider === 'openai' && (!bulkDialog.aiModel || bulkDialog.aiModel === 'gemini-2.5-flash')) {
    bulkDialog.aiModel = 'gpt-4o-mini';
  }
}

function openBulkDialog() {
  bulkDialog.show = true;
}

function submitBulk() {
  const patch: Record<string, any> = {
    overrideDefault: bulkDialog.overrideDefault,
    replyMode: bulkDialog.replyMode,
    aiProvider: bulkDialog.aiProvider,
    aiModel: bulkDialog.aiModel,
    replyPrivateMessages: bulkDialog.replyPrivateMessages,
    replyGroupMessages: bulkDialog.replyGroupMessages,
  };
  if (bulkDialog.applyEnabled) {
    patch.enabled = bulkDialog.enabled;
  }
  emit('bulkApply', { accountIds: [...selectedIds.value], patch });
  bulkDialog.show = false;
  selectedIds.value = [];
}
</script>
