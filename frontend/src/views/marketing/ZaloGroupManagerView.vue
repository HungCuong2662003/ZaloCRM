<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="gm-page d-flex flex-column">
    <div class="mkt-top">
      <div>
        <div class="gm-breadcrumb">Marketing / Quản lý nhóm Zalo</div>
        <h1 class="mtt">Quản lý nhóm Zalo</h1>
        <div class="mts">
          Quản lý nhóm đa tài khoản, kiểm tra quyền nhắn tin từ metadata Zalo, tắt/bật thông báo, rời nhóm có kiểm soát &amp; gửi thông báo nhóm.
        </div>
      </div>
      <div class="d-flex align-center gap-2 flex-wrap">
        <v-btn variant="outlined" prepend-icon="mdi-database-sync-outline" :loading="actionLoading" @click="handleBackfill">
          Nạp từ dữ liệu crawl
        </v-btn>
        <v-btn color="primary" variant="flat" prepend-icon="mdi-cloud-sync-outline" :loading="actionLoading" @click="handleSyncFromZalo">
          Đồng bộ nhóm từ Zalo
        </v-btn>
      </div>
    </div>

    <div class="gm-tabs-bar px-6 pt-3">
      <v-tabs v-model="activeTab" color="primary" density="comfortable">
        <v-tab value="groups" prepend-icon="mdi-format-list-checks">1. Danh sách nhóm</v-tab>
        <v-tab value="broadcast" prepend-icon="mdi-bullhorn-outline">2. Gửi tin nhắn nhóm</v-tab>
        <v-tab value="actionLogs" prepend-icon="mdi-clipboard-text-clock-outline">3. Nhật ký thao tác</v-tab>
        <v-tab value="broadcastLogs" prepend-icon="mdi-history">4. Lịch sử gửi tin</v-tab>
        <v-tab value="stats" prepend-icon="mdi-chart-box-outline">5. Thống kê nhóm</v-tab>
      </v-tabs>
    </div>

    <div class="mkt-body">
      <GroupManagerListTab
        v-if="activeTab === 'groups'"
        :items="groups"
        :total="groupsTotal"
        :unique-groups-count="uniqueGroupsCount"
        :accounts="accounts"
        :batch-jobs="batchJobs"
        :loading="loadingGroups"
        :action-loading="actionLoading"
        :filters="groupFilters"
        :on-fetch-filtered-ids="fetchFilteredGroupIds"
        @reload="reloadGroups"
        @export="handleExportGroups"
        @run-batch="handleRunBatch"
        @control-job="handleControlBatchJob"
        @bulk-consent="handleBulkConsent"
        @send-to-selected="handleSendToSelected"
      />

      <GroupManagerBroadcastTab
        v-else-if="activeTab === 'broadcast'"
        :campaigns="broadcasts"
        :accounts="accounts"
        :selected-group-ids="broadcastTargetIds"
        :loading="loadingBroadcasts"
        :action-loading="actionLoading"
        :on-preview="previewBroadcast"
        @reload="fetchBroadcasts"
        @create="handleCreateBroadcast"
        @control="handleControlBroadcast"
        @remove="handleDeleteBroadcast"
        @view-logs="handleViewBroadcastLogs"
        @export-logs="handleExportSingleBroadcastLogs"
        @clear-selected-groups="broadcastTargetIds = []"
      />

      <GroupManagerActionLogsTab
        v-else-if="activeTab === 'actionLogs'"
        :items="actionLogs"
        :total="actionLogsTotal"
        :accounts="accounts"
        :loading="loadingActionLogs"
        :filters="actionLogFilters"
        @reload="reloadActionLogs"
        @export="handleExportActionLogs"
      />

      <GroupManagerBroadcastLogsTab
        v-else-if="activeTab === 'broadcastLogs'"
        :items="broadcastLogs"
        :total="broadcastLogsTotal"
        :campaigns="broadcasts"
        :accounts="accounts"
        :loading="loadingBroadcastLogs"
        :filters="broadcastLogFilters"
        @reload="reloadBroadcastLogs"
        @export="handleExportBroadcastLogs"
      />

      <GroupManagerStatsTab
        v-else-if="activeTab === 'stats'"
        :stats="statsData"
        :loading="loadingStats"
        @reload="fetchStats"
        @drilldown="handleStatsDrilldown"
      />
    </div>

    <v-snackbar v-model="snack.show" :color="snack.color" timeout="3500" location="bottom end">
      {{ snack.message }}
    </v-snackbar>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  useGroupManager,
  type GroupActionLogFilter,
  type GroupBroadcastLogFilter,
  type GroupListFilter,
} from '@/composables/use-group-manager';
import GroupManagerListTab from '@/components/group-manager/GroupManagerListTab.vue';
import GroupManagerBroadcastTab from '@/components/group-manager/GroupManagerBroadcastTab.vue';
import GroupManagerActionLogsTab from '@/components/group-manager/GroupManagerActionLogsTab.vue';
import GroupManagerBroadcastLogsTab from '@/components/group-manager/GroupManagerBroadcastLogsTab.vue';
import GroupManagerStatsTab from '@/components/group-manager/GroupManagerStatsTab.vue';

const {
  groups,
  groupsTotal,
  uniqueGroupsCount,
  accounts,
  batchJobs,
  actionLogs,
  actionLogsTotal,
  broadcasts,
  broadcastLogs,
  broadcastLogsTotal,
  statsData,
  loadingGroups,
  loadingBroadcasts,
  loadingActionLogs,
  loadingBroadcastLogs,
  loadingStats,
  actionLoading,
  fetchGroups,
  fetchFilteredGroupIds,
  exportGroupsExcel,
  syncFromZalo,
  backfillFromCrawl,
  bulkGroupConsent,
  fetchBatchJobs,
  createBatchJob,
  controlBatchJob,
  fetchActionLogs,
  exportActionLogsExcel,
  fetchStats,
  fetchBroadcasts,
  previewBroadcast,
  createBroadcast,
  controlBroadcast,
  deleteBroadcast,
  fetchBroadcastLogs,
  exportBroadcastLogsExcel,
} = useGroupManager();

type TabKey = 'groups' | 'broadcast' | 'actionLogs' | 'broadcastLogs' | 'stats';
const activeTab = ref<TabKey>('groups');
const broadcastTargetIds = ref<string[]>([]);

const groupFilters = reactive<GroupListFilter>({
  q: '',
  preset: 'all',
  messagePermission: '',
  notificationStatus: '',
  crawlStatus: '',
  role: '',
  membershipStatus: 'active',
  notifyConsent: '',
  accountIds: [],
  minMembers: '',
  maxMembers: '',
  page: 1,
  limit: 25,
  sortBy: 'lastSyncedAt',
  sortDir: 'desc',
});

const actionLogFilters = reactive<GroupActionLogFilter>({
  q: '', accountId: '', groupId: '', actionType: '', result: '', dateFrom: '', dateTo: '', page: 1, limit: 25,
});

const broadcastLogFilters = reactive<GroupBroadcastLogFilter>({
  q: '', campaignId: '', accountId: '', groupId: '', status: '', dateFrom: '', dateTo: '', page: 1, limit: 25,
});

const snack = reactive({ show: false, message: '', color: 'success' });
function notify(message: string, color = 'success') {
  snack.message = message;
  snack.color = color;
  snack.show = true;
}

async function reloadGroups() { await fetchGroups(groupFilters); }
async function reloadActionLogs() { await fetchActionLogs(actionLogFilters); }
async function reloadBroadcastLogs() { await fetchBroadcastLogs(broadcastLogFilters); }

watch(activeTab, async (tab) => {
  if (tab === 'groups') await Promise.all([reloadGroups(), fetchBatchJobs()]);
  else if (tab === 'broadcast') await fetchBroadcasts();
  else if (tab === 'actionLogs') await reloadActionLogs();
  else if (tab === 'broadcastLogs') await Promise.all([reloadBroadcastLogs(), fetchBroadcasts()]);
  else if (tab === 'stats') await fetchStats();
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
onMounted(async () => {
  await Promise.all([reloadGroups(), fetchBatchJobs()]);
  pollTimer = setInterval(async () => {
    const jobActive = batchJobs.value.some((j) => j.state === 'queued' || j.state === 'running');
    const campActive = broadcasts.value.some((c) => c.state === 'running');
    if (jobActive && activeTab.value === 'groups') {
      await Promise.all([fetchBatchJobs(), reloadGroups()]);
    }
    if (campActive && activeTab.value === 'broadcast') {
      await fetchBroadcasts();
    }
  }, 2500);
});
onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer);
});

async function handleSyncFromZalo() {
  try {
    const accountIds = groupFilters.accountIds?.length ? groupFilters.accountIds : undefined;
    const res = await syncFromZalo(accountIds);
    await Promise.all([reloadGroups(), fetchStats()]);
    notify(`Đã đồng bộ ${res.totalSynced ?? 0} lượt nhóm từ các tài khoản Zalo`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Đồng bộ nhóm thất bại', 'error');
  }
}

async function handleBackfill() {
  try {
    const res = await backfillFromCrawl();
    await reloadGroups();
    notify(`Đã nạp thêm ${res.linkedCount ?? 0} liên kết nhóm từ dữ liệu crawl cũ`);
  } catch {
    notify('Không nạp được dữ liệu crawl cũ', 'error');
  }
}

async function handleExportGroups() {
  try {
    await exportGroupsExcel(groupFilters);
    notify('Đã xuất danh sách nhóm ra Excel');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

async function handleRunBatch(payload: {
  actionType: 'leave' | 'mute' | 'unmute' | 'sync_info' | 'check_permission';
  ids: string[];
  confirmed?: boolean;
}) {
  try {
    await createBatchJob({
      actionType: payload.actionType,
      accountGroupIds: payload.ids,
      confirmed: payload.confirmed,
    });
    notify(`Đã khởi chạy tác vụ nền cho ${payload.ids.length} nhóm`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không khởi chạy được tác vụ nhóm', 'error');
  }
}

async function handleControlBatchJob(payload: { id: string; action: 'pause' | 'resume' | 'stop' }) {
  try {
    await controlBatchJob(payload.id, payload.action);
    notify('Đã cập nhật trạng thái tác vụ');
  } catch {
    notify('Không điều khiển được tác vụ', 'error');
  }
}

async function handleBulkConsent(payload: { ids: string[]; consent: 'consented' | 'not_consented' | 'opt_out' }) {
  try {
    const res = await bulkGroupConsent(payload.ids, payload.consent);
    await reloadGroups();
    notify(`Đã cập nhật trạng thái nhận thông báo cho ${res.updated ?? 0} nhóm`);
  } catch {
    notify('Cập nhật trạng thái thất bại', 'error');
  }
}

function handleSendToSelected(ids: string[]) {
  broadcastTargetIds.value = ids;
  activeTab.value = 'broadcast';
}

async function handleCreateBroadcast(payload: Record<string, any>) {
  try {
    await createBroadcast(payload);
    notify('Đã lưu đợt gửi thông báo nhóm');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không tạo được đợt gửi thông báo', 'error');
  }
}

async function handleControlBroadcast(payload: { id: string; action: 'start' | 'pause' | 'resume' | 'stop' }) {
  try {
    await controlBroadcast(payload.id, payload.action);
    notify('Đã cập nhật tiến trình gửi tin nhóm');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không điều khiển được tiến trình', 'error');
  }
}

async function handleDeleteBroadcast(id: string) {
  try {
    await deleteBroadcast(id);
    notify('Đã xóa chiến dịch gửi tin nhóm');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không xóa được chiến dịch', 'error');
  }
}

function handleViewBroadcastLogs(campaignId: string) {
  broadcastLogFilters.campaignId = campaignId;
  broadcastLogFilters.page = 1;
  activeTab.value = 'broadcastLogs';
}

async function handleExportSingleBroadcastLogs(campaignId: string) {
  try {
    await exportBroadcastLogsExcel({ campaignId });
    notify('Đã xuất Excel lịch sử gửi tin');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

async function handleExportActionLogs() {
  try {
    await exportActionLogsExcel(actionLogFilters);
    notify('Đã xuất Excel nhật ký thao tác nhóm');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

async function handleExportBroadcastLogs() {
  try {
    await exportBroadcastLogsExcel(broadcastLogFilters);
    notify('Đã xuất Excel lịch sử gửi tin');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

function handleStatsDrilldown(filter: Record<string, any>) {
  groupFilters.preset = 'all';
  groupFilters.messagePermission = '';
  groupFilters.notificationStatus = '';
  groupFilters.crawlStatus = '';
  groupFilters.notifyConsent = '';
  Object.assign(groupFilters, filter);
  groupFilters.page = 1;
  activeTab.value = 'groups';
}
</script>

<style scoped>
.gap-2 { gap: 8px; }
.gm-page {
  background: var(--surface-2, #f7f9fc);
  min-height: 100%;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: hidden;
}
.gm-page .mkt-top { max-width: 100%; padding: 16px 24px; }
.gm-page .mkt-body { padding: 18px 24px 28px; min-width: 0; max-width: 100%; }
.gm-breadcrumb { font-size: 11.5px; font-weight: 600; color: #475569; margin-bottom: 2px; }
.mkt-top .mts { color: #475569; }
.gm-tabs-bar {
  background: var(--surface, #ffffff);
  border-bottom: 1px solid var(--line, #e7eaf0);
  max-width: 100%;
}
.gm-tabs-bar :deep(.v-tab:not(.v-tab--selected)) { color: #334155; opacity: 1; }
</style>
