<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <!-- 12 ô KPI bấm được (click tự lọc sang bảng tương ứng) -->
    <div class="is-kpi-grid">
      <button
        v-for="kpi in kpiCards"
        :key="kpi.key"
        type="button"
        class="mstat is-kpi-btn"
        :data-tone="kpi.tone"
        @click="emit('drilldown', kpi.target)"
      >
        <div class="is-kpi-top">
          <div class="mv num">{{ (stats.kpis?.[kpi.key] ?? 0).toLocaleString('vi-VN') }}</div>
          <span class="is-kpi-ico"><v-icon size="17">{{ kpi.icon }}</v-icon></span>
        </div>
        <div class="ml">{{ kpi.label }}</div>
      </button>
    </div>

    <!-- Phân tích 5 chiều -->
    <div class="is-breakdowns-grid">
      <v-card v-for="section in breakdownSections" :key="section.title" variant="outlined">
        <div class="px-4 py-3 border-b font-weight-bold text-subtitle-2">{{ section.title }}</div>
        <v-table density="compact">
          <thead>
            <tr>
              <th>Phân loại</th>
              <th class="text-right">Tổng</th>
              <th class="text-right">OK</th>
              <th class="text-right">Lỗi</th>
              <th class="text-right">Bỏ qua</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!section.rows.length">
              <td colspan="5" class="text-center text-caption text-medium-emphasis py-4">Chưa có dữ liệu</td>
            </tr>
            <tr
              v-for="row in section.rows.slice(0, 12)"
              :key="row.key"
              class="is-click-row"
              @click="emit('drilldown', section.makeTarget(row.key))"
            >
              <td class="text-caption font-weight-medium">{{ row.label }}</td>
              <td class="text-right num text-caption font-weight-bold">{{ row.total }}</td>
              <td class="text-right num text-caption text-success">{{ row.success }}</td>
              <td class="text-right num text-caption text-error">{{ row.failed }}</td>
              <td class="text-right num text-caption text-medium-emphasis">{{ row.skipped }}</td>
            </tr>
          </tbody>
        </v-table>
      </v-card>
    </div>

    <!-- Thống kê sau mỗi lần crawl & chống trùng DB (Mục XI.5) -->
    <v-card variant="outlined">
      <div class="px-5 py-3 border-b d-flex align-center">
        <div class="text-subtitle-1 font-weight-bold">Thống kê chống trùng sau mỗi lần crawl</div>
        <v-spacer />
        <v-btn size="small" variant="outlined" prepend-icon="mdi-refresh" :loading="loading" @click="emit('reload')">
          Làm mới
        </v-btn>
      </div>
      <v-table density="comfortable">
        <thead>
          <tr>
            <th>Thời gian</th>
            <th class="text-right">Đọc được</th>
            <th class="text-right">TV mới</th>
            <th class="text-right">Đã tồn tại</th>
            <th class="text-right">Cập nhật</th>
            <th class="text-right">QH nhóm mới</th>
            <th class="text-right">Trùng bỏ qua</th>
            <th class="text-right">Bản ghi lỗi</th>
            <th class="text-right">Tổng duy nhất</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!(stats.crawlStats ?? []).length">
            <td colspan="9" class="text-center text-caption text-medium-emphasis py-6">Chưa có lịch sử crawl mới</td>
          </tr>
          <tr v-for="cs in stats.crawlStats" :key="cs.id">
            <td class="text-caption">{{ new Date(cs.createdAt).toLocaleString('vi-VN') }}</td>
            <td class="text-right num">{{ cs.totalRead }}</td>
            <td class="text-right num text-success font-weight-bold">{{ cs.newMembers }}</td>
            <td class="text-right num">{{ cs.existingMembers }}</td>
            <td class="text-right num text-primary">{{ cs.updatedMembers }}</td>
            <td class="text-right num">{{ cs.newMemberships }}</td>
            <td class="text-right num text-warning">{{ cs.duplicateSkipped }}</td>
            <td class="text-right num text-error">{{ cs.errorRecords }}</td>
            <td class="text-right num font-weight-bold">{{ cs.uniqueMembersTotal }}</td>
          </tr>
        </tbody>
      </v-table>
    </v-card>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

export type DrilldownTarget = {
  tab: 'members' | 'logs';
  memberFilters?: Record<string, any>;
  logFilters?: Record<string, any>;
};

const props = defineProps<{
  stats: any;
  loading: boolean;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'drilldown', target: DrilldownTarget): void;
}>();

const kpiCards: Array<{ key: string; label: string; icon: string; tone: string; target: DrilldownTarget }> = [
  { key: 'totalCrawledMemberships', label: 'Tổng TV đã crawl (nhóm)', icon: 'mdi-account-group-outline', tone: 'blue', target: { tab: 'members', memberFilters: { preset: 'all' } } },
  { key: 'uniqueMembers', label: 'Tổng TV duy nhất', icon: 'mdi-account-check-outline', tone: 'blue', target: { tab: 'members', memberFilters: { preset: 'all' } } },
  { key: 'uninteracted', label: 'Tổng chưa tương tác', icon: 'mdi-account-clock-outline', tone: 'slate', target: { tab: 'members', memberFilters: { preset: 'unprocessed' } } },
  { key: 'interacted', label: 'Tổng đã tương tác', icon: 'mdi-account-voice', tone: 'green', target: { tab: 'members', memberFilters: { preset: 'interacted' } } },
  { key: 'notFriend', label: 'Tổng chưa kết bạn', icon: 'mdi-account-plus-outline', tone: 'amber', target: { tab: 'members', memberFilters: { preset: 'not_friend' } } },
  { key: 'friend', label: 'Tổng đã kết bạn', icon: 'mdi-account-heart-outline', tone: 'green', target: { tab: 'members', memberFilters: { preset: 'friend' } } },
  { key: 'notMessaged', label: 'Tổng chưa nhắn tin', icon: 'mdi-message-outline', tone: 'slate', target: { tab: 'members', memberFilters: { preset: 'not_messaged' } } },
  { key: 'messaged', label: 'Tổng đã nhắn tin', icon: 'mdi-message-check-outline', tone: 'green', target: { tab: 'members', memberFilters: { preset: 'messaged' } } },
  { key: 'pending', label: 'Tổng đang chờ', icon: 'mdi-timer-sand', tone: 'amber', target: { tab: 'logs', logFilters: { status: 'PROCESSING' } } },
  { key: 'success', label: 'Tổng thành công', icon: 'mdi-check-circle-outline', tone: 'green', target: { tab: 'logs', logFilters: { status: 'SUCCESS' } } },
  { key: 'failed', label: 'Tổng thất bại', icon: 'mdi-alert-circle-outline', tone: 'red', target: { tab: 'logs', logFilters: { status: 'FAILED' } } },
  { key: 'skipped', label: 'Tổng bỏ qua', icon: 'mdi-debug-step-over', tone: 'slate', target: { tab: 'logs', logFilters: { status: 'SKIPPED' } } },
];

const breakdownSections = computed(() => [
  {
    title: 'Thống kê theo Ngày',
    rows: props.stats?.breakdowns?.byDay ?? [],
    makeTarget: (key: string): DrilldownTarget => ({ tab: 'logs', logFilters: { dateFrom: key, dateTo: key } }),
  },
  {
    title: 'Thống kê theo Nhóm nguồn',
    rows: props.stats?.breakdowns?.byGroup ?? [],
    makeTarget: (key: string): DrilldownTarget => ({ tab: 'logs', logFilters: { sourceGroupId: key === '__none__' ? '' : key } }),
  },
  {
    title: 'Thống kê theo Tài khoản',
    rows: props.stats?.breakdowns?.byAccount ?? [],
    makeTarget: (key: string): DrilldownTarget => ({ tab: 'logs', logFilters: { accountId: key === '__none__' ? '' : key } }),
  },
  {
    title: 'Thống kê theo Chiến dịch',
    rows: props.stats?.breakdowns?.byCampaign ?? [],
    makeTarget: (key: string): DrilldownTarget => ({ tab: 'logs', logFilters: { campaignId: key === '__manual__' ? '' : key } }),
  },
  {
    title: 'Thống kê theo Loại thao tác',
    rows: props.stats?.breakdowns?.byActionType ?? [],
    makeTarget: (key: string): DrilldownTarget => ({ tab: 'logs', logFilters: { actionType: key } }),
  },
]);
</script>

<style scoped>
.gap-4 { gap: 16px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.is-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
  gap: 12px;
}
.is-kpi-btn {
  text-align: left;
  cursor: pointer;
  border-top: 3px solid #cbd5e1;
  transition: border-color .14s ease, background .14s ease, transform .14s ease, box-shadow .14s ease;
}
.is-kpi-btn[data-tone="blue"] { border-top-color: #1786be; }
.is-kpi-btn[data-tone="green"] { border-top-color: #12b76a; }
.is-kpi-btn[data-tone="amber"] { border-top-color: #f5a524; }
.is-kpi-btn[data-tone="red"] { border-top-color: #f04438; }
.is-kpi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.is-kpi-ico {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: #f1f5f9;
  color: #334155;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.is-kpi-btn[data-tone="blue"] .is-kpi-ico { background: #e0f2fe; color: #0c4a6e; }
.is-kpi-btn[data-tone="green"] .is-kpi-ico { background: #dcfce7; color: #166534; }
.is-kpi-btn[data-tone="amber"] .is-kpi-ico { background: #fef3c7; color: #92400e; }
.is-kpi-btn[data-tone="red"] .is-kpi-ico { background: #fee2e2; color: #991b1b; }
.is-kpi-btn:hover {
  border-color: var(--brand, #1786be);
  background: var(--brand-softer, #f2f8fc);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
}
.is-breakdowns-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
  gap: 14px;
}
.is-click-row { cursor: pointer; }
.is-click-row:hover { background: var(--brand-softer, #f2f8fc); }
</style>
