<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-3 im-root">
    <!-- Bộ lọc kết hợp (13 điều kiện) -->
    <v-card variant="outlined" class="pa-4">
      <div class="im-filter-grid">
        <v-text-field
          v-model="filters.q"
          label="Tìm UID / Họ tên / SĐT / Ghi chú"
          prepend-inner-icon="mdi-magnify"
          clearable
          hide-details
          @keyup.enter="applyFilters"
        />
        <v-select
          v-model="filters.preset"
          :items="presetOptions"
          label="Nhóm trạng thái nhanh"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.sourceGroupId"
          :items="groupOptions"
          label="Nhóm nguồn"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.accountId"
          :items="accountOptions"
          label="Tài khoản thực hiện"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.consentStatus"
          :items="consentOptions"
          label="Đồng ý liên hệ"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.friendStatus"
          :items="friendOptions"
          label="Trạng thái kết bạn"
          clearable
          hide-details
        />
        <v-select
          v-model="filters.messageStatus"
          :items="messageOptions"
          label="Trạng thái nhắn tin"
          clearable
          hide-details
        />
        <v-text-field
          v-model="filters.dateFrom"
          type="date"
          label="Từ ngày"
          hide-details
        />
        <v-text-field
          v-model="filters.dateTo"
          type="date"
          label="Đến ngày"
          hide-details
        />
      </div>

      <div class="im-filter-bar mt-3">
        <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="applyFilters">
          Áp dụng lọc
        </v-btn>
        <v-btn variant="outlined" @click="resetFilters">Đặt lại</v-btn>
        <v-spacer />
        <v-chip color="primary" variant="tonal">
          Tổng khớp bộ lọc: <b class="ml-1">{{ total.toLocaleString('vi-VN') }}</b>
        </v-chip>
        <v-btn variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('export')">
          Xuất Excel
        </v-btn>
      </div>
    </v-card>

    <!-- Hành động hàng loạt -->
    <v-card variant="outlined">
      <div class="d-flex align-center gap-2 px-4 py-3 border-b flex-wrap">
        <span class="text-body-2 font-weight-medium">
          Đã chọn <b class="text-primary">{{ selectedIds.length }}</b> thành viên
        </span>
        <v-spacer />
        <v-btn
          size="small"
          color="success"
          variant="tonal"
          prepend-icon="mdi-check-decagram-outline"
          :disabled="!selectedIds.length || actionLoading"
          @click="emit('bulkConsent', { memberIds: selectedIds, consentStatus: 'consented' })"
        >
          Đánh dấu Đồng ý liên hệ
        </v-btn>
        <v-btn
          size="small"
          variant="outlined"
          :disabled="!selectedIds.length || actionLoading"
          @click="emit('bulkConsent', { memberIds: selectedIds, consentStatus: 'not_consented' })"
        >
          Chưa đồng ý
        </v-btn>
        <v-btn
          size="small"
          color="error"
          variant="tonal"
          prepend-icon="mdi-cancel"
          :disabled="!selectedIds.length || actionLoading"
          @click="emit('bulkConsent', { memberIds: selectedIds, consentStatus: 'opt_out' })"
        >
          Từ chối nhận liên hệ
        </v-btn>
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
        class="im-table"
        @update:options="onTableOptions"
      >
        <template #item.stt="{ item }">
          <span class="num text-caption">{{ item.stt }}</span>
        </template>
        <template #item.zaloUid="{ item }">
          <span class="num text-caption font-weight-medium">{{ item.zaloUid }}</span>
        </template>
        <template #item.fullName="{ item }">
          <div class="font-weight-medium">{{ item.fullName }}</div>
          <div v-if="item.zaloName && item.zaloName !== item.fullName" class="text-caption text-medium-emphasis">
            {{ item.zaloName }}
          </div>
        </template>
        <template #item.phone="{ item }">
          <span v-if="item.phone" class="num text-caption text-no-wrap">{{ item.phone }}</span>
          <span v-else class="text-caption text-medium-emphasis" title="Không có quyền truy cập SĐT từ Zalo">—</span>
        </template>
        <template #item.sourceGroups="{ item }">
          <div class="d-flex flex-wrap align-center gap-1 im-source-groups">
            <v-chip
              v-for="sg in (item.sourceGroups || []).slice(0, 2)"
              :key="sg.groupId"
              size="x-small"
              variant="tonal"
              color="primary"
              class="im-group-chip"
              :title="sg.name"
            >
              <span class="im-chip-text">{{ sg.name }}</span>
            </v-chip>
            <v-menu v-if="(item.sourceGroups || []).length > 2" :close-on-content-click="false" max-width="340">
              <template #activator="{ props: menuProps }">
                <v-chip
                  v-bind="menuProps"
                  size="x-small"
                  variant="outlined"
                  color="primary"
                  class="cursor-pointer"
                >
                  +{{ item.sourceGroups.length - 2 }} nhóm
                </v-chip>
              </template>
              <v-card class="pa-3" elevation="4">
                <div class="text-caption font-weight-bold mb-2">
                  Tất cả nhóm nguồn ({{ item.sourceGroups.length }})
                </div>
                <div class="d-flex flex-wrap gap-1 im-popover-groups">
                  <v-chip
                    v-for="sg in item.sourceGroups"
                    :key="sg.groupId"
                    size="x-small"
                    variant="tonal"
                    color="primary"
                  >
                    {{ sg.name }}
                  </v-chip>
                </div>
              </v-card>
            </v-menu>
          </div>
        </template>
        <template #item.firstCrawledAt="{ item }">
          <span class="text-caption text-no-wrap">{{ fmtDate(item.firstCrawledAt) }}</span>
        </template>
        <template #item.consentStatus="{ item }">
          <v-chip size="x-small" :color="consentColor(item.consentStatus)" variant="tonal">
            {{ consentLabel(item.consentStatus) }}
          </v-chip>
        </template>
        <template #item.friendStatus="{ item }">
          <div class="d-flex align-center gap-1">
            <v-chip size="x-small" :color="friendColor(item.friendStatus)" variant="tonal">
              {{ friendLabel(item.friendStatus) }}
            </v-chip>
            <v-btn
              v-if="item.friendStatus === 'manual_required'"
              size="x-small"
              color="warning"
              variant="outlined"
              @click="openManualFriendDialog(item)"
            >
              Xác nhận KB
            </v-btn>
          </div>
        </template>
        <template #item.messageStatus="{ item }">
          <v-chip size="x-small" :color="messageColor(item.messageStatus)" variant="tonal">
            {{ messageLabel(item.messageStatus) }}
          </v-chip>
        </template>
        <template #item.lastInteractedAccountName="{ item }">
          <span class="text-caption">{{ item.lastInteractedAccountName || '—' }}</span>
        </template>
        <template #item.lastInteractedAt="{ item }">
          <span class="text-caption text-no-wrap">{{ fmtDate(item.lastInteractedAt) }}</span>
        </template>
        <template #item.interactionCount="{ item }">
          <span class="num font-weight-bold">{{ item.interactionCount ?? 0 }}</span>
        </template>
        <template #item.lastResult="{ item }">
          <v-chip v-if="item.lastResult" size="x-small" :color="resultColor(item.lastResult)" variant="tonal">
            {{ item.lastResult }}
          </v-chip>
          <span v-else class="text-caption text-medium-emphasis">—</span>
        </template>
        <template #item.lastErrorMessage="{ item }">
          <span class="text-caption text-error" style="max-width: 200px; display: inline-block;">
            {{ item.lastErrorMessage || '—' }}
          </span>
        </template>
        <template #item.note="{ item }">
          <div class="d-flex align-center gap-1">
            <span class="text-caption text-truncate" style="max-width: 140px;">{{ item.note || '—' }}</span>
            <v-btn icon="mdi-pencil-outline" size="x-small" variant="text" @click="openEditNote(item)" />
          </div>
        </template>
      </v-data-table-server>
    </v-card>

    <!-- Dialog sửa ghi chú & trạng thái -->
    <v-dialog v-model="noteDialog.show" max-width="460">
      <v-card>
        <v-card-title>Cập nhật thành viên: {{ noteDialog.item?.fullName }}</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-select
            v-model="noteDialog.consentStatus"
            :items="consentOptions"
            label="Trạng thái đồng ý nhận liên hệ"
            hide-details
          />
          <v-textarea v-model="noteDialog.note" label="Ghi chú" rows="3" hide-details />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="noteDialog.show = false">Hủy</v-btn>
          <v-btn color="primary" :loading="actionLoading" @click="saveNote">Lưu</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Dialog xác nhận thủ công gửi kết bạn -->
    <v-dialog v-model="manualDialog.show" max-width="460">
      <v-card>
        <v-card-title>Xác nhận gửi lời mời kết bạn thủ công</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert type="warning" variant="tonal" density="compact">
            Thao tác kết bạn cần người dùng xác nhận trực tiếp trước khi gửi lời mời qua tài khoản Zalo đang kết nối.
          </v-alert>
          <div class="text-body-2">
            Người nhận: <b>{{ manualDialog.item?.fullName }}</b> ({{ manualDialog.item?.zaloUid }})
          </div>
          <v-select
            v-model="manualDialog.accountId"
            :items="connectedAccountOptions"
            label="Chọn tài khoản Zalo gửi kết bạn"
            hide-details
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="manualDialog.show = false">Hủy</v-btn>
          <v-btn
            color="primary"
            :disabled="!manualDialog.accountId"
            :loading="actionLoading"
            @click="confirmManualFriend"
          >
            Xác nhận &amp; Gửi kết bạn
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { InteractionMemberFilter } from '@/composables/use-zalo-interactions';

const props = defineProps<{
  items: any[];
  total: number;
  sourceGroups: any[];
  accounts: any[];
  loading: boolean;
  actionLoading: boolean;
  filters: InteractionMemberFilter;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'export'): void;
  (e: 'bulkConsent', payload: { memberIds: string[]; consentStatus: 'not_consented' | 'consented' | 'opt_out' }): void;
  (e: 'updateMember', payload: { id: string; data: Record<string, any> }): void;
}>();

const selectedIds = ref<string[]>([]);
const pageModel = computed({
  get: () => props.filters.page ?? 1,
  set: (v: number) => { props.filters.page = v; },
});
const limitModel = computed({
  get: () => props.filters.limit ?? 25,
  set: (v: number) => { props.filters.limit = v; },
});

watch(() => props.items, () => {
  selectedIds.value = [];
});

const headers = [
  { title: 'STT', key: 'stt', sortable: false, width: 64 },
  { title: 'UID Zalo', key: 'zaloUid', sortable: true, width: 170 },
  { title: 'Họ và tên', key: 'fullName', sortable: false, minWidth: 180 },
  { title: 'SĐT', key: 'phone', sortable: false, width: 130 },
  { title: 'Nhóm nguồn', key: 'sourceGroups', sortable: false, minWidth: 200 },
  { title: 'Ngày thu thập', key: 'firstCrawledAt', sortable: true, width: 150 },
  { title: 'Đồng ý liên hệ', key: 'consentStatus', sortable: true, width: 150 },
  { title: 'Kết bạn', key: 'friendStatus', sortable: true, width: 150 },
  { title: 'Nhắn tin', key: 'messageStatus', sortable: true, width: 140 },
  { title: 'TK đã tương tác', key: 'lastInteractedAccountName', sortable: false, width: 160 },
  { title: 'Tương tác gần nhất', key: 'lastInteractedAt', sortable: true, width: 155 },
  { title: 'Số lần', key: 'interactionCount', sortable: true, width: 90 },
  { title: 'Kết quả', key: 'lastResult', sortable: true, width: 130 },
  { title: 'Nguyên nhân lỗi', key: 'lastErrorMessage', sortable: false, minWidth: 180 },
  { title: 'Ghi chú', key: 'note', sortable: false, minWidth: 170 },
];

const presetOptions = [
  { title: 'Tất cả thành viên', value: 'all' },
  { title: 'Chưa thực hiện thao tác', value: 'unprocessed' },
  { title: 'Chưa kết bạn', value: 'not_friend' },
  { title: 'Đã kết bạn', value: 'friend' },
  { title: 'Chưa nhắn tin', value: 'not_messaged' },
  { title: 'Đã nhắn tin', value: 'messaged' },
  { title: 'Chờ xác nhận', value: 'pending' },
  { title: 'Thao tác thất bại', value: 'failed' },
  { title: 'Chưa đồng ý nhận liên hệ', value: 'not_consented' },
  { title: 'Từ chối nhận liên hệ', value: 'opt_out' },
];
const consentOptions = [
  { title: 'Chưa đồng ý', value: 'not_consented' },
  { title: 'Đã đồng ý', value: 'consented' },
  { title: 'Từ chối (Opt-out)', value: 'opt_out' },
];
const friendOptions = [
  { title: 'Chưa kết bạn', value: 'not_friend' },
  { title: 'Chờ xác nhận', value: 'pending' },
  { title: 'Đã là bạn', value: 'friend' },
  { title: 'Cần xác nhận thủ công', value: 'manual_required' },
  { title: 'Thất bại', value: 'failed' },
];
const messageOptions = [
  { title: 'Chưa nhắn tin', value: 'not_sent' },
  { title: 'Đang chờ', value: 'pending' },
  { title: 'Đã nhắn tin', value: 'sent' },
  { title: 'Thất bại', value: 'failed' },
  { title: 'Bỏ qua', value: 'skipped' },
];

const groupOptions = computed(() =>
  props.sourceGroups.map((g) => ({ title: g.name || g.groupId, value: g.groupId })),
);
const accountOptions = computed(() =>
  props.accounts.map((a) => ({ title: a.displayName || a.zaloUid || a.id, value: a.id })),
);
const connectedAccountOptions = computed(() =>
  props.accounts
    .filter((a) => a.status === 'connected')
    .map((a) => ({ title: `${a.displayName || a.zaloUid} (Online)`, value: a.id })),
);

function applyFilters() {
  props.filters.page = 1;
  emit('reload');
}
function resetFilters() {
  props.filters.q = '';
  props.filters.preset = 'all';
  props.filters.consentStatus = '';
  props.filters.friendStatus = '';
  props.filters.messageStatus = '';
  props.filters.lastResult = '';
  props.filters.sourceGroupId = '';
  props.filters.accountId = '';
  props.filters.dateFrom = '';
  props.filters.dateTo = '';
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

const noteDialog = reactive({
  show: false,
  item: null as any | null,
  consentStatus: 'not_consented',
  note: '',
});
function openEditNote(item: any) {
  noteDialog.item = item;
  noteDialog.consentStatus = item.consentStatus;
  noteDialog.note = item.note || '';
  noteDialog.show = true;
}
function saveNote() {
  if (!noteDialog.item) return;
  emit('updateMember', {
    id: noteDialog.item.id,
    data: { consentStatus: noteDialog.consentStatus, note: noteDialog.note },
  });
  noteDialog.show = false;
}

const manualDialog = reactive({ show: false, item: null as any | null, accountId: '' });
function openManualFriendDialog(item: any) {
  manualDialog.item = item;
  manualDialog.accountId = connectedAccountOptions.value[0]?.value || '';
  manualDialog.show = true;
}
function confirmManualFriend() {
  if (!manualDialog.item || !manualDialog.accountId) return;
  emit('updateMember', {
    id: manualDialog.item.id,
    data: { confirmManualFriendAccountId: manualDialog.accountId },
  });
  manualDialog.show = false;
}

function fmtDate(val?: string | null) {
  if (!val) return '—';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('vi-VN');
}
function consentColor(s: string) {
  return s === 'consented' ? 'success' : s === 'opt_out' ? 'error' : 'warning';
}
function consentLabel(s: string) {
  if (s === 'consented') return 'Đã đồng ý';
  if (s === 'opt_out') return 'Từ chối';
  return 'Chưa đồng ý';
}
function friendColor(s: string) {
  if (s === 'friend') return 'success';
  if (s === 'pending' || s === 'manual_required') return 'warning';
  if (s === 'failed') return 'error';
  return 'default';
}
function friendLabel(s: string) {
  if (s === 'friend') return 'Đã là bạn';
  if (s === 'pending') return 'Chờ xác nhận';
  if (s === 'manual_required') return 'Cần xác nhận';
  if (s === 'failed') return 'Thất bại';
  return 'Chưa kết bạn';
}
function messageColor(s: string) {
  if (s === 'sent') return 'success';
  if (s === 'pending') return 'warning';
  if (s === 'failed') return 'error';
  return 'default';
}
function messageLabel(s: string) {
  if (s === 'sent') return 'Đã nhắn';
  if (s === 'pending') return 'Đang chờ';
  if (s === 'failed') return 'Thất bại';
  if (s === 'skipped') return 'Bỏ qua';
  return 'Chưa nhắn';
}
function resultColor(s: string) {
  if (s === 'SUCCESS') return 'success';
  if (s === 'FAILED' || s === 'OPT_OUT') return 'error';
  if (s === 'MANUAL_REQUIRED' || s === 'NOT_CONSENTED' || s === 'PROCESSING') return 'warning';
  return 'default';
}
</script>

<style scoped>
.im-root {
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.gap-1 { gap: 4px; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.im-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 10px;
}
.im-filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.im-table :deep(.v-table__wrapper) {
  overflow-x: auto;
  max-width: 100%;
}
.im-table :deep(table) { min-width: 1860px; }
.im-table :deep(th) { white-space: nowrap; }
.im-source-groups { max-width: 250px; }
.im-group-chip { max-width: 175px; }
.im-chip-text {
  display: inline-block;
  max-width: 155px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.im-popover-groups {
  max-height: 280px;
  overflow-y: auto;
}
.cursor-pointer { cursor: pointer; }
</style>
