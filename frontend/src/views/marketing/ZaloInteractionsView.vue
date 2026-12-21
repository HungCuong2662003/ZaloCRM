<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="zi-page d-flex flex-column">
    <div class="mkt-top">
      <div>
        <div class="zi-breadcrumb">Marketing / Quản lý tương tác Zalo</div>
        <h1 class="mtt">Quản lý tương tác Zalo</h1>
        <div class="mts">
          Hồ sơ thành viên duy nhất theo UID Zalo, lịch sử dùng chung giữa mọi tài khoản, chống trùng &amp; nhật ký chiến dịch.
        </div>
      </div>
      <div class="d-flex align-center gap-2 flex-wrap">
        <v-btn size="small" variant="outlined" prepend-icon="mdi-database-sync-outline" :loading="actionLoading" @click="handleSyncLegacy">
          Đồng bộ crawl
        </v-btn>
        <v-btn size="small" variant="outlined" prepend-icon="mdi-shield-search" :loading="actionLoading" @click="openDedupeDialog">
          Kiểm tra trùng
        </v-btn>
        <v-btn size="small" variant="outlined" prepend-icon="mdi-backup-restore" @click="openBackupDialog">
          Sao lưu / Khôi phục
        </v-btn>
      </div>
    </div>

    <div class="zi-tabs-bar px-6 pt-3">
      <v-tabs v-model="activeTab" color="primary" density="comfortable">
        <v-tab value="members" prepend-icon="mdi-account-box-multiple-outline">1. Danh sách thành viên</v-tab>
        <v-tab value="accounts" prepend-icon="mdi-account-switch-outline">2. Tài khoản Zalo</v-tab>
        <v-tab value="campaigns" prepend-icon="mdi-rocket-launch-outline">3. Quản lý chiến dịch</v-tab>
        <v-tab value="logs" prepend-icon="mdi-history">4. Nhật ký tương tác</v-tab>
        <v-tab value="stats" prepend-icon="mdi-chart-box-outline">5. Thống kê</v-tab>
      </v-tabs>
    </div>

    <div class="mkt-body">
      <InteractionMembersTab
        v-if="activeTab === 'members'"
        :items="members"
        :total="membersTotal"
        :source-groups="sourceGroups"
        :accounts="accounts"
        :loading="loadingMembers"
        :action-loading="actionLoading"
        :filters="memberFilters"
        @reload="reloadMembers"
        @export="handleExportMembers"
        @bulk-consent="handleBulkConsent"
        @update-member="handleUpdateMember"
      />

      <InteractionAccountsTab
        v-else-if="activeTab === 'accounts'"
        v-model="selectedAccountIds"
        :accounts="accounts"
        :loading="loadingAccounts"
        @create-campaign-from-accounts="handleCreateFromAccounts"
      />

      <InteractionCampaignsTab
        v-else-if="activeTab === 'campaigns'"
        :campaigns="campaigns"
        :source-groups="sourceGroups"
        :accounts="accounts"
        :selected-account-ids="selectedAccountIds"
        :loading="loadingCampaigns"
        :action-loading="actionLoading"
        :on-preview="previewCampaign"
        :on-preflight="preflightCampaign"
        @reload="fetchCampaigns"
        @create="handleCreateCampaign"
        @control="handleControlCampaign"
        @remove="handleDeleteCampaign"
        @view-logs="handleViewCampaignLogs"
        @export-logs="handleExportCampaignLogs"
      />

      <InteractionLogsTab
        v-else-if="activeTab === 'logs'"
        :items="logs"
        :total="logsTotal"
        :campaigns="campaigns"
        :accounts="accounts"
        :loading="loadingLogs"
        :filters="logFilters"
        @reload="reloadLogs"
        @export="handleExportLogs"
      />

      <InteractionStatsTab
        v-else-if="activeTab === 'stats'"
        :stats="statsData"
        :loading="loadingStats"
        @reload="fetchStats"
        @drilldown="handleDrilldown"
      />
    </div>

    <!-- Modal Kiểm tra & Hợp nhất dữ liệu trùng -->
    <v-dialog v-model="dedupeDialog.show" max-width="640">
      <v-card>
        <v-card-title class="d-flex align-center gap-2">
          <v-icon color="primary">mdi-shield-search</v-icon>
          Kiểm tra &amp; Hợp nhất dữ liệu trùng UID
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <div v-if="dedupeDialog.report" class="d-flex flex-column gap-2 text-body-2">
            <div>Bản ghi crawl gốc (<code>group_members</code>): <b>{{ dedupeDialog.report.legacyTotalRows }}</b></div>
            <div>UID hợp lệ duy nhất ở dữ liệu cũ: <b>{{ dedupeDialog.report.legacyDistinctValidUids }}</b></div>
            <div>Số UID bị lặp lại nhiều dòng: <b class="text-warning">{{ dedupeDialog.report.legacyDuplicateUidsCount }}</b> (dư {{ dedupeDialog.report.legacyExtraDuplicateRows }} dòng)</div>
            <div>Bản ghi thiếu UID hợp lệ (giữ nguyên, không xóa tự động): <b>{{ dedupeDialog.report.legacyUnidentifiedRows }}</b></div>
            <div>Hồ sơ duy nhất hiện có (<code>zalo_member_profiles</code>): <b class="text-success">{{ dedupeDialog.report.currentUniqueProfiles }}</b></div>
            <div>Trùng UID trong bảng mới: <b>{{ dedupeDialog.report.profileTableDuplicateUids }}</b></div>
            <v-alert v-if="dedupeDialog.report.backupCreated" type="success" variant="tonal" density="compact">
              Đã tạo bản sao lưu trước hợp nhất: <b>{{ dedupeDialog.report.backupCreated }}</b>
            </v-alert>
          </div>
          <div v-else class="py-4 text-center text-medium-emphasis">Đang quét kiểm tra dữ liệu...</div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="dedupeDialog.show = false">Đóng</v-btn>
          <v-btn
            color="primary"
            :loading="actionLoading"
            @click="runMergeDuplicates"
          >
            Sao lưu &amp; Hợp nhất an toàn
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Modal Sao lưu / Khôi phục -->
    <v-dialog v-model="backupDialog.show" max-width="640">
      <v-card>
        <v-card-title class="d-flex align-center gap-2">
          <v-icon color="primary">mdi-backup-restore</v-icon>
          Sao lưu &amp; Khôi phục dữ liệu tương tác
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <div class="d-flex align-center">
            <span class="text-body-2 text-medium-emphasis">Snapshot được lưu an toàn tại <code>data/backups</code>.</span>
            <v-spacer />
            <v-btn color="primary" size="small" prepend-icon="mdi-content-save-plus-outline" :loading="actionLoading" @click="handleCreateBackup">
              Tạo bản sao lưu ngay
            </v-btn>
          </div>
          <v-list v-if="backups.length" density="compact" lines="two">
            <v-list-item v-for="b in backups" :key="b.filename">
              <v-list-item-title class="num text-body-2">{{ b.filename }}</v-list-item-title>
              <v-list-item-subtitle class="text-caption">
                {{ b.createdAt ? new Date(b.createdAt).toLocaleString('vi-VN') : '' }} ·
                Hồ sơ: {{ b.counts?.memberProfiles ?? 0 }} · Nhật ký: {{ b.counts?.logs ?? 0 }}
              </v-list-item-subtitle>
              <template #append>
                <v-btn size="small" variant="outlined" color="warning" :loading="actionLoading" @click="handleRestoreBackup(b.filename)">
                  Khôi phục
                </v-btn>
              </template>
            </v-list-item>
          </v-list>
          <div v-else class="text-caption text-medium-emphasis py-3">Chưa có bản sao lưu nào.</div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="backupDialog.show = false">Đóng</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-snackbar v-model="snack.show" :color="snack.color" timeout="3500" location="bottom end">
      {{ snack.message }}
    </v-snackbar>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import {
  useZaloInteractions,
  type InteractionLogFilter,
  type InteractionMemberFilter,
} from '@/composables/use-zalo-interactions';
import InteractionMembersTab from '@/components/interactions/InteractionMembersTab.vue';
import InteractionAccountsTab from '@/components/interactions/InteractionAccountsTab.vue';
import InteractionCampaignsTab from '@/components/interactions/InteractionCampaignsTab.vue';
import InteractionLogsTab from '@/components/interactions/InteractionLogsTab.vue';
import InteractionStatsTab, { type DrilldownTarget } from '@/components/interactions/InteractionStatsTab.vue';

const {
  members,
  membersTotal,
  sourceGroups,
  accounts,
  campaigns,
  logs,
  logsTotal,
  statsData,
  backups,
  loadingMembers,
  loadingAccounts,
  loadingCampaigns,
  loadingLogs,
  loadingStats,
  actionLoading,
  fetchMembers,
  updateMember,
  bulkConsent,
  exportMembersExcel,
  fetchAccounts,
  fetchCampaigns,
  previewCampaign,
  createCampaign,
  deleteCampaign,
  preflightCampaign,
  controlCampaign,
  fetchLogs,
  exportLogsExcel,
  fetchStats,
  syncLegacy,
  auditDuplicates,
  fetchBackups,
  createBackup,
  restoreBackup,
} = useZaloInteractions();

type TabKey = 'members' | 'accounts' | 'campaigns' | 'logs' | 'stats';
const activeTab = ref<TabKey>('members');
const selectedAccountIds = ref<string[]>([]);

const memberFilters = reactive<InteractionMemberFilter>({
  q: '',
  preset: 'all',
  consentStatus: '',
  friendStatus: '',
  messageStatus: '',
  lastResult: '',
  sourceGroupId: '',
  accountId: '',
  dateFrom: '',
  dateTo: '',
  page: 1,
  limit: 25,
  sortBy: 'lastCrawledAt',
  sortDir: 'desc',
});

const logFilters = reactive<InteractionLogFilter>({
  q: '',
  campaignId: '',
  accountId: '',
  status: '',
  actionType: '',
  sourceGroupId: '',
  dateFrom: '',
  dateTo: '',
  page: 1,
  limit: 25,
});

const dedupeDialog = reactive({ show: false, report: null as any | null });
const backupDialog = reactive({ show: false });
const snack = reactive({ show: false, message: '', color: 'success' });

function notify(message: string, color = 'success') {
  snack.message = message;
  snack.color = color;
  snack.show = true;
}

async function reloadMembers() {
  await fetchMembers(memberFilters);
}
async function reloadLogs() {
  await fetchLogs(logFilters);
}

watch(activeTab, async (tab) => {
  if (tab === 'members') await reloadMembers();
  else if (tab === 'accounts') await fetchAccounts();
  else if (tab === 'campaigns') await Promise.all([fetchCampaigns(), fetchAccounts(), reloadMembers()]);
  else if (tab === 'logs') await Promise.all([reloadLogs(), fetchCampaigns(), fetchAccounts()]);
  else if (tab === 'stats') await fetchStats();
});

let campaignPollTimer: ReturnType<typeof setInterval> | null = null;
function startCampaignPolling() {
  stopCampaignPolling();
  campaignPollTimer = setInterval(async () => {
    const hasRunning = campaigns.value.some((c) => c.state === 'running');
    if (hasRunning && activeTab.value === 'campaigns') {
      await fetchCampaigns();
    }
  }, 2500);
}
function stopCampaignPolling() {
  if (campaignPollTimer) {
    clearInterval(campaignPollTimer);
    campaignPollTimer = null;
  }
}

onMounted(async () => {
  await Promise.all([reloadMembers(), fetchAccounts()]);
  startCampaignPolling();
});
onBeforeUnmount(stopCampaignPolling);

async function handleSyncLegacy() {
  try {
    const res = await syncLegacy();
    await reloadMembers();
    notify(`Đã đồng bộ ${res.legacyRowsScanned} dòng cũ -> ${res.uniqueMembersTotal} thành viên duy nhất`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Đồng bộ dữ liệu cũ thất bại', 'error');
  }
}

async function handleExportMembers() {
  try {
    await exportMembersExcel(memberFilters);
    notify('Đã xuất file Excel danh sách thành viên');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

async function handleBulkConsent(payload: { memberIds: string[]; consentStatus: 'not_consented' | 'consented' | 'opt_out' }) {
  try {
    const res = await bulkConsent(payload);
    await reloadMembers();
    notify(`Đã cập nhật trạng thái liên hệ cho ${res.updated ?? 0} thành viên`);
  } catch {
    notify('Cập nhật thất bại', 'error');
  }
}

async function handleUpdateMember(payload: { id: string; data: Record<string, any> }) {
  try {
    await updateMember(payload.id, payload.data);
    await reloadMembers();
    notify('Đã cập nhật thông tin thành viên');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Cập nhật thất bại', 'error');
  }
}

function handleCreateFromAccounts(ids: string[]) {
  selectedAccountIds.value = ids;
  activeTab.value = 'campaigns';
}

async function handleCreateCampaign(payload: Record<string, any>) {
  try {
    await createCampaign(payload);
    notify('Đã lưu chiến dịch mới');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không lưu được chiến dịch', 'error');
  }
}

async function handleControlCampaign(payload: { id: string; action: 'start' | 'pause' | 'resume' | 'stop' }) {
  try {
    await controlCampaign(payload.id, payload.action);
    notify('Đã cập nhật trạng thái chiến dịch');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không điều khiển được chiến dịch', 'error');
  }
}

async function handleDeleteCampaign(id: string) {
  try {
    await deleteCampaign(id);
    notify('Đã xóa chiến dịch');
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Không xóa được chiến dịch', 'error');
  }
}

function handleViewCampaignLogs(campaignId: string) {
  logFilters.campaignId = campaignId;
  logFilters.page = 1;
  activeTab.value = 'logs';
}

async function handleExportCampaignLogs(campaignId: string) {
  try {
    await exportLogsExcel({ campaignId });
    notify('Đã xuất Excel nhật ký chiến dịch');
  } catch {
    notify('Xuất Excel thất bại', 'error');
  }
}

async function handleExportLogs() {
  try {
    await exportLogsExcel(logFilters);
    notify('Đã xuất Excel nhật ký tương tác');
  } catch {
    notify('Xuất Excel nhật ký thất bại', 'error');
  }
}

function handleDrilldown(target: DrilldownTarget) {
  if (target.tab === 'members') {
    memberFilters.preset = 'all';
    memberFilters.consentStatus = '';
    memberFilters.friendStatus = '';
    memberFilters.messageStatus = '';
    memberFilters.sourceGroupId = '';
    memberFilters.accountId = '';
    Object.assign(memberFilters, target.memberFilters ?? {});
    memberFilters.page = 1;
    activeTab.value = 'members';
  } else {
    logFilters.campaignId = '';
    logFilters.accountId = '';
    logFilters.status = '';
    logFilters.actionType = '';
    logFilters.sourceGroupId = '';
    logFilters.dateFrom = '';
    logFilters.dateTo = '';
    Object.assign(logFilters, target.logFilters ?? {});
    logFilters.page = 1;
    activeTab.value = 'logs';
  }
}

async function openDedupeDialog() {
  dedupeDialog.report = null;
  dedupeDialog.show = true;
  dedupeDialog.report = await auditDuplicates(true);
}

async function runMergeDuplicates() {
  dedupeDialog.report = await auditDuplicates(false);
  await reloadMembers();
  notify('Đã tạo backup và hợp nhất dữ liệu trùng an toàn');
}

async function openBackupDialog() {
  backupDialog.show = true;
  await fetchBackups();
}

async function handleCreateBackup() {
  const b = await createBackup();
  notify(`Đã tạo sao lưu ${b.filename}`);
}

async function handleRestoreBackup(filename: string) {
  try {
    await restoreBackup(filename);
    await reloadMembers();
    notify(`Đã khôi phục dữ liệu từ ${filename}`);
  } catch (err: any) {
    notify(err?.response?.data?.error || 'Khôi phục thất bại', 'error');
  }
}
</script>

<style scoped>
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.zi-page {
  background: var(--surface-2, #f7f9fc);
  min-height: 100%;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  overflow-x: hidden;
}
.zi-page .mkt-top {
  max-width: 100%;
  padding: 16px 24px;
}
.zi-page .mkt-body {
  padding: 18px 24px 28px;
  min-width: 0;
  max-width: 100%;
}
.zi-breadcrumb {
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
  margin-bottom: 2px;
}
.mkt-top .mts {
  color: #475569;
}
.zi-tabs-bar {
  background: var(--surface, #ffffff);
  border-bottom: 1px solid var(--line, #e7eaf0);
  max-width: 100%;
}
.zi-tabs-bar :deep(.v-tab:not(.v-tab--selected)) {
  color: #334155;
  opacity: 1;
}
</style>
