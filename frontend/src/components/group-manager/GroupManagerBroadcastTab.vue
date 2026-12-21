<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4 gm-bc-root">
    <!-- Bố cục 2 cột: Cấu hình gửi tin bên trái, Lịch + Xem trước danh sách nhận bên phải -->
    <v-card variant="outlined">
      <div class="gm-card-head">
        <div>
          <div class="text-subtitle-1 font-weight-bold text-slate-900">Gửi thông báo đến nhóm Zalo</div>
          <div class="text-caption text-medium-emphasis">
            Chỉ gửi tới nhóm đang tham gia, được phép nhắn tin và đã đồng ý nhận thông báo; tự động loại trùng nhóm giữa nhiều tài khoản &amp; chống gửi trùng thông báo.
          </div>
        </div>
        <div class="d-flex align-center gap-2 flex-wrap">
          <v-btn variant="outlined" prepend-icon="mdi-shield-check-outline" :loading="actionLoading" @click="runPreview">
            Kiểm tra &amp; Xem trước
          </v-btn>
          <v-btn variant="outlined" color="primary" prepend-icon="mdi-content-save-outline" :loading="actionLoading" @click="submitBroadcast(false)">
            Lưu
          </v-btn>
          <v-btn color="primary" variant="flat" prepend-icon="mdi-send-outline" :loading="actionLoading" @click="submitBroadcast(true)">
            {{ form.scheduleMode === 'scheduled' ? 'Lưu & Hẹn giờ' : 'Lưu & Gửi ngay' }}
          </v-btn>
        </div>
      </div>

      <div class="gm-bc-grid">
        <!-- Cột trái -->
        <div class="gm-bc-col">
          <div class="gm-section">
            <div class="gm-section-title">1. Tài khoản &amp; Nhóm nhận thông báo</div>
            <div class="gm-grid-2">
              <v-text-field
                v-model="form.name"
                label="Tên thông báo / chiến dịch"
                placeholder="VD: Thông báo lịch bảo trì hệ thống"
                hide-details
              />
              <v-select
                v-model="form.accountIds"
                :items="accountOptions"
                label="Tài khoản Zalo gửi tin"
                multiple
                chips
                closable-chips
                clearable
                hide-details
              />
            </div>

            <div class="gm-selected-summary mt-2">
              <span class="text-caption">
                Nhóm đang chỉ định:
                <b>{{ selectedGroupIds.length ? `${selectedGroupIds.length} nhóm đã chọn từ Danh sách` : 'Tất cả nhóm đã đồng ý & được phép nhắn thuộc các tài khoản trên' }}</b>
              </span>
              <v-btn v-if="selectedGroupIds.length" size="x-small" variant="outlined" @click="emit('clearSelectedGroups')">
                Bỏ chọn (dùng theo tài khoản)
              </v-btn>
            </div>
          </div>

          <div class="gm-section">
            <div class="gm-section-head">
              <div class="gm-section-title">2. Nội dung tin nhắn, Ảnh &amp; Tệp đính kèm</div>
              <div class="d-flex gap-1">
                <button type="button" class="gm-var-chip" @click="appendToken('{{group_name}}')">+ {{ '\{\{group_name\}\}' }}</button>
                <button type="button" class="gm-var-chip" @click="appendToken('{{group_id}}')">+ {{ '\{\{group_id\}\}' }}</button>
              </div>
            </div>

            <QuickMessageSelect
              v-model="form.messageTemplate"
              v-model:attachments="form.imageAttachments"
            />

            <v-textarea
              v-model="form.messageTemplate"
              label="Nội dung thông báo nhóm (có thể bỏ trống nếu gửi ảnh/tệp)"
              rows="4"
              counter="2000"
              maxlength="2000"
            />

            <SavedImagePicker
              v-model="form.imageAttachments"
              :max-images="5"
              title="Ảnh đính kèm (tự lưu Kho dùng lại)"
            />

            <!-- Tệp đính kèm -->
            <div class="gm-file-box">
              <div class="d-flex align-center justify-space-between gap-2 flex-wrap">
                <span class="text-caption font-weight-bold text-slate-800">
                  Tệp đính kèm (PDF, Excel, Word, PowerPoint, ZIP — {{ form.fileAttachments.length }}/5)
                </span>
                <div class="d-flex gap-2">
                  <v-btn
                    size="small"
                    variant="outlined"
                    prepend-icon="mdi-paperclip-plus"
                    :loading="uploadingFile"
                    :disabled="form.fileAttachments.length >= 5"
                    @click="fileInputRef?.click()"
                  >
                    Tải tệp lên Kho
                  </v-btn>
                  <v-btn
                    size="small"
                    variant="outlined"
                    prepend-icon="mdi-folder-file-outline"
                    :disabled="form.fileAttachments.length >= 5"
                    @click="showFileLibrary = true"
                  >
                    Chọn tệp từ Kho
                  </v-btn>
                </div>
              </div>
              <input
                ref="fileInputRef"
                class="d-none"
                type="file"
                accept=".pdf,.xlsx,.xls,.csv,.docx,.doc,.pptx,.ppt,.zip"
                multiple
                @change="onUploadFiles"
              />
              <div v-if="form.fileAttachments.length" class="d-flex flex-wrap gap-2 mt-2">
                <v-chip
                  v-for="(f, idx) in form.fileAttachments"
                  :key="f.assetId || f.path || idx"
                  size="small"
                  color="primary"
                  variant="tonal"
                  closable
                  prepend-icon="mdi-file-document-outline"
                  @click:close="form.fileAttachments.splice(idx, 1)"
                >
                  {{ f.name }}
                </v-chip>
              </div>
            </div>
          </div>
        </div>

        <!-- Cột phải: Lịch gửi & Xem trước -->
        <div class="gm-bc-col">
          <div class="gm-section">
            <div class="gm-section-title">3. Chế độ gửi &amp; Giãn nhịp an toàn</div>
            <v-radio-group v-model="form.scheduleMode" inline density="compact" hide-details>
              <v-radio label="Gửi ngay" value="immediate" />
              <v-radio label="Đặt lịch gửi" value="scheduled" />
            </v-radio-group>

            <div v-if="form.scheduleMode === 'scheduled'" class="gm-grid-2 mt-2">
              <v-text-field v-model="form.scheduleDate" type="date" label="Ngày gửi" hide-details />
              <v-text-field v-model="form.scheduleTime" type="time" label="Giờ gửi" hide-details />
            </div>

            <div class="gm-grid-2 mt-2">
              <v-text-field v-model.number="form.delayMinSec" type="number" min="10" label="Delay tối thiểu (giây)" hide-details />
              <v-text-field v-model.number="form.delayMaxSec" type="number" min="10" label="Delay tối đa (giây)" hide-details />
            </div>
          </div>

          <div class="gm-preview-box">
            <div class="d-flex align-center justify-space-between">
              <span class="text-caption font-weight-bold text-primary">Xem trước tin nhắn Zalo</span>
              <span class="text-caption text-medium-emphasis">
                {{ form.imageAttachments.length }} ảnh · {{ form.fileAttachments.length }} tệp
              </span>
            </div>
            <div class="gm-zalo-bubble">
              <div v-if="sampleMessage" class="gm-zalo-text">{{ sampleMessage }}</div>
              <div v-else-if="!form.imageAttachments.length && !form.fileAttachments.length" class="text-caption text-medium-emphasis">
                Nhập nội dung hoặc đính kèm ảnh/tệp để xem trước…
              </div>
              <div v-if="form.imageAttachments.length" class="gm-zalo-imgs">
                <img
                  v-for="(img, idx) in form.imageAttachments"
                  :key="img.assetId || img.path || idx"
                  :src="img.url || (img.path ? `/files/${img.path}` : '')"
                  :alt="img.name"
                />
              </div>
              <div v-if="form.fileAttachments.length" class="d-flex flex-wrap gap-1 mt-2">
                <v-chip v-for="(f, i) in form.fileAttachments" :key="i" size="x-small" color="primary" variant="outlined">
                  📎 {{ f.name }}
                </v-chip>
              </div>
            </div>
          </div>

          <!-- Kết quả kiểm tra trước khi gửi -->
          <v-alert v-if="previewResult" :type="previewResult.eligibleCount > 0 ? 'success' : 'warning'" variant="tonal" density="compact">
            <div class="text-caption">
              Đã chọn: <b>{{ previewResult.totalSelected }}</b> ·
              Đủ điều kiện gửi: <b class="text-success">{{ previewResult.eligibleCount }}</b> ·
              Bị loại: <b>{{ previewResult.excludedCount }}</b> ·
              Nick Online: <b>{{ previewResult.connectedAccountsCount }}/{{ previewResult.selectedAccountsCount }}</b>
            </div>
            <div class="text-caption mt-1">
              Loại trừ: Offline ({{ previewResult.counts.accountOffline }}),
              Đã rời ({{ previewResult.counts.leftGroup }}),
              Không quyền nhắn ({{ previewResult.counts.noPermission }}),
              Chưa đồng ý TB ({{ previewResult.counts.notConsented }}),
              Trùng nhóm đa nick ({{ previewResult.counts.duplicateGroup }}),
              Đã gửi thông báo này ({{ previewResult.counts.duplicateAnnouncement }}).
            </div>
          </v-alert>

          <v-card v-if="previewResult?.eligibleItems?.length" variant="outlined" class="pa-3 gm-eligible-box">
            <div class="text-caption font-weight-bold mb-2">
              Danh sách nhóm sẽ nhận tin ({{ previewResult.eligibleItems.length }})
            </div>
            <div v-for="el in previewResult.eligibleItems.slice(0, 30)" :key="el.accountGroupId" class="gm-eligible-row">
              <span class="text-caption font-weight-medium">{{ el.groupName }}</span>
              <v-chip size="x-small" color="primary" variant="tonal">{{ el.accountName }}</v-chip>
            </div>
          </v-card>
        </div>
      </div>
    </v-card>

    <!-- Danh sách chiến dịch gửi tin nhóm & điều khiển tiến trình -->
    <v-card variant="outlined">
      <div class="gm-card-head">
        <div class="text-subtitle-1 font-weight-bold">Tiến trình các đợt gửi tin nhóm</div>
        <v-btn size="small" variant="outlined" prepend-icon="mdi-refresh" :loading="loading" @click="emit('reload')">
          Làm mới
        </v-btn>
      </div>

      <div v-if="!campaigns.length" class="pa-8 text-center text-medium-emphasis">
        Chưa có đợt gửi tin nhóm nào.
      </div>
      <div v-else class="pa-4 d-flex flex-column gap-3">
        <div v-for="c in campaigns" :key="c.id" class="gm-camp-card pa-4">
          <div class="d-flex align-start justify-space-between gap-3 flex-wrap">
            <div>
              <div class="d-flex align-center gap-2 flex-wrap">
                <v-chip size="small" :color="stateColor(c.state)" variant="tonal">{{ stateLabel(c.state) }}</v-chip>
                <span class="font-weight-bold">{{ c.name }}</span>
                <v-chip v-if="c.scheduleMode === 'scheduled' && c.scheduledAt" size="x-small" color="warning" variant="tonal">
                  Hẹn: {{ fmtDate(c.scheduledAt) }}
                </v-chip>
                <v-chip v-if="c.imageAttachments?.length" size="x-small" color="primary" variant="tonal">
                  📷 {{ c.imageAttachments.length }} ảnh
                </v-chip>
                <v-chip v-if="c.fileAttachments?.length" size="x-small" color="primary" variant="tonal">
                  📎 {{ c.fileAttachments.length }} tệp
                </v-chip>
              </div>
              <div class="d-flex flex-wrap gap-3 text-caption text-medium-emphasis mt-2">
                <span>Đã chọn: <b>{{ c.totalSelected }}</b></span>
                <span>Đủ điều kiện: <b>{{ c.eligibleCount }}</b></span>
                <span class="text-success font-weight-semibold">Thành công: {{ c.successCount }}</span>
                <span class="text-error font-weight-semibold">Thất bại: {{ c.failedCount }}</span>
                <span>Bỏ qua: {{ c.skippedCount }}</span>
                <span>Đang chờ: {{ c.pendingCount }}</span>
                <span v-if="c.startedAt">Thời gian: {{ durationText(c) }}</span>
              </div>
            </div>

            <div class="d-flex align-center gap-2 flex-wrap">
              <v-btn
                v-if="['draft', 'scheduled', 'stopped', 'completed', 'failed'].includes(c.state)"
                size="small"
                color="primary"
                prepend-icon="mdi-play"
                :loading="actionLoading"
                @click="emit('control', { id: c.id, action: 'start' })"
              >
                Bắt đầu
              </v-btn>
              <v-btn
                v-if="c.state === 'running'"
                size="small"
                color="warning"
                variant="outlined"
                prepend-icon="mdi-pause"
                :loading="actionLoading"
                @click="emit('control', { id: c.id, action: 'pause' })"
              >
                Tạm dừng
              </v-btn>
              <v-btn
                v-if="c.state === 'paused'"
                size="small"
                color="primary"
                prepend-icon="mdi-play-pause"
                :loading="actionLoading"
                @click="emit('control', { id: c.id, action: 'resume' })"
              >
                Tiếp tục
              </v-btn>
              <v-btn
                v-if="c.state === 'running' || c.state === 'paused'"
                size="small"
                color="error"
                variant="outlined"
                prepend-icon="mdi-stop"
                :loading="actionLoading"
                @click="emit('control', { id: c.id, action: 'stop' })"
              >
                Dừng
              </v-btn>
              <v-btn size="small" variant="outlined" prepend-icon="mdi-history" @click="emit('viewLogs', c.id)">
                Lịch sử gửi
              </v-btn>
              <v-btn size="small" variant="outlined" color="success" prepend-icon="mdi-file-excel" @click="emit('exportLogs', c.id)">
                Excel
              </v-btn>
              <v-btn
                v-if="c.state !== 'running'"
                icon="mdi-delete-outline"
                size="small"
                variant="text"
                color="error"
                @click="emit('remove', c.id)"
              />
            </div>
          </div>

          <v-progress-linear :model-value="progressPct(c)" color="primary" height="7" rounded class="mt-3" />
          <v-alert v-if="c.lastError" type="warning" variant="tonal" density="compact" class="mt-2">
            {{ c.lastError }}
          </v-alert>
        </div>
      </div>
    </v-card>

    <Teleport to="body">
      <MediaPickerDialog
        v-if="showFileLibrary"
        :multiple="true"
        kind="file"
        @close="showFileLibrary = false"
        @pick="onPickFileLibrary"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { uploadMedia, type MediaAssetItem, type SavedImageAttachment } from '@/api/media';
import type { SavedFileAttachment } from '@/composables/use-group-manager';
import QuickMessageSelect from '@/components/chat/QuickMessageSelect.vue';
import SavedImagePicker from '@/components/media/SavedImagePicker.vue';
import MediaPickerDialog from '@/components/media/MediaPickerDialog.vue';
import { useToast } from '@/composables/use-toast';

const props = defineProps<{
  campaigns: any[];
  accounts: any[];
  selectedGroupIds: string[];
  loading: boolean;
  actionLoading: boolean;
  onPreview: (payload: Record<string, any>) => Promise<any>;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'create', payload: Record<string, any>): void;
  (e: 'control', payload: { id: string; action: 'start' | 'pause' | 'resume' | 'stop' }): void;
  (e: 'remove', id: string): void;
  (e: 'viewLogs', campaignId: string): void;
  (e: 'exportLogs', campaignId: string): void;
  (e: 'clearSelectedGroups'): void;
}>();

const toast = useToast();
const fileInputRef = ref<HTMLInputElement | null>(null);
const uploadingFile = ref(false);
const showFileLibrary = ref(false);
const previewResult = ref<any | null>(null);

const form = reactive({
  name: '',
  accountIds: props.accounts.filter((a) => a.status === 'connected').map((a) => a.id),
  messageTemplate: '',
  imageAttachments: [] as SavedImageAttachment[],
  fileAttachments: [] as SavedFileAttachment[],
  scheduleMode: 'immediate' as 'immediate' | 'scheduled',
  scheduleDate: '',
  scheduleTime: '',
  delayMinSec: 15,
  delayMaxSec: 30,
});

const accountOptions = computed(() =>
  props.accounts.map((a) => ({
    title: `${a.displayName || a.zaloUid || a.id} (${a.status === 'connected' ? 'Online' : 'Offline'})`,
    value: a.id,
  })),
);

const sampleMessage = computed(() =>
  (form.messageTemplate || '')
    .replace(/\{\{\s*group_name\s*\}\}/gi, 'Nhóm Khách Hàng VIP')
    .replace(/\{\{\s*group_id\s*\}\}/gi, '9876543210')
    .trim(),
);

function appendToken(token: string) {
  form.messageTemplate = form.messageTemplate ? `${form.messageTemplate.trimEnd()} ${token}` : token;
}

async function onUploadFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const raw = Array.from(input.files ?? []);
  input.value = '';
  if (!raw.length) return;
  const rem = 5 - form.fileAttachments.length;
  if (rem <= 0) return;

  uploadingFile.value = true;
  try {
    const res = await uploadMedia(raw.slice(0, rem), { visibility: 'public' });
    for (const a of res.assets) {
      form.fileAttachments.push({
        assetId: a.id,
        name: a.name,
        mimeType: a.mimeType || 'application/octet-stream',
        ...(a.storageKey ? { path: a.storageKey } : {}),
        ...(a.url ? { url: a.url } : {}),
        ...(a.sizeBytes !== undefined ? { size: a.sizeBytes } : {}),
      });
    }
    toast.success(`Đã tải ${res.assets.length} tệp vào Kho`);
  } catch (err: any) {
    toast.error(err?.response?.data?.error || 'Tải tệp lên thất bại');
  } finally {
    uploadingFile.value = false;
  }
}

function onPickFileLibrary(picked: MediaAssetItem[]) {
  for (const asset of picked) {
    if (form.fileAttachments.length >= 5) break;
    if (form.fileAttachments.some((f) => f.assetId === asset.id)) continue;
    form.fileAttachments.push({
      assetId: asset.id,
      name: asset.name,
      mimeType: asset.mimeType || 'application/octet-stream',
      ...(asset.storageKey ? { path: asset.storageKey } : {}),
      ...(asset.url ? { url: asset.url } : {}),
      ...(asset.sizeBytes !== null && asset.sizeBytes !== undefined ? { size: asset.sizeBytes } : {}),
    });
  }
}

function buildPayload(autoStart: boolean) {
  let scheduledAt: string | null = null;
  if (form.scheduleMode === 'scheduled' && form.scheduleDate) {
    const d = new Date(`${form.scheduleDate}T${form.scheduleTime || '09:00'}`);
    if (!Number.isNaN(d.getTime())) scheduledAt = d.toISOString();
  }
  return {
    name: form.name.trim() || `Thông báo nhóm ${new Date().toLocaleDateString('vi-VN')}`,
    accountIds: form.accountIds,
    targetAccountGroupIds: props.selectedGroupIds,
    messageTemplate: form.messageTemplate,
    imageAttachments: form.imageAttachments,
    fileAttachments: form.fileAttachments,
    scheduleMode: form.scheduleMode,
    scheduledAt,
    delayMinSec: form.delayMinSec,
    delayMaxSec: form.delayMaxSec,
    autoStart,
  };
}

async function runPreview() {
  previewResult.value = await props.onPreview(buildPayload(false));
}
function submitBroadcast(autoStart: boolean) {
  emit('create', buildPayload(autoStart));
}

function fmtDate(val?: string | null) {
  if (!val) return '—';
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('vi-VN');
}
function durationText(c: any) {
  if (!c.startedAt) return '—';
  const end = c.finishedAt ? new Date(c.finishedAt).getTime() : Date.now();
  const sec = Math.max(0, Math.round((end - new Date(c.startedAt).getTime()) / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}p ${sec % 60}s`;
}
function progressPct(c: any) {
  if (!c.eligibleCount) return 0;
  return Math.min(100, Math.round((c.processedCount / c.eligibleCount) * 100));
}
function stateColor(s: string) {
  if (s === 'running') return 'primary';
  if (s === 'completed') return 'success';
  if (s === 'scheduled' || s === 'paused') return 'warning';
  if (s === 'failed' || s === 'stopped') return 'error';
  return 'default';
}
function stateLabel(s: string) {
  const map: Record<string, string> = {
    draft: 'Nháp',
    scheduled: 'Đã đặt lịch',
    running: 'Đang gửi',
    paused: 'Tạm dừng',
    stopped: 'Đã dừng',
    completed: 'Hoàn thành',
    failed: 'Lỗi',
  };
  return map[s] ?? s;
}
</script>

<style scoped>
.gm-bc-root { width: 100%; max-width: 100%; min-width: 0; }
.gap-1 { gap: 4px; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.gap-4 { gap: 16px; }
.gm-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding: 15px 20px;
  border-bottom: 1px solid var(--line, #e7eaf0);
}
.gm-bc-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(300px, 1fr);
  gap: 18px;
  padding: 18px 20px;
}
.gm-bc-col { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.gm-section {
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gm-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.gm-section-title { font-size: 13px; font-weight: 700; color: #1e293b; }
.gm-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.gm-selected-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 8px;
  padding: 8px 12px;
}
.gm-var-chip {
  font-size: 11px;
  font-family: var(--mono, monospace);
  font-weight: 600;
  color: #0f6fa0;
  background: #e4f1f8;
  border: 1px solid #bae0f5;
  border-radius: 999px;
  padding: 2px 9px;
  cursor: pointer;
}
.gm-file-box {
  border: 1px solid #dce4ef;
  border-radius: 10px;
  background: #f8fafd;
  padding: 10px 12px;
}
.gm-preview-box {
  border: 1px solid #d5e6f5;
  border-radius: 12px;
  background: linear-gradient(180deg, #f3f9fe 0%, #eaf3fb 100%);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gm-zalo-bubble {
  align-self: flex-end;
  max-width: 92%;
  background: #d7ecf7;
  border: 1px solid #b4dcf2;
  border-radius: 12px 12px 4px 12px;
  padding: 10px 13px;
}
.gm-zalo-text { font-size: 13px; line-height: 1.45; color: #0f172a; white-space: pre-wrap; word-break: break-word; }
.gm-zalo-imgs { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.gm-zalo-imgs img { width: 62px; height: 62px; object-fit: cover; border-radius: 8px; border: 1px solid #9fd0ee; }
.gm-eligible-box { max-height: 220px; overflow-y: auto; }
.gm-eligible-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid #eef2f7;
}
.gm-eligible-row:last-child { border-bottom: 0; }
.gm-camp-card { border: 1px solid #e2e8f0; border-radius: 12px; background: #f8fafd; }
@media (max-width: 1120px) { .gm-bc-grid { grid-template-columns: 1fr; } }
@media (max-width: 720px) { .gm-grid-2 { grid-template-columns: 1fr; } }
</style>
