<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <div class="gm-kpi-grid">
      <button
        v-for="kpi in kpiCards"
        :key="kpi.key"
        type="button"
        class="mstat gm-kpi-btn"
        :data-tone="kpi.tone"
        @click="emit('drilldown', kpi.filter)"
      >
        <div class="gm-kpi-top">
          <div class="mv num">{{ (stats.kpis?.[kpi.key] ?? 0).toLocaleString('vi-VN') }}</div>
          <span class="gm-kpi-ico"><v-icon size="17">{{ kpi.icon }}</v-icon></span>
        </div>
        <div class="ml">{{ kpi.label }}</div>
      </button>
    </div>

    <div class="gm-sum-grid">
      <v-card variant="outlined">
        <div class="px-4 py-3 border-b d-flex align-center">
          <span class="text-subtitle-2 font-weight-bold">Thống kê thao tác nhóm</span>
          <v-spacer />
          <v-btn size="x-small" variant="outlined" prepend-icon="mdi-refresh" :loading="loading" @click="emit('reload')">Làm mới</v-btn>
        </div>
        <v-table density="compact">
          <thead>
            <tr>
              <th>Loại thao tác</th>
              <th>Kết quả</th>
              <th class="text-right">Số lượt</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!stats.actionSummary?.length">
              <td colspan="3" class="text-center text-caption text-medium-emphasis py-4">Chưa có lịch sử thao tác</td>
            </tr>
            <tr v-for="(row, i) in stats.actionSummary" :key="i">
              <td class="text-caption font-weight-medium">{{ row.actionType }}</td>
              <td><v-chip size="x-small" :color="row.result === 'SUCCESS' ? 'success' : row.result === 'FAILED' ? 'error' : 'default'" variant="tonal">{{ row.result }}</v-chip></td>
              <td class="text-right num font-weight-bold">{{ row.count }}</td>
            </tr>
          </tbody>
        </v-table>
      </v-card>

      <v-card variant="outlined">
        <div class="px-4 py-3 border-b font-weight-bold text-subtitle-2">Thống kê gửi thông báo nhóm</div>
        <v-table density="compact">
          <thead>
            <tr>
              <th>Trạng thái</th>
              <th class="text-right">Số lượt</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!stats.broadcastSummary?.length">
              <td colspan="2" class="text-center text-caption text-medium-emphasis py-4">Chưa có lượt gửi thông báo nào</td>
            </tr>
            <tr v-for="(row, i) in stats.broadcastSummary" :key="i">
              <td><v-chip size="x-small" :color="row.status === 'SUCCESS' ? 'success' : row.status === 'FAILED' ? 'error' : 'default'" variant="tonal">{{ row.status }}</v-chip></td>
              <td class="text-right num font-weight-bold">{{ row.count }}</td>
            </tr>
          </tbody>
        </v-table>
      </v-card>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ stats: any; loading: boolean }>();
const emit = defineEmits<{ (e: 'reload'): void; (e: 'drilldown', filter: Record<string, any>): void }>();

const kpiCards = [
  { key: 'uniqueGroups', label: 'Tổng số nhóm duy nhất', icon: 'mdi-account-group-outline', tone: 'blue', filter: { preset: 'all' } },
  { key: 'totalMemberships', label: 'Tổng số lượt tham gia nhóm', icon: 'mdi-account-multiple-check-outline', tone: 'blue', filter: { preset: 'all' } },
  { key: 'allowed', label: 'Nhóm được phép nhắn tin', icon: 'mdi-message-check-outline', tone: 'green', filter: { preset: 'allowed' } },
  { key: 'restricted', label: 'Nhóm không được phép nhắn tin', icon: 'mdi-message-off-outline', tone: 'red', filter: { preset: 'restricted' } },
  { key: 'unknownPermission', label: 'Nhóm chưa xác định quyền nhắn', icon: 'mdi-help-circle-outline', tone: 'amber', filter: { preset: 'unknown_perm' } },
  { key: 'notificationEnabled', label: 'Nhóm đang bật thông báo', icon: 'mdi-bell-ring-outline', tone: 'blue', filter: { preset: 'unmuted' } },
  { key: 'notificationMuted', label: 'Nhóm đã tắt thông báo', icon: 'mdi-bell-off-outline', tone: 'amber', filter: { preset: 'muted' } },
  { key: 'crawled', label: 'Nhóm đã crawl thành viên', icon: 'mdi-database-check-outline', tone: 'green', filter: { preset: 'crawled' } },
  { key: 'uncrawled', label: 'Nhóm chưa crawl thành viên', icon: 'mdi-database-clock-outline', tone: 'slate', filter: { preset: 'uncrawled' } },
  { key: 'consented', label: 'Nhóm đồng ý nhận thông báo', icon: 'mdi-check-decagram-outline', tone: 'green', filter: { preset: 'consented' } },
];
</script>

<style scoped>
.gap-4 { gap: 16px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.gm-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(195px, 1fr)); gap: 12px; }
.gm-kpi-btn {
  text-align: left;
  cursor: pointer;
  border-top: 3px solid #cbd5e1;
  transition: border-color .14s ease, background .14s ease, transform .14s ease;
}
.gm-kpi-btn[data-tone="blue"] { border-top-color: #1786be; }
.gm-kpi-btn[data-tone="green"] { border-top-color: #12b76a; }
.gm-kpi-btn[data-tone="amber"] { border-top-color: #f5a524; }
.gm-kpi-btn[data-tone="red"] { border-top-color: #f04438; }
.gm-kpi-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.gm-kpi-ico {
  width: 30px; height: 30px; border-radius: 8px;
  background: #f1f5f9; color: #334155;
  display: inline-flex; align-items: center; justify-content: center;
}
.gm-kpi-btn[data-tone="blue"] .gm-kpi-ico { background: #e0f2fe; color: #0c4a6e; }
.gm-kpi-btn[data-tone="green"] .gm-kpi-ico { background: #dcfce7; color: #166534; }
.gm-kpi-btn[data-tone="amber"] .gm-kpi-ico { background: #fef3c7; color: #92400e; }
.gm-kpi-btn[data-tone="red"] .gm-kpi-ico { background: #fee2e2; color: #991b1b; }
.gm-kpi-btn:hover { background: var(--brand-softer, #f2f8fc); transform: translateY(-1px); }
.gm-sum-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 14px; }
</style>
