<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-3 gm-bl-root">
    <v-card variant="outlined" class="pa-4">
      <div class="gm-bl-grid">
        <v-text-field v-model="filters.q" label="Tìm nhóm / Nội dung / Lỗi" prepend-inner-icon="mdi-magnify" clearable hide-details @keyup.enter="applyFilters" />
        <v-select v-model="filters.campaignId" :items="campaignOptions" label="Đợt gửi thông báo" clearable hide-details />
        <v-select v-model="filters.accountId" :items="accountOptions" label="Tài khoản Zalo" clearable hide-details />
        <v-select v-model="filters.status" :items="statusOptions" label="Trạng thái" clearable hide-details />
        <v-text-field v-model="filters.dateFrom" type="date" label="Từ ngày" hide-details />
        <v-text-field v-model="filters.dateTo" type="date" label="Đến ngày" hide-details />
      </div>
      <div class="d-flex align-center gap-2 mt-3 flex-wrap">
        <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="applyFilters">Lọc lịch sử</v-btn>
        <v-btn variant="outlined" @click="resetFilters">Xóa lọc</v-btn>
        <v-spacer />
        <v-btn variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('export')">
          Xuất Excel lịch sử gửi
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
        class="gm-bl-table"
        @update:options="onTableOptions"
      >
        <template #item.sentAt="{ item }">
          <span class="text-caption text-no-wrap">{{ fmtDate(item.sentAt || item.createdAt) }}</span>
        </template>
        <template #item.messageContent="{ item }">
          <div class="text-caption gm-msg-cell" :title="item.messageContent">{{ item.messageContent || '—' }}</div>
          <div v-if="item.attachmentSummary" class="text-caption text-primary">{{ item.attachmentSummary }}</div>
        </template>
        <template #item.status="{ item }">
          <v-chip size="x-small" :color="statusColor(item.status)" variant="tonal">{{ item.status }}</v-chip>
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
import type { GroupBroadcastLogFilter } from '@/composables/use-group-manager';

const props = defineProps<{
  items: any[];
  total: number;
  campaigns: any[];
  accounts: any[];
  loading: boolean;
  filters: GroupBroadcastLogFilter;
}>();

const emit = defineEmits<{ (e: 'reload'): void; (e: 'export'): void }>();

const pageModel = computed({ get: () => props.filters.page ?? 1, set: (v: number) => { props.filters.page = v; } });
const limitModel = computed({ get: () => props.filters.limit ?? 25, set: (v: number) => { props.filters.limit = v; } });

const headers = [
  { title: 'Thời gian', key: 'sentAt', width: 155 },
  { title: 'Chiến dịch', key: 'campaignName', width: 190 },
  { title: 'Tài khoản gửi', key: 'accountName', width: 170 },
  { title: 'ID nhóm', key: 'groupId', width: 165 },
  { title: 'Tên nhóm', key: 'groupName', minWidth: 190 },
  { title: 'Nội dung & Đính kèm', key: 'messageContent', minWidth: 240 },
  { title: 'Trạng thái', key: 'status', width: 130 },
  { title: 'Chi tiết thực tế', key: 'actualResult', minWidth: 210 },
  { title: 'Nguyên nhân lỗi', key: 'errorMessage', minWidth: 190 },
];

const campaignOptions = computed(() => props.campaigns.map((c) => ({ title: c.name, value: c.id })));
const accountOptions = computed(() => props.accounts.map((a) => ({ title: a.displayName || a.zaloUid || a.id, value: a.id })));
const statusOptions = [
  { title: 'SUCCESS · Đã gửi', value: 'SUCCESS' },
  { title: 'FAILED · Thất bại', value: 'FAILED' },
  { title: 'SKIPPED · Bỏ qua', value: 'SKIPPED' },
  { title: 'PROCESSING · Đang gửi', value: 'PROCESSING' },
];

function applyFilters() { props.filters.page = 1; emit('reload'); }
function resetFilters() {
  props.filters.q = '';
  props.filters.campaignId = '';
  props.filters.accountId = '';
  props.filters.groupId = '';
  props.filters.status = '';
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
function statusColor(s: string) {
  if (s === 'SUCCESS') return 'success';
  if (s === 'FAILED') return 'error';
  if (s === 'PROCESSING') return 'primary';
  return 'default';
}
</script>

<style scoped>
.gm-bl-root { width: 100%; max-width: 100%; min-width: 0; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.gm-bl-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.gm-bl-table :deep(.v-table__wrapper) { overflow-x: auto; max-width: 100%; }
.gm-bl-table :deep(table) { min-width: 1620px; }
.gm-msg-cell { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
