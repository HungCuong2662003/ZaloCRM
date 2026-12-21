<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-3 gm-list-root">
    <!-- Bộ lọc kết hợp nhiều điều kiện -->
    <v-card variant="outlined" class="pa-4">
      <div class="gm-filter-grid">
        <v-text-field
          v-model="filters.q"
          label="Tìm tên nhóm hoặc ID nhóm"
          prepend-inner-icon="mdi-magnify"
          clearable
          hide-details
          @keyup.enter="applyFilters"
        />
        <v-select
          v-model="filters.preset"
          :items="presetOptions"
          label="Bộ lọc nhanh"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.accountIds"
          :items="accountOptions"
          label="Tài khoản Zalo (nhiều nick)"
          multiple
          chips
          closable-chips
          clearable
          hide-details
        />
        <v-select
          v-model="filters.messagePermission"
          :items="permissionOptions"
          label="Quyền nhắn tin"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.notificationStatus"
          :items="notificationOptions"
          label="Trạng thái thông báo"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.crawlStatus"
          :items="crawlOptions"
          label="Trạng thái crawl TV"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.role"
          :items="roleOptions"
          label="Vai trò trong nhóm"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.membershipStatus"
          :items="membershipOptions"
          label="Trạng thái thành viên"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.notifyConsent"
          :items="consentOptions"
          label="Đồng ý nhận thông báo"
          clearable
          hide-details
        />
        <div class="gm-range-pair">
          <v-text-field
            v-model="filters.minMembers"
            type="number"
            min="0"
            label="TV từ"
            hide-details
          />
          <v-text-field
            v-model="filters.maxMembers"
            type="number"
            min="0"
            label="TV đến"
            hide-details
          />
        </div>
      </div>

      <div class="gm-filter-bar mt-3">
        <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="applyFilters">
          Áp dụng lọc
        </v-btn>
        <v-btn variant="outlined" @click="resetFilters">Đặt lại</v-btn>
        <v-spacer />
        <v-chip color="primary" variant="tonal">
          Khớp bộ lọc: <b class="ml-1">{{ total.toLocaleString('vi-VN') }}</b>
          <span class="ml-1 text-caption">({{ uniqueGroupsCount.toLocaleString('vi-VN') }} nhóm duy nhất)</span>
        </v-chip>
        <v-btn variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('export')">
          Xuất Excel
        </v-btn>
      </div>
    </v-card>

    <!-- Tiến trình xử lý nền mới nhất -->
    <v-card v-if="latestBatchJob" variant="outlined" class="pa-3 gm-job-banner">
      <div class="d-flex align-center gap-2 flex-wrap">
        <v-chip size="small" :color="jobStateColor(latestBatchJob.state)" variant="tonal">
          {{ jobStateLabel(latestBatchJob.state) }}
        </v-chip>
        <span class="text-body-2 font-weight-bold">
          Tác vụ: {{ actionLabel(latestBatchJob.actionType) }}
        </span>
        <span class="text-caption text-medium-emphasis">
          Đã xử lý <b>{{ latestBatchJob.processedCount }}/{{ latestBatchJob.totalCount }}</b> ·
          <span class="text-success font-weight-semibold">OK {{ latestBatchJob.successCount }}</span> ·
          <span class="text-error font-weight-semibold">Lỗi {{ latestBatchJob.failedCount }}</span> ·
          Bỏ qua {{ latestBatchJob.skippedCount }}
        </span>
        <v-spacer />
        <v-btn
          v-if="latestBatchJob.state === 'running' || latestBatchJob.state === 'queued'"
          size="small"
          color="warning"
          variant="outlined"
          prepend-icon="mdi-pause"
          :loading="actionLoading"
          @click="emit('controlJob', { id: latestBatchJob.id, action: 'pause' })"
        >
          Tạm dừng
        </v-btn>
        <v-btn
          v-if="latestBatchJob.state === 'paused'"
          size="small"
          color="primary"
          prepend-icon="mdi-play"
          :loading="actionLoading"
          @click="emit('controlJob', { id: latestBatchJob.id, action: 'resume' })"
        >
          Tiếp tục
        </v-btn>
        <v-btn
          v-if="['queued', 'running', 'paused'].includes(latestBatchJob.state)"
          size="small"
          color="error"
          variant="outlined"
          prepend-icon="mdi-stop"
          :loading="actionLoading"
          @click="emit('controlJob', { id: latestBatchJob.id, action: 'stop' })"
        >
          Dừng tác vụ
        </v-btn>
      </div>
      <v-progress-linear
        :model-value="jobPct(latestBatchJob)"
        color="primary"
        height="6"
        rounded
        class="mt-2"
      />
      <div v-if="latestBatchJob.lastError" class="text-caption text-error mt-1">
        {{ latestBatchJob.lastError }}
      </div>
    </v-card>

    <!-- Thanh chọn & thao tác hàng loạt -->
    <v-card variant="outlined">
      <div class="gm-bulk-bar px-4 py-3 border-b">
        <div class="d-flex align-center gap-2 flex-wrap">
          <span class="text-body-2 font-weight-medium">
            Đã chọn <b class="text-primary">{{ selectedIds.length.toLocaleString('vi-VN') }}</b> nhóm
          </span>
          <v-btn size="x-small" variant="outlined" @click="selectCurrentPage">
            Chọn trang này ({{ items.length }})
          </v-btn>
          <v-btn
            size="x-small"
            variant="outlined"
            color="primary"
            :disabled="!total"
            :loading="selectingFiltered"
            @click="selectAllFiltered"
          >
            Chọn tất cả theo bộ lọc ({{ total.toLocaleString('vi-VN') }})
          </v-btn>
          <v-btn size="x-small" variant="outlined" :disabled="!selectedIds.length" @click="selectedIds = []">
            Bỏ chọn tất cả
          </v-btn>
        </div>

        <div class="d-flex align-center gap-2 flex-wrap">
          <v-btn
            size="small"
            color="primary"
            variant="tonal"
            prepend-icon="mdi-shield-check-outline"
            :disabled="!selectedIds.length || actionLoading"
            @click="runBatchAction('check_permission', selectedIds)"
          >
            Kiểm tra quyền nhắn
          </v-btn>
          <v-btn
            size="small"
            variant="outlined"
            prepend-icon="mdi-sync"
            :disabled="!selectedIds.length || actionLoading"
            @click="runBatchAction('sync_info', selectedIds)"
          >
            Đồng bộ thông tin
          </v-btn>
          <v-btn
            size="small"
            variant="outlined"
            prepend-icon="mdi-bell-off-outline"
            :disabled="!selectedIds.length || actionLoading"
            @click="runBatchAction('mute', selectedIds)"
          >
            Tắt thông báo
          </v-btn>
          <v-btn
            size="small"
            variant="outlined"
            prepend-icon="mdi-bell-ring-outline"
            :disabled="!selectedIds.length || actionLoading"
            @click="runBatchAction('unmute', selectedIds)"
          >
            Bật thông báo
          </v-btn>
          <v-btn
            size="small"
            color="success"
            variant="tonal"
            prepend-icon="mdi-check-decagram-outline"
            :disabled="!selectedIds.length || actionLoading"
            @click="emit('bulkConsent', { ids: [...selectedIds], consent: 'consented' })"
          >
            Cho phép gửi TB
          </v-btn>
          <v-btn
            size="small"
            color="primary"
            variant="flat"
            prepend-icon="mdi-send-outline"
            :disabled="!selectedIds.length"
            @click="emit('sendToSelected', [...selectedIds])"
          >
            Gửi tin nhóm chọn
          </v-btn>
          <v-btn
            size="small"
            color="error"
            variant="tonal"
            prepend-icon="mdi-exit-run"
            :disabled="!selectedIds.length || actionLoading"
            @click="openLeaveConfirm(selectedIds)"
          >
            Rời nhóm đã chọn
          </v-btn>
        </div>
      </div>

      <v-data-table-server
        v-model="selectedIds"
        v-model:page="pageModel"
        v-model:items-per-page="limitModel"
        :headers="headers"
        :items="items"
        :items-length="total"
        :loading="loading"
        item-value="id"
        show-select
        density="comfortable"
        class="gm-table"
        @update:options="onTableOptions"
      >
        <template #item.stt="{ item }">
          <span class="num text-caption">{{ item.stt }}</span>
        </template>
        <template #item.groupId="{ item }">
          <span class="num text-caption font-weight-medium">{{ item.groupId }}</span>
        </template>
        <template #item.avatarUrl="{ item }">
          <div class="gm-av-wrap">
            <img v-if="item.avatarUrl" :src="item.avatarUrl" :alt="item.groupName" class="gm-av" />
            <div v-else class="gm-av gm-av-ph">{{ initials(item.groupName) }}</div>
          </div>
        </template>
        <template #item.groupName="{ item }">
          <div class="font-weight-semibold text-slate-900">{{ item.groupName }}</div>
          <div class="d-flex align-center gap-1 flex-wrap mt-1">
            <v-chip v-if="item.isCommunity" size="x-small" color="primary" variant="tonal">Cộng đồng</v-chip>
            <v-chip
              v-if="item.notifyConsent === 'consented'"
              size="x-small"
              color="success"
              variant="tonal"
            >
              Đồng ý TB
            </v-chip>
            <v-chip
              v-else-if="item.notifyConsent === 'opt_out'"
              size="x-small"
              color="error"
              variant="tonal"
            >
              Từ chối TB
            </v-chip>
            <span v-if="item.participatingAccounts?.length > 1" class="text-caption text-medium-emphasis">
              (+{{ item.participatingAccounts.length - 1 }} nick khác cũng tham gia)
            </span>
          </div>
        </template>
        <template #item.totalMembers="{ item }">
          <span class="num font-weight-bold">{{ (item.totalMembers ?? 0).toLocaleString('vi-VN') }}</span>
        </template>
        <template #item.accountName="{ item }">
          <div class="font-weight-medium">{{ item.accountName }}</div>
          <span class="text-caption" :class="item.accountStatus === 'connected' ? 'text-success' : 'text-error'">
            {{ item.accountStatus === 'connected' ? 'Online' : 'Offline' }}
          </span>
        </template>
        <template #item.role="{ item }">
          <v-chip size="x-small" :color="roleColor(item.role)" variant="tonal">
            {{ roleLabel(item.role) }}
          </v-chip>
        </template>
        <template #item.messagePermission="{ item }">
          <v-chip size="x-small" :color="permColor(item.messagePermission)" variant="tonal">
            {{ permLabel(item.messagePermission) }}
          </v-chip>
        </template>
        <template #item.notificationStatus="{ item }">
          <v-chip size="x-small" :color="notifColor(item.notificationStatus)" variant="tonal">
            {{ notifLabel(item.notificationStatus) }}
          </v-chip>
        </template>
        <template #item.membershipStatus="{ item }">
          <v-chip size="x-small" :color="memberColor(item.membershipStatus)" variant="tonal">
            {{ memberLabel(item.membershipStatus) }}
          </v-chip>
        </template>
        <template #item.crawlStatus="{ item }">
          <v-chip size="x-small" :color="item.crawlStatus === 'crawled' ? 'success' : 'default'" variant="tonal">
            {{ item.crawlStatus === 'crawled' ? `Đã crawl (${item.crawledMemberCount || 0})` : 'Chưa crawl' }}
          </v-chip>
        </template>
        <template #item.lastSyncedAt="{ item }">
          <span class="text-caption text-no-wrap">{{ fmtDate(item.lastSyncedAt) }}</span>
        </template>
        <template #item.actions="{ item }">
          <div class="d-flex align-center gap-1">
            <v-btn
              icon="mdi-shield-check-outline"
              size="x-small"
              variant="text"
              title="Kiểm tra quyền nhắn tin"
              @click="runBatchAction('check_permission', [item.id])"
            />
            <v-btn
              :icon="item.notificationStatus === 'muted' ? 'mdi-bell-ring-outline' : 'mdi-bell-off-outline'"
              size="x-small"
              variant="text"
              :title="item.notificationStatus === 'muted' ? 'Bật thông báo' : 'Tắt thông báo'"
              @click="runBatchAction(item.notificationStatus === 'muted' ? 'unmute' : 'mute', [item.id])"
            />
            <v-btn
              icon="mdi-sync"
              size="x-small"
              variant="text"
              title="Đồng bộ thông tin nhóm"
              @click="runBatchAction('sync_info', [item.id])"
            />
            <v-btn
              v-if="item.membershipStatus === 'active'"
              icon="mdi-exit-run"
              size="x-small"
              variant="text"
              color="error"
              title="Rời nhóm (tài khoản này)"
              @click="openLeaveConfirm([item.id], [item])"
            />
          </div>
        </template>
      </v-data-table-server>
    </v-card>

    <!-- Hộp thoại xác nhận rời nhóm: liệt kê rõ nhóm và tài khoản bị ảnh hưởng -->
    <v-dialog v-model="leaveDialog.show" max-width="620">
      <v-card>
        <v-card-title class="d-flex align-center gap-2 text-error">
          <v-icon color="error">mdi-alert-outline</v-icon>
          Xác nhận rời {{ leaveDialog.ids.length }} nhóm đã chọn
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert type="warning" variant="tonal" density="compact">
            Thao tác chỉ rời đúng <b>tài khoản Zalo</b> tương ứng ở danh sách dưới đây. Hồ sơ nhóm chung và lịch sử crawl cũ vẫn được giữ nguyên; các nhóm không chọn sẽ không bị ảnh hưởng.
          </v-alert>
          <div class="gm-leave-preview">
            <div v-for="row in leaveDialog.previewRows" :key="row.id" class="gm-leave-item">
              <div>
                <div class="font-weight-semibold text-body-2">{{ row.groupName }}</div>
                <div class="text-caption text-medium-emphasis">ID: {{ row.groupId }}</div>
              </div>
              <v-chip size="x-small" color="primary" variant="tonal">{{ row.accountName }}</v-chip>
            </div>
            <div v-if="leaveDialog.extraCount > 0" class="text-caption text-medium-emphasis pt-2">
              … và <b>{{ leaveDialog.extraCount }}</b> mục khác trong vùng đã chọn.
            </div>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="leaveDialog.show = false">Hủy</v-btn>
          <v-btn color="error" variant="flat" :loading="actionLoading" @click="confirmLeave">
            Xác nhận rời {{ leaveDialog.ids.length }} nhóm
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { GroupListFilter } from '@/composables/use-group-manager';

const props = defineProps<{
  items: any[];
  total: number;
  uniqueGroupsCount: number;
  accounts: any[];
  batchJobs: any[];
  loading: boolean;
  actionLoading: boolean;
  filters: GroupListFilter;
  onFetchFilteredIds: (filters: GroupListFilter) => Promise<string[]>;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'export'): void;
  (e: 'runBatch', payload: { actionType: 'leave' | 'mute' | 'unmute' | 'sync_info' | 'check_permission'; ids: string[]; confirmed?: boolean }): void;
  (e: 'controlJob', payload: { id: string; action: 'pause' | 'resume' | 'stop' }): void;
  (e: 'bulkConsent', payload: { ids: string[]; consent: 'consented' | 'not_consented' | 'opt_out' }): void;
  (e: 'sendToSelected', ids: string[]): void;
}>();

const selectedIds = ref<string[]>([]);
const selectingFiltered = ref(false);

const pageModel = computed({
  get: () => props.filters.page ?? 1,
  set: (v: number) => { props.filters.page = v; },
});
const limitModel = computed({
  get: () => props.filters.limit ?? 25,
  set: (v: number) => { props.filters.limit = v; },
});

const latestBatchJob = computed(() => props.batchJobs[0] ?? null);

const headers = [
  { title: 'STT', key: 'stt', sortable: false, width: 62 },
  { title: 'Ảnh', key: 'avatarUrl', sortable: false, width: 64 },
  { title: 'ID nhóm', key: 'groupId', sortable: true, width: 175 },
  { title: 'Tên nhóm', key: 'groupName', sortable: true, minWidth: 230 },
  { title: 'Thành viên', key: 'totalMembers', sortable: true, width: 115, align: 'end' as const },
  { title: 'Tài khoản tham gia', key: 'accountName', sortable: false, width: 185 },
  { title: 'Vai trò', key: 'role', sortable: false, width: 130 },
  { title: 'Quyền nhắn tin', key: 'messagePermission', sortable: false, width: 150 },
  { title: 'Thông báo', key: 'notificationStatus', sortable: false, width: 145 },
  { title: 'Trạng thái TV', key: 'membershipStatus', sortable: false, width: 135 },
  { title: 'Crawl TV', key: 'crawlStatus', sortable: false, width: 135 },
  { title: 'Đồng bộ gần nhất', key: 'lastSyncedAt', sortable: true, width: 155 },
  { title: 'Thao tác', key: 'actions', sortable: false, width: 145 },
];

const presetOptions = [
  { title: 'Tất cả nhóm', value: 'all' },
  { title: 'Nhóm được phép nhắn tin', value: 'allowed' },
  { title: 'Nhóm không được phép nhắn tin', value: 'restricted' },
  { title: 'Nhóm chưa xác định quyền nhắn', value: 'unknown_perm' },
  { title: 'Nhóm đang bật thông báo', value: 'unmuted' },
  { title: 'Nhóm đã tắt thông báo', value: 'muted' },
  { title: 'Nhóm đã crawl thành viên', value: 'crawled' },
  { title: 'Nhóm chưa crawl thành viên', value: 'uncrawled' },
  { title: 'Nhóm đồng ý nhận thông báo', value: 'consented' },
];
const permissionOptions = [
  { title: 'Được phép nhắn tin', value: 'allowed' },
  { title: 'Không được phép nhắn', value: 'restricted' },
  { title: 'Chưa xác định', value: 'unknown' },
];
const notificationOptions = [
  { title: 'Đang bật thông báo', value: 'enabled' },
  { title: 'Đã tắt thông báo', value: 'muted' },
  { title: 'Chưa xác định', value: 'unknown' },
];
const crawlOptions = [
  { title: 'Đã crawl thành viên', value: 'crawled' },
  { title: 'Chưa crawl thành viên', value: 'uncrawled' },
];
const roleOptions = [
  { title: 'Trưởng nhóm', value: 'owner' },
  { title: 'Phó nhóm', value: 'deputy' },
  { title: 'Thành viên', value: 'member' },
  { title: 'Chưa rõ', value: 'unknown' },
];
const membershipOptions = [
  { title: 'Đang tham gia', value: 'active' },
  { title: 'Đã rời nhóm', value: 'left' },
  { title: 'Tất cả trạng thái', value: 'all' },
];
const consentOptions = [
  { title: 'Đã đồng ý nhận thông báo', value: 'consented' },
  { title: 'Chưa đồng ý', value: 'not_consented' },
  { title: 'Từ chối nhận thông báo', value: 'opt_out' },
];
const accountOptions = computed(() =>
  props.accounts.map((a) => ({
    title: `${a.displayName || a.zaloUid || a.id} (${a.status === 'connected' ? 'Online' : 'Offline'})`,
    value: a.id,
  })),
);

function applyFilters() {
  props.filters.page = 1;
  emit('reload');
}
function resetFilters() {
  props.filters.q = '';
  props.filters.preset = 'all';
  props.filters.messagePermission = '';
  props.filters.notificationStatus = '';
  props.filters.crawlStatus = '';
  props.filters.role = '';
  props.filters.membershipStatus = 'active';
  props.filters.notifyConsent = '';
  props.filters.accountIds = [];
  props.filters.minMembers = '';
  props.filters.maxMembers = '';
  props.filters.page = 1;
  emit('reload');
}
function onTableOptions(opts: { page: number; itemsPerPage: number; sortBy?: Array<{ key: string; order: 'asc' | 'desc' }> }) {
  props.filters.page = opts.page;
  props.filters.limit = opts.itemsPerPage;
  const sort = opts.sortBy?.[0];
  if (sort) {
    props.filters.sortBy = sort.key;
    props.filters.sortDir = sort.order;
  }
  emit('reload');
}

function selectCurrentPage() {
  const merged = new Set(selectedIds.value);
  for (const it of props.items) merged.add(it.id);
  selectedIds.value = Array.from(merged);
}

async function selectAllFiltered() {
  selectingFiltered.value = true;
  try {
    selectedIds.value = await props.onFetchFilteredIds(props.filters);
  } finally {
    selectingFiltered.value = false;
  }
}

function runBatchAction(actionType: 'leave' | 'mute' | 'unmute' | 'sync_info' | 'check_permission', ids: string[]) {
  if (!ids.length) return;
  emit('runBatch', { actionType, ids });
}

const leaveDialog = reactive({
  show: false,
  ids: [] as string[],
  previewRows: [] as Array<{ id: string; groupId: string; groupName: string; accountName: string }>,
  extraCount: 0,
});

function openLeaveConfirm(ids: string[], explicitRows?: any[]) {
  const itemMap = new Map(props.items.map((it) => [it.id, it]));
  const rows = (explicitRows ?? ids.map((id) => itemMap.get(id)).filter(Boolean)).slice(0, 20);
  leaveDialog.ids = [...ids];
  leaveDialog.previewRows = rows.map((r) => ({
    id: r.id,
    groupId: r.groupId,
    groupName: r.groupName,
    accountName: r.accountName,
  }));
  leaveDialog.extraCount = Math.max(0, ids.length - rows.length);
  leaveDialog.show = true;
}

function confirmLeave() {
  emit('runBatch', { actionType: 'leave', ids: leaveDialog.ids, confirmed: true });
  leaveDialog.show = false;
}

function initials(name?: string) {
  const w = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return 'N';
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return `${w[0][0]}${w[w.length - 1][0]}`.toUpperCase();
}
function fmtDate(val?: string | null) {
  if (!val) return '—';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('vi-VN');
}
function roleLabel(r: string) {
  if (r === 'owner') return 'Trưởng nhóm';
  if (r === 'deputy') return 'Phó nhóm';
  if (r === 'member') return 'Thành viên';
  return 'Chưa rõ';
}
function roleColor(r: string) {
  if (r === 'owner') return 'primary';
  if (r === 'deputy') return 'success';
  return 'default';
}
function permLabel(p: string) {
  if (p === 'allowed') return 'Được phép nhắn';
  if (p === 'restricted') return 'Khóa (chỉ QTV)';
  return 'Chưa xác định';
}
function permColor(p: string) {
  if (p === 'allowed') return 'success';
  if (p === 'restricted') return 'error';
  return 'warning';
}
function notifLabel(n: string) {
  if (n === 'enabled') return 'Đang bật TB';
  if (n === 'muted') return 'Đã tắt TB';
  return 'Chưa xác định';
}
function notifColor(n: string) {
  if (n === 'enabled') return 'primary';
  if (n === 'muted') return 'warning';
  return 'default';
}
function memberLabel(m: string) {
  if (m === 'active') return 'Đang tham gia';
  if (m === 'left') return 'Đã rời';
  if (m === 'removed') return 'Bị mời ra';
  return 'Chưa rõ';
}
function memberColor(m: string) {
  if (m === 'active') return 'success';
  if (m === 'left' || m === 'removed') return 'error';
  return 'default';
}
function actionLabel(a: string) {
  const map: Record<string, string> = {
    leave: 'Rời nhóm',
    mute: 'Tắt thông báo',
    unmute: 'Bật thông báo',
    sync_info: 'Đồng bộ thông tin',
    check_permission: 'Kiểm tra quyền nhắn tin',
  };
  return map[a] ?? a;
}
function jobStateLabel(s: string) {
  const map: Record<string, string> = {
    queued: 'Đang chờ',
    running: 'Đang xử lý',
    paused: 'Tạm dừng',
    stopped: 'Đã dừng',
    completed: 'Hoàn thành',
    failed: 'Lỗi',
  };
  return map[s] ?? s;
}
function jobStateColor(s: string) {
  if (s === 'running' || s === 'queued') return 'primary';
  if (s === 'completed') return 'success';
  if (s === 'paused') return 'warning';
  if (s === 'failed' || s === 'stopped') return 'error';
  return 'default';
}
function jobPct(j: any) {
  if (!j?.totalCount) return 0;
  return Math.min(100, Math.round((j.processedCount / j.totalCount) * 100));
}
</script>

<style scoped>
.gm-list-root {
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.gap-1 { gap: 4px; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.gm-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
  gap: 10px;
}
.gm-range-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.gm-filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.gm-bulk-bar {
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: #f8fafd;
}
.gm-job-banner {
  background: #f3f9fe !important;
  border-color: #bae0f5 !important;
}
.gm-table :deep(.v-table__wrapper) {
  overflow-x: auto;
  max-width: 100%;
}
.gm-table :deep(table) { min-width: 1850px; }
.gm-av-wrap { display: flex; align-items: center; }
.gm-av {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid #dbe3ee;
}
.gm-av-ph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: #e0f2fe;
  color: #0c4a6e;
  font-size: 12px;
  font-weight: 700;
}
.gm-leave-preview {
  max-height: 280px;
  overflow-y: auto;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 10px 12px;
  background: #f8fafc;
}
.gm-leave-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 0;
  border-bottom: 1px solid #e7eaf0;
}
.gm-leave-item:last-child { border-bottom: 0; }
</style>
