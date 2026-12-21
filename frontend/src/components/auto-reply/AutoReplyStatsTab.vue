<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <v-card variant="outlined" class="pa-4">
      <div class="d-flex align-center gap-3 flex-wrap">
        <v-select
          v-model="filters.accountId"
          :items="accountOptions"
          label="Lọc theo tài khoản Zalo"
          density="compact"
          variant="outlined"
          hide-details
          style="min-width: 240px; max-width: 300px"
        />
        <v-text-field v-model="filters.fromDate" type="date" label="Từ ngày" density="compact" variant="outlined" hide-details style="max-width: 170px" />
        <v-text-field v-model="filters.toDate" type="date" label="Đến ngày" density="compact" variant="outlined" hide-details style="max-width: 170px" />
        <v-btn color="primary" variant="flat" prepend-icon="mdi-chart-box-outline" :loading="loading" @click="apply">
          Cập nhật thống kê
        </v-btn>
      </div>
    </v-card>

    <div class="kpi-grid">
      <div class="mstat">
        <div class="mv num">{{ summary.totalAccounts ?? 0 }}</div>
        <div class="ml">Tổng tài khoản Zalo</div>
      </div>
      <div class="mstat">
        <div class="mv num text-success">{{ summary.activeBots ?? 0 }}</div>
        <div class="ml">Tổng bot đang hoạt động</div>
      </div>
      <div class="mstat">
        <div class="mv num text-primary">{{ summary.totalInbound ?? 0 }}</div>
        <div class="ml">Tổng tin nhắn đến</div>
      </div>
      <div class="mstat">
        <div class="mv num text-success">{{ summary.totalReplied ?? 0 }}</div>
        <div class="ml">Tổng tin đã trả lời</div>
      </div>
      <div class="mstat">
        <div class="mv num text-warning">{{ summary.totalUnreplied ?? 0 }}</div>
        <div class="ml">Hội thoại chưa trả lời</div>
      </div>
      <div class="mstat">
        <div class="mv num text-error">{{ summary.totalFailed ?? 0 }}</div>
        <div class="ml">Tổng lỗi</div>
      </div>
      <div class="mstat">
        <div class="mv num text-warning">{{ summary.needsHumanCount ?? 0 }}</div>
        <div class="ml">Hội thoại cần nhân viên</div>
      </div>
      <div class="mstat">
        <div class="mv num text-primary">${{ Number(summary.totalCostUsd ?? 0).toFixed(4) }}</div>
        <div class="ml">Tổng chi phí AI ({{ (summary.totalTokens ?? 0).toLocaleString('vi-VN') }} tok)</div>
      </div>
    </div>

    <div class="stats-2col">
      <v-card variant="outlined">
        <v-card-title class="border-b px-4 py-3 text-subtitle-1 font-weight-bold">
          Thống kê theo tài khoản Zalo
        </v-card-title>
        <v-data-table
          :headers="accHeaders"
          :items="byAccountRows"
          density="comfortable"
          :items-per-page="10"
          no-data-text="Chưa có dữ liệu thống kê theo tài khoản"
        >
          <template #item.costUsd="{ item }">
            <span>${{ Number(item.costUsd || 0).toFixed(4) }} ({{ item.tokens || 0 }} tok)</span>
          </template>
        </v-data-table>
      </v-card>

      <v-card variant="outlined">
        <v-card-title class="border-b px-4 py-3 text-subtitle-1 font-weight-bold">
          Thống kê theo ngày
        </v-card-title>
        <v-data-table
          :headers="dayHeaders"
          :items="byDayRows"
          density="comfortable"
          :items-per-page="10"
          no-data-text="Chưa có phát sinh tin nhắn bot trong khoảng thời gian này"
        />
      </v-card>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  stats: any;
  bots: BotAccountRow[];
  loading: boolean;
}>();

const emit = defineEmits<{
  reload: [filters: { accountId?: string; fromDate?: string; toDate?: string }];
}>();

const filters = reactive({ accountId: '', fromDate: '', toDate: '' });
const summary = computed(() => props.stats?.summary ?? {});
const byAccountRows = computed<Array<Record<string, any>>>(() => props.stats?.byAccount ?? []);
const byDayRows = computed<Array<Record<string, any>>>(() => props.stats?.byDay ?? []);

const accountOptions = computed(() => [
  { title: 'Tất cả tài khoản', value: '' },
  ...props.bots.map((b) => ({ title: b.displayName, value: b.accountId })),
]);

const accHeaders = [
  { title: 'Tài khoản Zalo', key: 'accountName' },
  { title: 'Tin đến', key: 'totalInbound' },
  { title: 'Đã trả lời', key: 'replied' },
  { title: 'Chuyển NV', key: 'handoff' },
  { title: 'Lỗi', key: 'failed' },
  { title: 'Chi phí AI', key: 'costUsd' },
];

const dayHeaders = [
  { title: 'Ngày', key: 'date' },
  { title: 'Tổng xử lý', key: 'total' },
  { title: 'Thành công', key: 'replied' },
  { title: 'Thất bại', key: 'failed' },
];

function apply() {
  emit('reload', { ...filters });
}
</script>

<style scoped>
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
  gap: 12px;
}
.stats-2col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
}
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
</style>
