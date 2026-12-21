<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="kb-layout">
    <!-- Cột trái: Danh sách Bộ kiến thức -->
    <v-card variant="outlined" class="kb-sidebar-card">
      <div class="d-flex align-center justify-space-between px-4 py-3 border-b">
        <span class="font-weight-bold">Bộ kiến thức</span>
        <v-btn size="small" color="primary" variant="tonal" prepend-icon="mdi-plus" @click="openKbDialog()">
          Tạo bộ
        </v-btn>
      </div>
      <v-list density="comfortable" class="pa-2">
        <v-list-item
          v-for="kb in knowledgeBases"
          :key="kb.id"
          rounded="lg"
          :active="selectedKbId === kb.id"
          color="primary"
          class="mb-1"
          @click="selectKb(kb.id)"
        >
          <v-list-item-title class="font-weight-semibold">{{ kb.name }}</v-list-item-title>
          <v-list-item-subtitle class="d-flex align-center gap-1 mt-1 flex-wrap">
            <v-chip size="x-small" :color="kb.isShared ? 'success' : 'warning'" variant="tonal">
              {{ kb.isShared ? 'Dùng chung' : (kb.botConfig?.zaloAccount?.displayName || 'Riêng bot') }}
            </v-chip>
            <v-chip size="x-small" variant="tonal">{{ kb._count?.items ?? 0 }} mục</v-chip>
          </v-list-item-subtitle>
          <template #append>
            <v-btn icon="mdi-pencil" size="x-small" variant="text" title="Sửa" @click.stop="openKbDialog(kb)" />
            <v-btn icon="mdi-delete-outline" size="x-small" variant="text" color="error" title="Xóa" @click.stop="confirmDeleteKb(kb)" />
          </template>
        </v-list-item>
        <div v-if="!knowledgeBases.length" class="pa-6 text-center text-caption text-medium-emphasis">
          Chưa có bộ kiến thức nào. Bấm "Tạo bộ" để bắt đầu.
        </div>
      </v-list>
    </v-card>

    <!-- Cột phải: Nội dung & Import file -->
    <v-card variant="outlined" class="kb-main-card">
      <div v-if="!selectedKb" class="pa-12 text-center text-medium-emphasis">
        <v-icon size="48" color="primary" class="mb-2">mdi-book-open-page-variant-outline</v-icon>
        <div class="text-subtitle-1 font-weight-semibold">Chọn hoặc tạo 1 bộ kiến thức bên trái</div>
        <div class="text-caption mt-1">Hỗ trợ thông tin doanh nghiệp, FAQ, sản phẩm/dịch vụ, bảng giá, chính sách &amp; import TXT/CSV/XLSX/PDF.</div>
      </div>

      <template v-else>
        <div class="d-flex align-center gap-2 px-5 py-3 border-b flex-wrap">
          <div>
            <div class="text-subtitle-1 font-weight-bold">{{ selectedKb.name }}</div>
            <div class="text-caption text-medium-emphasis">{{ selectedKb.description || 'Dữ liệu dùng để bot trả lời chính xác, không tự bịa.' }}</div>
          </div>
          <v-spacer />
          <v-btn size="small" variant="outlined" prepend-icon="mdi-file-upload-outline" @click="importDialog.show = true">
            Import TXT / Excel / PDF
          </v-btn>
          <v-btn size="small" color="primary" variant="flat" prepend-icon="mdi-plus" @click="openItemDialog()">
            Thêm mục kiến thức
          </v-btn>
        </div>

        <div class="d-flex align-center gap-3 px-4 py-3 border-b flex-wrap">
          <v-text-field
            v-model="itemFilters.q"
            label="Tìm tiêu đề / nội dung"
            prepend-inner-icon="mdi-magnify"
            density="compact"
            variant="outlined"
            clearable
            hide-details
            style="max-width: 280px"
            @keyup.enter="reloadItems"
          />
          <v-select
            v-model="itemFilters.category"
            :items="[{ title: 'Tất cả phân loại', value: '' }, ...categoryOptions]"
            density="compact"
            variant="outlined"
            hide-details
            style="max-width: 220px"
            @update:model-value="reloadItems"
          />
          <v-btn variant="tonal" color="primary" @click="reloadItems">Lọc</v-btn>
        </div>

        <v-data-table
          :headers="itemHeaders"
          :items="knowledgeItems"
          :loading="loading"
          item-value="id"
          density="comfortable"
          :items-per-page="12"
        >
          <template #item.category="{ item }">
            <v-chip size="x-small" color="primary" variant="tonal">{{ categoryLabel(item.category) }}</v-chip>
          </template>
          <template #item.content="{ item }">
            <div class="kb-content-preview">{{ item.content }}</div>
          </template>
          <template #item.sourceFile="{ item }">
            <span class="text-caption text-medium-emphasis">{{ item.sourceFile || 'Nhập tay' }}</span>
          </template>
          <template #item.actions="{ item }">
            <div class="d-flex gap-1">
              <v-btn size="small" variant="text" icon="mdi-pencil" title="Sửa" @click="openItemDialog(item)" />
              <v-btn size="small" variant="text" color="error" icon="mdi-delete-outline" title="Xóa" @click="confirmDeleteItem(item)" />
            </div>
          </template>
        </v-data-table>
      </template>
    </v-card>

    <!-- Dialog Bộ kiến thức -->
    <v-dialog v-model="kbDialog.show" max-width="540">
      <v-card>
        <v-card-title>{{ kbDialog.id ? 'Sửa bộ kiến thức' : 'Tạo bộ kiến thức mới' }}</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert v-if="kbError" type="error" variant="tonal" density="compact">{{ kbError }}</v-alert>
          <v-text-field v-model="kbDialog.name" label="Tên bộ kiến thức (*)" variant="outlined" density="compact" hide-details />
          <v-textarea v-model="kbDialog.description" label="Mô tả" rows="2" variant="outlined" hide-details />
          <v-switch v-model="kbDialog.isShared" label="Dùng chung cho nhiều bot trong hệ thống" color="success" density="compact" hide-details />
          <v-select
            v-if="!kbDialog.isShared"
            v-model="kbDialog.botConfigId"
            :items="botSelectItems"
            label="Gán riêng cho Bot của tài khoản (*)"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-switch v-model="kbDialog.enabled" label="Kích hoạt bộ kiến thức" color="primary" density="compact" hide-details />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="kbDialog.show = false">Hủy</v-btn>
          <v-btn color="primary" variant="flat" :loading="actionLoading" @click="submitKb">Lưu</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Dialog Mục kiến thức -->
    <v-dialog v-model="itemDialog.show" max-width="620">
      <v-card>
        <v-card-title>{{ itemDialog.id ? 'Sửa mục kiến thức' : 'Thêm mục kiến thức' }}</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert v-if="itemError" type="error" variant="tonal" density="compact">{{ itemError }}</v-alert>
          <v-select
            v-model="itemDialog.category"
            :items="categoryOptions"
            label="Phân loại"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-text-field v-model="itemDialog.title" label="Tiêu đề / Câu hỏi thường gặp (*)" variant="outlined" density="compact" hide-details />
          <v-textarea v-model="itemDialog.content" label="Nội dung trả lời / Bảng giá / Chính sách (*)" rows="5" variant="outlined" hide-details />
          <v-text-field
            v-model="itemDialog.keywordsText"
            label="Từ khóa gợi ý tìm kiếm (cách nhau dấu phẩy)"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-switch v-model="itemDialog.enabled" label="Kích hoạt mục này" color="primary" density="compact" hide-details />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="itemDialog.show = false">Hủy</v-btn>
          <v-btn color="primary" variant="flat" :loading="actionLoading" @click="submitItem">Lưu mục</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Dialog Import File -->
    <v-dialog v-model="importDialog.show" max-width="520">
      <v-card>
        <v-card-title>Import kiến thức từ tệp</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert type="info" variant="tonal" density="compact">
            Hỗ trợ <b>TXT / MD</b> (định dạng <code>Hỏi: ... Đáp: ...</code> hoặc từng đoạn), <b>CSV / XLSX</b> (cột Phân loại, Tiêu đề, Nội dung, Từ khóa), và <b>PDF</b> có lớp văn bản.
          </v-alert>
          <v-select
            v-model="importDialog.category"
            :items="categoryOptions"
            label="Phân loại mặc định"
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-file-input
            v-model="importDialog.file"
            accept=".txt,.md,.csv,.xlsx,.pdf"
            label="Chọn tệp (.txt, .csv, .xlsx, .pdf)"
            variant="outlined"
            density="compact"
            prepend-icon="mdi-file-document-outline"
            hide-details
          />
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="importDialog.show = false">Hủy</v-btn>
          <v-btn color="primary" variant="flat" :loading="actionLoading" :disabled="!importDialog.file" @click="submitImport">
            Import ngay
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <!-- Dialog Xác nhận xóa -->
    <v-dialog v-model="deleteConfirm.show" max-width="420">
      <v-card>
        <v-card-title>Xác nhận xóa</v-card-title>
        <v-card-text>
          {{ deleteConfirm.message }}
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="outlined" @click="deleteConfirm.show = false">Hủy</v-btn>
          <v-btn color="error" variant="flat" :loading="actionLoading" @click="executeDelete">Xóa</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  knowledgeBases: any[];
  knowledgeItems: any[];
  bots: BotAccountRow[];
  loading: boolean;
  actionLoading: boolean;
}>();

const emit = defineEmits<{
  selectKb: [payload: { kbId: string; filters?: { q?: string; category?: string } }];
  saveKb: [payload: { id?: string; data: Record<string, any> }];
  deleteKb: [id: string];
  saveItem: [payload: { kbId: string; itemId?: string; data: Record<string, any> }];
  deleteItem: [payload: { kbId: string; itemId: string }];
  importFile: [payload: { kbId: string; file: File; category: string }];
}>();

const selectedKbId = ref('');
const itemFilters = reactive({ q: '', category: '' });

const selectedKb = computed(() => props.knowledgeBases.find((k) => k.id === selectedKbId.value) ?? null);
const botSelectItems = computed(() =>
  props.bots.filter((b) => b.botConfigId).map((b) => ({ title: b.displayName, value: b.botConfigId! })),
);

watch(
  () => props.knowledgeBases,
  (list) => {
    if (!selectedKbId.value && list.length > 0) {
      selectKb(list[0].id);
    } else if (selectedKbId.value && !list.some((k) => k.id === selectedKbId.value)) {
      selectedKbId.value = list[0]?.id ?? '';
      if (selectedKbId.value) reloadItems();
    }
  },
  { immediate: true },
);

function selectKb(id: string) {
  selectedKbId.value = id;
  emit('selectKb', { kbId: id, filters: { ...itemFilters } });
}

function reloadItems() {
  if (!selectedKbId.value) return;
  emit('selectKb', { kbId: selectedKbId.value, filters: { ...itemFilters } });
}

const categoryOptions = [
  { title: 'Thông tin doanh nghiệp', value: 'business_info' },
  { title: 'Câu hỏi thường gặp (FAQ)', value: 'faq' },
  { title: 'Sản phẩm & Dịch vụ', value: 'product' },
  { title: 'Bảng giá', value: 'pricing' },
  { title: 'Chính sách', value: 'policy' },
  { title: 'Hướng dẫn', value: 'guide' },
];

const itemHeaders = [
  { title: 'Phân loại', key: 'category', width: 165 },
  { title: 'Tiêu đề / Câu hỏi', key: 'title' },
  { title: 'Nội dung', key: 'content', sortable: false },
  { title: 'Nguồn', key: 'sourceFile', width: 130 },
  { title: '', key: 'actions', width: 95, sortable: false },
];

function categoryLabel(cat: string) {
  return categoryOptions.find((c) => c.value === cat)?.title ?? cat;
}

const kbError = ref('');
const itemError = ref('');

const deleteConfirm = reactive({
  show: false,
  kind: 'kb' as 'kb' | 'item',
  id: '',
  message: '',
});

function confirmDeleteKb(kb: any) {
  deleteConfirm.kind = 'kb';
  deleteConfirm.id = kb.id;
  deleteConfirm.message = `Bạn chắc chắn muốn xóa bộ kiến thức "${kb.name}" và toàn bộ các mục bên trong?`;
  deleteConfirm.show = true;
}

function confirmDeleteItem(item: any) {
  deleteConfirm.kind = 'item';
  deleteConfirm.id = item.id;
  deleteConfirm.message = `Bạn chắc chắn muốn xóa mục "${item.title}"?`;
  deleteConfirm.show = true;
}

function executeDelete() {
  if (deleteConfirm.kind === 'kb') {
    emit('deleteKb', deleteConfirm.id);
  } else if (selectedKb.value) {
    emit('deleteItem', { kbId: selectedKb.value.id, itemId: deleteConfirm.id });
  }
  deleteConfirm.show = false;
}

const kbDialog = reactive({
  show: false,
  id: '',
  name: '',
  description: '',
  isShared: true,
  botConfigId: '',
  enabled: true,
});

function openKbDialog(kb?: any) {
  kbError.value = '';
  if (kb) {
    kbDialog.id = kb.id;
    kbDialog.name = kb.name || '';
    kbDialog.description = kb.description || '';
    kbDialog.isShared = Boolean(kb.isShared);
    kbDialog.botConfigId = kb.botConfigId || '';
    kbDialog.enabled = Boolean(kb.enabled);
  } else {
    kbDialog.id = '';
    kbDialog.name = '';
    kbDialog.description = '';
    kbDialog.isShared = true;
    kbDialog.botConfigId = '';
    kbDialog.enabled = true;
  }
  kbDialog.show = true;
}

function submitKb() {
  kbError.value = '';
  if (!kbDialog.name.trim()) {
    kbError.value = 'Vui lòng nhập tên bộ kiến thức';
    return;
  }
  if (!kbDialog.isShared && !kbDialog.botConfigId) {
    kbError.value = 'Vui lòng chọn tài khoản Zalo sở hữu bộ kiến thức riêng này';
    return;
  }
  emit('saveKb', {
    id: kbDialog.id || undefined,
    data: {
      name: kbDialog.name.trim(),
      description: kbDialog.description,
      isShared: kbDialog.isShared,
      botConfigId: kbDialog.isShared ? null : (kbDialog.botConfigId || null),
      enabled: kbDialog.enabled,
    },
  });
  kbDialog.show = false;
}

const itemDialog = reactive({
  show: false,
  id: '',
  category: 'faq',
  title: '',
  content: '',
  keywordsText: '',
  enabled: true,
});

function openItemDialog(item?: any) {
  itemError.value = '';
  if (item) {
    itemDialog.id = item.id;
    itemDialog.category = item.category || 'faq';
    itemDialog.title = item.title || '';
    itemDialog.content = item.content || '';
    itemDialog.keywordsText = Array.isArray(item.keywords) ? item.keywords.join(', ') : '';
    itemDialog.enabled = Boolean(item.enabled);
  } else {
    itemDialog.id = '';
    itemDialog.category = 'faq';
    itemDialog.title = '';
    itemDialog.content = '';
    itemDialog.keywordsText = '';
    itemDialog.enabled = true;
  }
  itemDialog.show = true;
}

function submitItem() {
  itemError.value = '';
  if (!selectedKbId.value) return;
  if (!itemDialog.title.trim() || !itemDialog.content.trim()) {
    itemError.value = 'Vui lòng nhập đầy đủ tiêu đề và nội dung kiến thức';
    return;
  }
  emit('saveItem', {
    kbId: selectedKbId.value,
    itemId: itemDialog.id || undefined,
    data: {
      category: itemDialog.category,
      title: itemDialog.title.trim(),
      content: itemDialog.content.trim(),
      keywords: itemDialog.keywordsText.split(/[,;\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
      enabled: itemDialog.enabled,
    },
  });
  itemDialog.show = false;
}

const importDialog = reactive<{ show: boolean; category: string; file: File | File[] | null }>({
  show: false,
  category: 'faq',
  file: null,
});

function submitImport() {
  if (!selectedKbId.value || !importDialog.file) return;
  const f = Array.isArray(importDialog.file) ? importDialog.file[0] : importDialog.file;
  if (!f) return;
  emit('importFile', { kbId: selectedKbId.value, file: f, category: importDialog.category });
  importDialog.show = false;
  importDialog.file = null;
}
</script>

<style scoped>
.gap-1 { gap: 4px; }
.kb-layout {
  display: grid;
  grid-template-columns: 310px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.kb-content-preview {
  max-width: 420px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
@media (max-width: 960px) {
  .kb-layout { grid-template-columns: 1fr; }
}
</style>
