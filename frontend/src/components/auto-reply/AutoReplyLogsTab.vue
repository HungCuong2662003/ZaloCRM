<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <v-card variant="outlined" class="pa-4">
      <div class="log-filter-grid">
        <v-text-field
          v-model="filters.q"
          label="Tìm nội dung tin, người gửi hoặc lỗi"
          prepend-inner-icon="mdi-magnify"
          density="compact"
          variant="outlined"
          clearable
          hide-details
          @keyup.enter="apply"
        />
        <v-select
          v-model="filters.accountId"
          :items="accountOptions"
          label="Tài khoản Zalo"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-select
          v-model="filters.status"
          :items="statusOptions"
          label="Trạng thái"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-select
          v-model="filters.replyMode"
          :items="modeOptions"
          label="Chế độ trả lời"
          density="compact"
          variant="outlined"
          hide-details
        />
        <v-text-field v-model="filters.fromDate" type="date" label="Từ ngày" density="compact" variant="outlined" hide-details />
        <v-text-field v-model="filters.toDate" type="date" label="Đến ngày" density="compact" variant="outlined" hide-details />
      </div>
      <div class="d-flex align-center gap-2 mt-3 flex-wrap">
        <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="apply">Áp dụng lọc</v-btn>
        <v-btn variant="outlined" @click="reset">Đặt lại</v-btn>
        <v-switch
          v-model="filters.includeSimulation"
          label="Hiện cả log Chat thử"
          color="primary"
          density="compact"
          hide-details
          class="ml-2"
          @update:model-value="apply"
        />
        <v-spacer />
        <v-btn variant="outlined" color="warning" prepend-icon="mdi-broom" :loading="actionLoading" @click="emit('cleanup')">
          Dọn log hết hạn
        </v-btn>
        <v-btn variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('export', queryObj)">
          Xuất Excel
        </v-btn>
      </div>
    </v-card>

    <v-card variant="outlined">
      <div class="d-flex align-center justify-space-between px-4 py-3 border-b flex-wrap gap-2">
        <span class="text-body-2 font-weight-semibold">Tổng <b>{{ total }}</b> bản ghi nhật ký</span>
        <div v-if="total > limit" class="d-flex align-center gap-2 text-caption">
          <v-btn size="x-small" variant="outlined" :disabled="page <= 1" @click="applyPage(page - 1)">Trước</v-btn>
          <span>Trang {{ page }} / {{ Math.max(1, Math.ceil(total / limit)) }}</span>
          <v-btn size="x-small" variant="outlined" :disabled="page * limit >= total" @click="applyPage(page + 1)">Sau</v-btn>
        </div>
      </div>
      <v-data-table
        :headers="headers"
        :items="items"
        :loading="loading"
        item-value="id"
        density="comfortable"
        hide-default-footer
        :items-per-page="-1"
        no-data-text="Chưa có dữ liệu nhật ký khớp bộ lọc"
      >
        <template #item.receivedAt="{ item }">
          <span class="text-caption">{{ formatTime(item.receivedAt) }}</span>
        </template>
        <template #item.accountName="{ item }">
          <div>
            <div class="font-weight-semibold">{{ item.accountName || item.zaloAccountId }}</div>
            <div class="text-caption text-medium-emphasis">{{ item.senderName || item.senderUid || '—' }}</div>
          </div>
        </template>
        <template #item.inboundContent="{ item }">
          <div class="log-cell-text" :title="item.inboundContent">{{ item.inboundContent }}</div>
        </template>
        <template #item.replyContent="{ item }">
          <div class="log-cell-text" :title="item.replyContent || ''">{{ item.replyContent || '—' }}</div>
        </template>
        <template #item.modeModel="{ item }">
          <div class="d-flex flex-column gap-1 py-1">
            <v-chip size="x-small" color="primary" variant="tonal">{{ item.replyMode }}</v-chip>
            <span v-if="item.aiModel" class="text-caption text-medium-emphasis">{{ item.aiModel }}</span>
          </div>
        </template>
        <template #item.status="{ item }">
          <v-chip size="small" :color="statusColor(item.status)" variant="tonal">{{ item.status }}</v-chip>
        </template>
        <template #item.cost="{ item }">
          <div class="text-caption">
            <div>{{ item.processingMs }}ms</div>
            <div v-if="item.totalTokens" class="text-medium-emphasis">
              {{ item.totalTokens }} tok · ${{ Number(item.estimatedCostUsd || 0).toFixed(4) }}
            </div>
          </div>
        </template>
        <template #item.errorMessage="{ item }">
          <div class="d-flex align-center justify-space-between gap-2">
            <span class="text-caption text-error log-cell-text">{{ item.errorMessage || '—' }}</span>
            <v-btn size="x-small" variant="text" icon="mdi-eye-outline" title="Xem chi tiết" @click="detailDialog.item = item; detailDialog.show = true" />
          </div>
        </template>
      </v-data-table>
    </v-card>

    <v-dialog v-model="detailDialog.show" max-width="640">
      <v-card v-if="detailDialog.item">
        <v-card-title class="d-flex align-center gap-2">
          <v-icon color="primary">mdi-text-box-search-outline</v-icon>
          <span>Chi tiết nhật ký Bot</span>
          <v-spacer />
          <v-chip size="small" :color="statusColor(detailDialog.item.status)" variant="tonal">
            {{ detailDialog.item.status }}
          </v-chip>
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <div class="text-caption text-medium-emphasis">
            Thời gian: <b>{{ formatTime(detailDialog.item.receivedAt) }}</b> · Nick: <b>{{ detailDialog.item.accountName }}</b> · Khách: <b>{{ detailDialog.item.senderName || detailDialog.item.senderUid || '—' }}</b>
          </div>
          <div>
            <div class="text-caption font-weight-bold mb-1">Tin nhắn đến:</div>
            <v-sheet border rounded="lg" class="pa-3 bg-grey-lighten-5 text-body-2" style="white-space: pre-wrap;">
              {{ detailDialog.item.inboundContent }}
            </v-sheet>
          </div>
          <div>
            <div class="text-caption font-weight-bold mb-1">Bot trả lời ({{ detailDialog.item.replyMode }}{{ detailDialog.item.aiModel ? ` · ${detailDialog.item.aiModel}` : '' }}):</div>
            <v-sheet border rounded="lg" class="pa-3 bg-blue-lighten-5 text-body-2" style="white-space: pre-wrap;">
              {{ detailDialog.item.replyContent || '—' }}
            </v-sheet>
          </div>
          <v-alert v-if="detailDialog.item.errorMessage" type="warning" variant="tonal" density="compact">
            <b>Ghi chú / Lỗi:</b> {{ detailDialog.item.errorMessage }}
          </v-alert>
          <div class="text-caption text-medium-emphasis">
            Thời gian xử lý: <b>{{ detailDialog.item.processingMs }}ms</b> · Tokens: <b>{{ detailDialog.item.totalTokens || 0 }}</b> · Chi phí AI: <b>${{ Number(detailDialog.item.estimatedCostUsd || 0).toFixed(5) }}</b>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="detailDialog.show = false">Đóng</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  items: any[];
  total: number;
  page: number;
  limit: number;
  bots: BotAccountRow[];
  loading: boolean;
  actionLoading: boolean;
}>();

const detailDialog = reactive<{ show: boolean; item: any | null }>({
  show: false,
  item: null,
});

const emit = defineEmits<{
  reload: [filters: Record<string, any>];
  export: [filters: Record<string, any>];
  cleanup: [];
}>();

const filters = reactive({
  q: '',
  accountId: '',
  status: '',
  replyMode: '',
  fromDate: '',
  toDate: '',
  includeSimulation: false,
});

const accountOptions = computed(() => [
  { title: 'Tất cả tài khoản', value: '' },
  ...props.bots.map((b) => ({ title: b.displayName, value: b.accountId })),
]);

const statusOptions = [
  { title: 'Tất cả trạng thái', value: '' },
  { title: 'SUCCESS (Thành công)', value: 'SUCCESS' },
  { title: 'HANDOFF (Chuyển NV)', value: 'HANDOFF' },
  { title: 'FAILED (Thất bại)', value: 'FAILED' },
  { title: 'SKIPPED (Bỏ qua)', value: 'SKIPPED' },
  { title: 'UNREPLIED (Chưa khớp)', value: 'UNREPLIED' },
];

const modeOptions = [
  { title: 'Tất cả chế độ', value: '' },
  { title: 'keyword', value: 'keyword' },
  { title: 'ai', value: 'ai' },
  { title: 'hybrid_fallback', value: 'hybrid_fallback' },
  { title: 'default', value: 'default' },
];

const headers = [
  { title: 'Thời gian', key: 'receivedAt', width: 145 },
  { title: 'Nick / Người gửi', key: 'accountName', width: 190 },
  { title: 'Tin nhắn đến', key: 'inboundContent', sortable: false },
  { title: 'Bot trả lời', key: 'replyContent', sortable: false },
  { title: 'Chế độ / AI', key: 'modeModel', width: 140, sortable: false },
  { title: 'Trạng thái', key: 'status', width: 120 },
  { title: 'Hiệu năng / AI Cost', key: 'cost', width: 150, sortable: false },
  { title: 'Nguyên nhân lỗi / Ghi chú', key: 'errorMessage', sortable: false },
];

const queryObj = computed(() => ({
  q: filters.q,
  accountId: filters.accountId,
  status: filters.status,
  replyMode: filters.replyMode,
  fromDate: filters.fromDate,
  toDate: filters.toDate,
  includeSimulation: filters.includeSimulation ? 'true' : 'false',
  page: 1,
  limit: props.limit || 25,
}));

function apply() {
  emit('reload', { ...queryObj.value, page: 1 });
}

function applyPage(nextPage: number) {
  emit('reload', { ...queryObj.value, page: Math.max(1, nextPage) });
}

function reset() {
  Object.assign(filters, { q: '', accountId: '', status: '', replyMode: '', fromDate: '', toDate: '', includeSimulation: false });
  apply();
}

function statusColor(status: string) {
  if (status === 'SUCCESS') return 'success';
  if (status === 'FAILED') return 'error';
  if (status === 'HANDOFF' || status === 'UNREPLIED') return 'warning';
  return 'default';
}

function formatTime(v: string) {
  return v ? new Date(v).toLocaleString('vi-VN') : '';
}
</script>

<style scoped>
.gap-1 { gap: 4px; }
.log-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
}
.log-cell-text {
  max-width: 260px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
