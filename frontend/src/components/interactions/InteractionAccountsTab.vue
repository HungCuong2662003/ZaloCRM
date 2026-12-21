<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <v-card variant="outlined">
    <div class="d-flex align-center gap-2 px-5 py-4 border-b flex-wrap">
      <div>
        <div class="text-subtitle-1 font-weight-bold text-slate-900">Danh sách tài khoản Zalo được cấp quyền</div>
        <div class="text-caption text-medium-emphasis">
          Lịch sử tương tác dùng chung giữa mọi tài khoản — chọn nhiều tài khoản để phân bổ chiến dịch mà không gửi trùng.
        </div>
      </div>
      <v-spacer />
      <v-btn variant="outlined" size="small" prepend-icon="mdi-select-all" @click="selectAll">
        Chọn tất cả
      </v-btn>
      <v-btn variant="outlined" size="small" :disabled="!selectedAccountIds.length" @click="clearSelection">
        Bỏ chọn tất cả
      </v-btn>
      <v-btn
        color="primary"
        size="small"
        prepend-icon="mdi-rocket-launch-outline"
        :disabled="!selectedAccountIds.length"
        @click="emit('createCampaignFromAccounts', [...selectedAccountIds])"
      >
        Tạo chiến dịch từ {{ selectedAccountIds.length }} nick đã chọn
      </v-btn>
    </div>

    <v-data-table
      v-model="selectedAccountIds"
      :headers="headers"
      :items="accounts"
      :loading="loading"
      item-value="id"
      show-select
      density="comfortable"
    >
      <template #item.displayName="{ item }">
        <div class="font-weight-semibold">{{ item.displayName || 'Chưa đặt tên' }}</div>
        <div class="text-caption text-medium-emphasis">{{ item.phone || '—' }}</div>
      </template>
      <template #item.zaloUid="{ item }">
        <span class="num text-caption">{{ item.zaloUid || '—' }}</span>
      </template>
      <template #item.status="{ item }">
        <v-chip size="small" :color="item.status === 'connected' ? 'success' : 'error'" variant="tonal">
          {{ item.status === 'connected' ? 'Đang kết nối' : 'Ngoại tuyến' }}
        </v-chip>
      </template>
      <template #item.totalInteractions="{ item }">
        <span class="num font-weight-bold">{{ (item.totalInteractions ?? 0).toLocaleString('vi-VN') }}</span>
      </template>
      <template #item.successCount="{ item }">
        <span class="num text-success font-weight-bold">{{ (item.successCount ?? 0).toLocaleString('vi-VN') }}</span>
      </template>
      <template #item.failedCount="{ item }">
        <span class="num text-error font-weight-bold">{{ (item.failedCount ?? 0).toLocaleString('vi-VN') }}</span>
      </template>
      <template #item.skippedCount="{ item }">
        <span class="num text-medium-emphasis">{{ (item.skippedCount ?? 0).toLocaleString('vi-VN') }}</span>
      </template>
    </v-data-table>
  </v-card>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{
  accounts: any[];
  loading: boolean;
  modelValue: string[];
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', ids: string[]): void;
  (e: 'createCampaignFromAccounts', ids: string[]): void;
}>();

const selectedAccountIds = computed({
  get: () => props.modelValue,
  set: (v: string[]) => emit('update:modelValue', v),
});

const headers = [
  { title: 'Tên tài khoản', key: 'displayName' },
  { title: 'UID Zalo', key: 'zaloUid' },
  { title: 'Trạng thái kết nối', key: 'status' },
  { title: 'Tổng tương tác', key: 'totalInteractions', align: 'end' as const },
  { title: 'Thành công', key: 'successCount', align: 'end' as const },
  { title: 'Thất bại', key: 'failedCount', align: 'end' as const },
  { title: 'Bỏ qua', key: 'skippedCount', align: 'end' as const },
];

function selectAll() {
  emit('update:modelValue', props.accounts.map((a) => a.id));
}
function clearSelection() {
  emit('update:modelValue', []);
}
</script>

<style scoped>
.gap-2 { gap: 8px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
</style>
