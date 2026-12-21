<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-3 gm-logs-root">
    <v-card variant="outlined" class="pa-4">
      <div class="gm-log-grid">
        <v-text-field v-model="filters.q" label="Tìm nhóm / ID / Lỗi" prepend-inner-icon="mdi-magnify" clearable hide-details @keyup.enter="applyFilters" />
        <v-select v-model="filters.accountId" :items="accountOptions" label="Tài khoản Zalo" clearable hide-details />
        <v-select v-model="filters.actionType" :items="actionOptions" label="Loại thao tác" clearable hide-details />
        <v-select v-model="filters.result" :items="resultOptions" label="Kết quả" clearable hide-details />
        <v-text-field v-model="filters.dateFrom" type="date" label="Từ ngày" hide-details />
        <v-text-field v-model="filters.dateTo" type="date" label="Đến ngày" hide-details />
      </div>
      <div class="d-flex align-center gap-2 mt-3 flex-wrap">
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
        class="gm-al-table"
        @update:options="onTableOptions"
      >
        <template #item.createdAt="{ item }">
          <span class="text-caption text-no-wrap">{{ fmtDate(item.createdAt) }}</span>
        </template>
        <template #item.actionType="{ item }">
          <v-chip size="x-small" variant="tonal" color="primary">{{ actionLabel(item.actionType) }}</v-chip>
        </template>
        <template #item.result="{ item }">
          <v-chip size="x-small" :color="item.result === 'SUCCESS' ? 'success' : item.result === 'FAILED' ? 'error' : 'default'" variant="tonal">
            {{ item.result }}
          </v-chip>
        </template>
        <template #item.errorMessage="{ item }">
          <span class="text-caption text-error">{{ item.errorMessage || '—' }}</span>
        </template>
      </v-data-table-server>
    </v-card>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { GroupActionLogFilter } from '@/composables/use-group-manager';

const props = defineProps<{
  items: any[];
  total: number;
  accounts: any[];
  loading: boolean;
  filters: GroupActionLogFilter;
}>();

const emit = defineEmits<{ (e: 'reload'): void; (e: 'export'): void }>();

const pageModel = computed({ get: () => props.filters.page ?? 1, set: (v: number) => { props.filters.page = v; } });
const limitModel = computed({ get: () => props.filters.limit ?? 25, set: (v: number) => { props.filters.limit = v; } });

const headers = [
  { title: 'Thời gian', key: 'createdAt', width: 155 },
  { title: 'Tài khoản Zalo', key: 'accountName', width: 175 },
  { title: 'ID nhóm', key: 'groupId', width: 165 },
  { title: 'Tên nhóm', key: 'groupName', minWidth: 200 },
  { title: 'Loại thao tác', key: 'actionType', width: 160 },
  { title: 'Trước', key: 'statusBefore', width: 115 },
  { title: 'Sau', key: 'statusAfter', width: 115 },
  { title: 'Kết quả', key: 'result', width: 115 },
  { title: 'Kết quả thực tế', key: 'actualResult', minWidth: 220 },
  { title: 'Nguyên nhân lỗi', key: 'errorMessage', minWidth: 200 },
];

const accountOptions = computed(() =>
  props.accounts.map((a) => ({ title: a.displayName || a.zaloUid || a.id, value: a.id })),
);
const actionOptions = [
  { title: 'Đồng bộ nhóm tài khoản', value: 'sync_accounts' },
  { title: 'Kiểm tra quyền nhắn tin', value: 'check_permission' },
  { title: 'Đồng bộ thông tin nhóm', value: 'sync_info' },
  { title: 'Tắt thông báo nhóm', value: 'mute' },
  { title: 'Bật thông báo nhóm', value: 'unmute' },
  { title: 'Rời nhóm', value: 'leave' },
];
const resultOptions = [
  { title: 'SUCCESS · Thành công', value: 'SUCCESS' },
  { title: 'FAILED · Thất bại', value: 'FAILED' },
  { title: 'SKIPPED · Bỏ qua', value: 'SKIPPED' },
];

function applyFilters() { props.filters.page = 1; emit('reload'); }
function resetFilters() {
  props.filters.q = '';
  props.filters.accountId = '';
  props.filters.groupId = '';
  props.filters.actionType = '';
  props.filters.result = '';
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
function fmtDate(v?: string) { return v ? new Date(v).toLocaleString('vi-VN') : '—'; }
function actionLabel(a: string) {
  const m: Record<string, string> = {
    sync_accounts: 'Đồng bộ tài khoản',
    check_permission: 'Kiểm tra quyền nhắn',
    sync_info: 'Đồng bộ thông tin',
    mute: 'Tắt thông báo',
    unmute: 'Bật thông báo',
    leave: 'Rời nhóm',
  };
  return m[a] ?? a;
}
</script>

<style scoped>
.gm-logs-root { width: 100%; max-width: 100%; min-width: 0; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.gm-log-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.gm-al-table :deep(.v-table__wrapper) { overflow-x: auto; max-width: 100%; }
.gm-al-table :deep(table) { min-width: 1500px; }
</style>
