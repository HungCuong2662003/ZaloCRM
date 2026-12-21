<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-3 il-root">
    <v-card variant="outlined" class="pa-4">
      <div class="il-filter-grid">
        <v-text-field
          v-model="filters.q"
          label="Tìm UID / Tên / Nhóm / Lỗi"
          prepend-inner-icon="mdi-magnify"
          clearable
          hide-details
          @keyup.enter="applyFilters"
        />
        <v-select v-model="filters.campaignId" :items="campaignOptions" label="Chiến dịch" clearable hide-details />
        <v-select v-model="filters.accountId" :items="accountOptions" label="Tài khoản" clearable hide-details />
        <v-select v-model="filters.status" :items="statusOptions" label="Trạng thái" clearable hide-details />
        <v-select v-model="filters.actionType" :items="actionOptions" label="Loại thao tác" clearable hide-details />
        <v-text-field v-model="filters.dateFrom" type="date" label="Từ ngày" hide-details />
        <v-text-field v-model="filters.dateTo" type="date" label="Đến ngày" hide-details />
      </div>
      <div class="il-filter-bar mt-3">
        <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="applyFilters">Lọc nhật ký</v-btn>
        <v-btn variant="outlined" @click="resetFilters">Xóa lọc</v-btn>
        <v-spacer />
        <v-btn variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('export')">
          Xuất Excel nhật ký
        </v-btn>
      </div>
    </v-card>

    <v-card variant="outlined">
      <v-data-table-server
        v-model:page="pageModel"
        v-model:items-per-page="limitModel"
        :headers="headers"
        :items="items"
        :items-length="total"
        :loading="loading"
        item-value="id"
        density="comfortable"
        class="il-table"
        @update:options="onTableOptions"
      >
        <template #item.campaignName="{ item }">
          <span class="text-caption font-weight-medium">{{ item.campaignName || 'Thủ công' }}</span>
        </template>
        <template #item.createdAt="{ item }">
          <span class="text-caption">{{ fmtDate(item.createdAt) }}</span>
        </template>
        <template #item.actionType="{ item }">
          <v-chip size="x-small" variant="tonal">{{ item.actionType === 'message' ? 'Nhắn tin' : 'Kết bạn' }}</v-chip>
        </template>
        <template #item.status="{ item }">
          <v-chip size="x-small" :color="statusColor(item.status)" variant="tonal">
            {{ statusLabel(item.status) }}
          </v-chip>
        </template>
        <template #item.errorMessage="{ item }">
          <span class="text-caption text-error">{{ item.errorMessage || '—' }}</span>
        </template>
        <template #item.durationMs="{ item }">
          <span class="num text-caption">{{ item.durationMs ?? 0 }} ms</span>
        </template>
      </v-data-table-server>
    </v-card>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { InteractionLogFilter } from '@/composables/use-zalo-interactions';

const props = defineProps<{
  items: any[];
  total: number;
  campaigns: any[];
  accounts: any[];
  loading: boolean;
  filters: InteractionLogFilter;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'export'): void;
}>();

const pageModel = computed({
  get: () => props.filters.page ?? 1,
  set: (v: number) => { props.filters.page = v; },
});
const limitModel = computed({
  get: () => props.filters.limit ?? 25,
  set: (v: number) => { props.filters.limit = v; },
});

const headers = [
  { title: 'Chiến dịch', key: 'campaignName', width: 170 },
  { title: 'Thời gian', key: 'createdAt', width: 155 },
  { title: 'Tài khoản', key: 'accountName', width: 170 },
  { title: 'UID nhận', key: 'recipientUid', width: 165 },
  { title: 'Tên người nhận', key: 'recipientName', width: 170 },
  { title: 'Nhóm nguồn', key: 'sourceGroupName', width: 180 },
  { title: 'Loại', key: 'actionType', width: 105 },
  { title: 'Trước', key: 'statusBefore', width: 110 },
  { title: 'Sau', key: 'statusAfter', width: 110 },
  { title: 'Trạng thái', key: 'status', width: 165 },
  { title: 'Kết quả thực tế', key: 'actualResult', minWidth: 200 },
  { title: 'Mã lỗi', key: 'errorCode', width: 120 },
  { title: 'Nội dung lỗi', key: 'errorMessage', minWidth: 190 },
  { title: 'Xử lý', key: 'durationMs', width: 95, align: 'end' as const },
];

const campaignOptions = computed(() =>
  props.campaigns.map((c) => ({ title: c.name, value: c.id })),
);
const accountOptions = computed(() =>
  props.accounts.map((a) => ({ title: a.displayName || a.zaloUid || a.id, value: a.id })),
);
const statusOptions = [
  { title: 'PENDING - Chưa thực hiện', value: 'PENDING' },
  { title: 'PROCESSING - Đang xử lý', value: 'PROCESSING' },
  { title: 'SUCCESS - Thành công', value: 'SUCCESS' },
  { title: 'FAILED - Thất bại', value: 'FAILED' },
  { title: 'SKIPPED - Bỏ qua', value: 'SKIPPED' },
  { title: 'MANUAL_REQUIRED - Cần thủ công', value: 'MANUAL_REQUIRED' },
  { title: 'NOT_CONSENTED - Chưa đồng ý', value: 'NOT_CONSENTED' },
  { title: 'OPT_OUT - Từ chối', value: 'OPT_OUT' },
];
const actionOptions = [
  { title: 'Nhắn tin', value: 'message' },
  { title: 'Kết bạn', value: 'friend_request' },
];

function applyFilters() {
  props.filters.page = 1;
  emit('reload');
}
function resetFilters() {
  props.filters.q = '';
  props.filters.campaignId = '';
  props.filters.accountId = '';
  props.filters.status = '';
  props.filters.actionType = '';
  props.filters.sourceGroupId = '';
  props.filters.dateFrom = '';
  props.filters.dateTo = '';
  props.filters.page = 1;
  emit('reload');
}
function onTableOptions(opts: { page: number; itemsPerPage: number }) {
  props.filters.page = opts.page;
  props.filters.limit = opts.itemsPerPage;
  emit('reload');
}
function fmtDate(val?: string) {
  if (!val) return '—';
  return new Date(val).toLocaleString('vi-VN');
}
function statusColor(s: string) {
  if (s === 'SUCCESS') return 'success';
  if (s === 'FAILED' || s === 'OPT_OUT') return 'error';
  if (s === 'MANUAL_REQUIRED' || s === 'NOT_CONSENTED' || s === 'PROCESSING') return 'warning';
  return 'default';
}
function statusLabel(s: string) {
  const labels: Record<string, string> = {
    PENDING: 'PENDING · Chưa thực hiện',
    PROCESSING: 'PROCESSING · Đang xử lý',
    SUCCESS: 'SUCCESS · Thành công',
    FAILED: 'FAILED · Thất bại',
    SKIPPED: 'SKIPPED · Bỏ qua',
    MANUAL_REQUIRED: 'MANUAL_REQUIRED · Thủ công',
    NOT_CONSENTED: 'NOT_CONSENTED · Chưa đồng ý',
    OPT_OUT: 'OPT_OUT · Từ chối',
  };
  return labels[s] ?? s;
}
</script>

<style scoped>
.il-root {
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.il-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: 10px;
}
.il-filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.il-table :deep(.v-table__wrapper) {
  overflow-x: auto;
  max-width: 100%;
}
.il-table :deep(table) { min-width: 1650px; }
</style>
