<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <v-card variant="outlined" class="pa-4">
      <div class="d-flex align-center gap-3 flex-wrap">
        <v-text-field
          v-model="filters.q"
          label="Tìm quy tắc hoặc nội dung trả lời"
          prepend-inner-icon="mdi-magnify"
          density="compact"
          variant="outlined"
          clearable
          hide-details
          style="max-width: 300px"
          @keyup.enter="emit('reload', filters)"
        />
        <v-select
          v-model="filters.botConfigId"
          :items="scopeOptions"
          density="compact"
          variant="outlined"
          hide-details
          style="max-width: 260px"
          @update:model-value="emit('reload', filters)"
        />
        <v-btn color="primary" variant="tonal" @click="emit('reload', filters)">Lọc</v-btn>
        <v-spacer />
        <v-btn color="primary" variant="flat" prepend-icon="mdi-plus" @click="openDialog()">
          Thêm quy tắc từ khóa
        </v-btn>
      </div>
    </v-card>

    <v-card variant="outlined">
      <v-data-table
        :headers="headers"
        :items="rules"
        :loading="loading"
        item-value="id"
        density="comfortable"
        :items-per-page="15"
      >
        <template #item.priority="{ item }">
          <v-chip size="x-small" color="primary" variant="tonal">#{{ item.priority }}</v-chip>
        </template>
        <template #item.scope="{ item }">
          <v-chip size="x-small" :color="item.botConfigId ? 'warning' : 'success'" variant="tonal">
            {{ scopeLabel(item.botConfigId) }}
          </v-chip>
        </template>
        <template #item.keywords="{ item }">
          <div class="d-flex flex-wrap gap-1 py-1">
            <v-chip v-for="kw in (item.keywords || [])" :key="kw" size="x-small" variant="tonal">
              {{ kw }}
            </v-chip>
          </div>
        </template>
        <template #item.matchType="{ item }">
          <v-chip size="x-small" :color="item.matchType === 'exact' ? 'info' : 'default'" variant="tonal">
            {{ item.matchType === 'exact' ? 'Khớp chính xác' : 'Chứa từ khóa' }}
          </v-chip>
        </template>
        <template #item.replyContent="{ item }">
          <div class="kw-reply-preview">{{ item.replyContent }}</div>
        </template>
        <template #item.enabled="{ item }">
          <v-switch
            :model-value="item.enabled"
            color="success"
            density="compact"
            hide-details
            @update:model-value="(val) => emit('toggle', { id: item.id, enabled: Boolean(val) })"
          />
        </template>
        <template #item.actions="{ item }">
          <div class="d-flex gap-1">
            <v-btn size="small" variant="text" icon="mdi-pencil" title="Sửa" @click="openDialog(item)" />
            <v-btn size="small" variant="text" color="error" icon="mdi-delete-outline" title="Xóa" @click="confirmDelete(item)" />
          </div>
        </template>
      </v-data-table>
    </v-card>

    <v-dialog v-model="dialog.show" max-width="620">
      <v-card>
        <v-card-title>{{ dialog.id ? 'Sửa quy tắc từ khóa' : 'Thêm quy tắc từ khóa' }}</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert v-if="dialogError" type="error" variant="tonal" density="compact">
            {{ dialogError }}
          </v-alert>
          <v-text-field v-model="dialog.name" label="Tên quy tắc (*)" variant="outlined" density="compact" hide-details />
          <div class="kw-2col">
            <v-select
              v-model="dialog.botConfigId"
              :items="dialogScopeOptions"
              label="Áp dụng cho"
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-select
              v-model="dialog.matchType"
              :items="[
                { title: 'Chứa từ khóa', value: 'contains' },
                { title: 'Khớp chính xác', value: 'exact' },
              ]"
              label="Kiểu khớp"
              variant="outlined"
              density="compact"
              hide-details
            />
          </div>
          <v-text-field
            v-model.number="dialog.priority"
            type="number"
            min="1"
            max="9999"
            label="Thứ tự ưu tiên (số nhỏ chạy trước)"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-textarea
            v-model="dialog.keywordsText"
            label="Danh sách từ khóa (* — cách nhau dấu phẩy hoặc xuống dòng)"
            placeholder="báo giá, giá bao nhiêu, bảng giá"
            rows="2"
            variant="outlined"
            hide-details
          />
          <v-textarea
            v-model="dialog.replyContent"
            label="Nội dung trả lời tự động (*)"
            rows="4"
            variant="outlined"
            hide-details
          />
          <v-switch v-model="dialog.enabled" label="Kích hoạt quy tắc này" color="success" density="compact" hide-details />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="dialog.show = false">Hủy</v-btn>
          <v-btn color="primary" variant="flat" :loading="actionLoading" @click="submit">Lưu quy tắc</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="deleteDialog.show" max-width="420">
      <v-card>
        <v-card-title>Xác nhận xóa quy tắc</v-card-title>
        <v-card-text>
          Bạn chắc chắn muốn xóa quy tắc từ khóa <b>{{ deleteDialog.name }}</b>?
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="deleteDialog.show = false">Hủy</v-btn>
          <v-btn color="error" variant="flat" :loading="actionLoading" @click="executeDelete">Xóa quy tắc</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  rules: any[];
  bots: BotAccountRow[];
  loading: boolean;
  actionLoading: boolean;
}>();

const emit = defineEmits<{
  reload: [filters: { botConfigId?: string; q?: string }];
  save: [payload: { id?: string; data: Record<string, any> }];
  toggle: [payload: { id: string; enabled: boolean }];
  remove: [id: string];
}>();

const filters = reactive({ q: '', botConfigId: '' });

const headers = [
  { title: 'Ưu tiên', key: 'priority', width: 85 },
  { title: 'Tên quy tắc', key: 'name' },
  { title: 'Phạm vi', key: 'scope', width: 160, sortable: false },
  { title: 'Từ khóa', key: 'keywords', sortable: false },
  { title: 'Kiểu khớp', key: 'matchType', width: 135 },
  { title: 'Nội dung trả lời', key: 'replyContent', sortable: false },
  { title: 'Bật', key: 'enabled', width: 85 },
  { title: '', key: 'actions', width: 100, sortable: false },
];

const botsWithConfig = computed(() => props.bots.filter((b) => Boolean(b.botConfigId)));

const scopeOptions = computed(() => [
  { title: 'Tất cả quy tắc', value: '' },
  { title: 'Chỉ quy tắc chung toàn hệ thống', value: 'global' },
  ...botsWithConfig.value.map((b) => ({ title: `Nick: ${b.displayName}`, value: b.botConfigId! })),
]);

const dialogScopeOptions = computed(() => [
  { title: 'Dùng chung toàn hệ thống', value: '' },
  ...botsWithConfig.value.map((b) => ({ title: `Riêng nick: ${b.displayName}`, value: b.botConfigId! })),
]);

function scopeLabel(botConfigId: string | null) {
  if (!botConfigId) return 'Dùng chung';
  const bot = props.bots.find((b) => b.botConfigId === botConfigId);
  return bot ? bot.displayName : 'Riêng bot';
}

const dialogError = ref('');

const deleteDialog = reactive({
  show: false,
  id: '',
  name: '',
});

function confirmDelete(rule: any) {
  deleteDialog.id = rule.id;
  deleteDialog.name = rule.name || 'quy tắc này';
  deleteDialog.show = true;
}

function executeDelete() {
  if (deleteDialog.id) emit('remove', deleteDialog.id);
  deleteDialog.show = false;
}

const dialog = reactive({
  show: false,
  id: '',
  name: '',
  botConfigId: '',
  matchType: 'contains' as 'exact' | 'contains',
  priority: 100,
  keywordsText: '',
  replyContent: '',
  enabled: true,
});

function openDialog(rule?: any) {
  dialogError.value = '';
  if (rule) {
    dialog.id = rule.id;
    dialog.name = rule.name || '';
    dialog.botConfigId = rule.botConfigId || '';
    dialog.matchType = rule.matchType === 'exact' ? 'exact' : 'contains';
    dialog.priority = rule.priority ?? 100;
    dialog.keywordsText = Array.isArray(rule.keywords) ? rule.keywords.join(', ') : '';
    dialog.replyContent = rule.replyContent || '';
    dialog.enabled = Boolean(rule.enabled);
  } else {
    dialog.id = '';
    dialog.name = '';
    dialog.botConfigId = '';
    dialog.matchType = 'contains';
    dialog.priority = 100;
    dialog.keywordsText = '';
    dialog.replyContent = '';
    dialog.enabled = true;
  }
  dialog.show = true;
}

function submit() {
  dialogError.value = '';
  if (!dialog.name.trim()) {
    dialogError.value = 'Vui lòng nhập tên quy tắc';
    return;
  }
  const keywords = dialog.keywordsText
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!keywords.length) {
    dialogError.value = 'Vui lòng nhập ít nhất 1 từ khóa';
    return;
  }
  if (!dialog.replyContent.trim()) {
    dialogError.value = 'Vui lòng nhập nội dung trả lời tự động';
    return;
  }
  emit('save', {
    id: dialog.id || undefined,
    data: {
      name: dialog.name.trim(),
      botConfigId: dialog.botConfigId || null,
      matchType: dialog.matchType,
      priority: dialog.priority,
      keywords,
      replyContent: dialog.replyContent.trim(),
      enabled: dialog.enabled,
    },
  });
  dialog.show = false;
}
</script>

<style scoped>
.gap-1 { gap: 4px; }
.kw-2col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}
.kw-reply-preview {
  max-width: 320px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
