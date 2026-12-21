<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4 ic-root">
    <!-- Bố cục 2 cột gọn gàng: Cấu hình + Soạn tin/Ảnh bên trái, Lịch chạy + Xem trước Zalo bên phải -->
    <v-card variant="outlined" class="ic-builder-card">
      <div class="ic-card-head">
        <div class="ic-head-meta">
          <div class="ic-head-title">
            <span class="ic-head-ico"><v-icon size="18">mdi-rocket-launch-outline</v-icon></span>
            <span>Cấu hình chiến dịch tương tác</span>
          </div>
          <div class="text-caption text-medium-emphasis">
            Chỉ gửi tin qua API Zalo được cấp phép tới người đã đồng ý nhận liên hệ; hỗ trợ gửi chữ + ảnh đã lưu trong Kho.
          </div>
        </div>
        <div class="ic-head-actions">
          <v-btn
            variant="outlined"
            prepend-icon="mdi-eye-outline"
            :loading="actionLoading"
            @click="runPreview"
          >
            Xem trước đối tượng
          </v-btn>
          <v-btn
            color="primary"
            variant="flat"
            prepend-icon="mdi-content-save-outline"
            :loading="actionLoading"
            @click="submitCampaign"
          >
            Lưu chiến dịch
          </v-btn>
        </div>
      </div>

      <div class="ic-builder-grid">
        <!-- CỘT TRÁI: Đối tượng + Nội dung + Ảnh đính kèm -->
        <div class="ic-col">
          <div class="ic-section">
            <div class="ic-section-title">1. Thông tin &amp; Đối tượng mục tiêu</div>
            <div class="ic-grid-2">
              <v-text-field
                v-model="form.name"
                label="Tên chiến dịch"
                placeholder="VD: Chăm sóc khách nhóm VIP"
                hide-details
              />
              <v-select
                v-model="form.actionType"
                :items="actionTypeOptions"
                label="Loại thao tác"
                hide-details
              />
            </div>
            <div class="ic-grid-3 mt-3">
              <v-select
                v-model="form.targetPreset"
                :items="targetPresetOptions"
                label="Đối tượng mục tiêu"
                hide-details
              />
              <v-select
                v-model="form.sourceGroupIds"
                :items="groupOptions"
                label="Nhóm nguồn (trống = tất cả)"
                multiple
                chips
                closable-chips
                clearable
                hide-details
              />
              <v-select
                v-model="form.accountIds"
                :items="accountOptions"
                label="Tài khoản Zalo thực hiện"
                multiple
                chips
                closable-chips
                clearable
                hide-details
              />
            </div>
          </div>

          <div v-if="form.actionType !== 'friend_request'" class="ic-section">
            <div class="ic-section-head">
              <div class="ic-section-title">2. Nội dung tin nhắn &amp; Ảnh đính kèm</div>
              <div class="ic-vars">
                <button type="button" class="ic-var-chip" @click="appendToken('{{name}}')">+ {{ '\{\{name\}\}' }}</button>
                <button type="button" class="ic-var-chip" @click="appendToken('{{uid}}')">+ {{ '\{\{uid\}\}' }}</button>
              </div>
            </div>

            <QuickMessageSelect
              v-model="form.messageTemplate"
              v-model:attachments="form.imageAttachments"
            />

            <v-textarea
              v-model="form.messageTemplate"
              label="Nội dung tin nhắn (có thể bỏ trống nếu chỉ gửi ảnh)"
              rows="4"
              counter="2000"
              maxlength="2000"
            />

            <SavedImagePicker
              v-model="form.imageAttachments"
              :max-images="5"
              title="Ảnh gửi kèm tin nhắn (tự lưu Kho để dùng lại)"
            />
          </div>
          <div v-else class="ic-section">
            <div class="ic-section-title">2. Lời nhắn kết bạn</div>
            <v-textarea
              v-model="form.messageTemplate"
              label="Lời chào kèm lời mời kết bạn (hỗ trợ {{name}})"
              rows="3"
              hide-details
            />
          </div>
        </div>

        <!-- CỘT PHẢI: Tần suất, khung giờ & Khung xem trước Zalo -->
        <div class="ic-col">
          <div class="ic-section">
            <div class="ic-section-title">3. Giới hạn, Giãn nhịp &amp; Khung giờ chạy</div>
            <div class="ic-grid-limit">
              <v-text-field
                v-model.number="form.maxContacts"
                type="number"
                min="1"
                max="10000"
                label="Giới hạn số lượng"
                hide-details
              />
              <v-text-field
                v-model.number="form.delayMinSec"
                type="number"
                min="5"
                label="Delay từ (giây)"
                hide-details
              />
              <v-text-field
                v-model.number="form.delayMaxSec"
                type="number"
                min="5"
                label="Delay đến (giây)"
                hide-details
              />
            </div>

            <div class="ic-grid-2 mt-3">
              <v-text-field v-model="form.startTime" type="time" label="Giờ bắt đầu" hide-details />
              <v-text-field v-model="form.endTime" type="time" label="Giờ kết thúc" hide-details />
            </div>

            <div class="ic-switch-row mt-3">
              <v-switch
                v-model="form.requireManualFriendConfirm"
                label="Xác nhận thủ công khi kết bạn (bảo vệ nick)"
                color="primary"
                density="compact"
                hide-details
              />
              <v-btn size="small" variant="outlined" prepend-icon="mdi-coffee-outline" @click="addBreakWindow">
                Thêm giờ nghỉ
              </v-btn>
            </div>

            <div v-if="form.breakWindows.length" class="d-flex flex-column gap-2 mt-2">
              <div v-for="(bw, idx) in form.breakWindows" :key="idx" class="ic-break-row">
                <span class="text-caption font-weight-medium">Nghỉ #{{ idx + 1 }}</span>
                <v-text-field v-model="bw.start" type="time" label="Từ" hide-details />
                <v-text-field v-model="bw.end" type="time" label="Đến" hide-details />
                <v-btn icon="mdi-delete-outline" size="small" variant="text" color="error" @click="form.breakWindows.splice(idx, 1)" />
              </div>
            </div>
          </div>

          <!-- Xem trước tin nhắn gửi thực tế trên Zalo -->
          <div class="ic-preview-card">
            <div class="ic-preview-head">
              <span>Xem trước tin nhắn Zalo</span>
              <span class="ic-preview-badge">
                {{ form.imageAttachments.length ? `Chữ + ${form.imageAttachments.length} ảnh` : 'Chỉ văn bản' }}
              </span>
            </div>
            <div class="ic-zalo-bubble">
              <div v-if="sampleText" class="ic-zalo-text">{{ sampleText }}</div>
              <div v-else-if="!form.imageAttachments.length" class="ic-zalo-empty">Chưa nhập nội dung hoặc ảnh đính kèm…</div>
              <div v-if="form.imageAttachments.length" class="ic-zalo-imgs">
                <img
                  v-for="(img, i) in form.imageAttachments"
                  :key="img.assetId || img.path || i"
                  :src="img.url || (img.path ? `/files/${img.path}` : '')"
                  :alt="img.name"
                />
              </div>
            </div>
          </div>

          <!-- Kết quả Xem trước đối tượng đủ điều kiện -->
          <v-alert v-if="previewResult" :type="previewResult.eligibleCount > 0 ? 'info' : 'warning'" variant="tonal" density="compact">
            <div class="d-flex align-center gap-2 flex-wrap text-caption">
              <span>Khớp lọc: <b>{{ previewResult.totalMatched }}</b></span>
              <span>· Đủ điều kiện: <b class="text-success">{{ previewResult.eligibleCount }}</b></span>
              <span>· Chưa đồng ý: <b>{{ previewResult.notConsentedCount }}</b></span>
              <span>· Opt-out: <b class="text-error">{{ previewResult.optOutCount }}</b></span>
              <span>· Trùng đã gửi: <b>{{ previewResult.alreadyInteractedCount }}</b></span>
              <span>· Nick Online: <b>{{ previewResult.connectedAccountsCount }}/{{ previewResult.selectedAccountsCount }}</b></span>
            </div>
            <div v-if="!previewResult.withinScheduleWindow && previewResult.scheduleReason" class="text-error text-caption mt-1">
              {{ previewResult.scheduleReason }}
            </div>
          </v-alert>
        </div>
      </div>
    </v-card>

    <!-- Danh sách chiến dịch + quản lý tiến trình -->
    <v-card variant="outlined">
      <div class="ic-card-head">
        <div class="ic-head-title">
          <span>Danh sách chiến dịch &amp; Quản lý tiến trình</span>
          <v-chip size="x-small" color="primary" variant="tonal">{{ campaigns.length }}</v-chip>
        </div>
        <v-btn size="small" variant="outlined" prepend-icon="mdi-refresh" :loading="loading" @click="emit('reload')">
          Làm mới
        </v-btn>
      </div>

      <div v-if="!campaigns.length" class="pa-8 text-center text-medium-emphasis">
        Chưa có chiến dịch nào. Hãy cấu hình thông tin bên trên và bấm <b>Lưu chiến dịch</b>.
      </div>

      <div v-else class="pa-4 d-flex flex-column gap-3">
        <div v-for="c in campaigns" :key="c.id" class="ic-campaign-card pa-4">
          <div class="ic-camp-top">
            <div class="ic-camp-info">
              <div class="d-flex align-center gap-2 flex-wrap">
                <v-chip size="small" :color="stateColor(c.state)" variant="tonal">{{ stateLabel(c.state) }}</v-chip>
                <span class="ic-camp-name">{{ c.name }}</span>
                <v-chip size="x-small" variant="tonal">{{ actionLabel(c.actionType) }}</v-chip>
                <v-chip v-if="Array.isArray(c.imageAttachments) && c.imageAttachments.length" size="x-small" color="primary" variant="tonal" prepend-icon="mdi-image-outline">
                  {{ c.imageAttachments.length }} ảnh
                </v-chip>
              </div>
              <div class="ic-camp-stats">
                <span>Tiến độ: <b>{{ c.processedCount }}/{{ c.totalTargets }}</b> ({{ progressPct(c) }}%)</span>
                <span class="text-success font-weight-semibold">OK {{ c.successCount }}</span>
                <span class="text-error font-weight-semibold">Lỗi {{ c.failedCount }}</span>
                <span>Bỏ qua {{ c.skippedCount }}</span>
                <span>Thủ công {{ c.manualRequiredCount }}</span>
              </div>
            </div>

            <div class="ic-camp-actions">
              <v-btn size="small" variant="outlined" prepend-icon="mdi-shield-check-outline" :loading="actionLoading" @click="runPreflight(c.id)">
                Kiểm tra trước
              </v-btn>
              <v-btn
                v-if="c.state === 'draft' || c.state === 'stopped' || c.state === 'completed' || c.state === 'failed'"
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
              <v-btn size="small" variant="outlined" prepend-icon="mdi-text-box-search-outline" @click="emit('viewLogs', c.id)">
                Nhật ký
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
                title="Xóa chiến dịch"
                @click="emit('remove', c.id)"
              />
            </div>
          </div>

          <v-progress-linear
            :model-value="progressPct(c)"
            color="primary"
            height="7"
            rounded
            class="mt-3"
          />

          <v-alert v-if="c.lastError" type="warning" variant="tonal" density="compact" class="mt-2">
            {{ c.lastError }}
          </v-alert>
        </div>
      </div>
    </v-card>

    <!-- Kết quả Kiểm tra trước khi chạy (Preflight) -->
    <v-dialog v-model="preflightDialog.show" max-width="560">
      <v-card>
        <v-card-title>Kiểm tra trước khi chạy chiến dịch</v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <v-alert :type="preflightDialog.data?.ready ? 'success' : 'warning'" variant="tonal">
            {{ preflightDialog.data?.ready ? 'Đủ điều kiện khởi chạy an toàn!' : 'Cần xử lý trước khi chạy:' }}
          </v-alert>
          <ul v-if="preflightDialog.data?.issues?.length" class="pl-5 text-body-2">
            <li v-for="(iss, idx) in preflightDialog.data.issues" :key="idx">{{ iss }}</li>
          </ul>
          <div v-if="preflightDialog.data?.preview" class="text-body-2">
            Khớp bộ lọc: <b>{{ preflightDialog.data.preview.totalMatched }}</b> ·
            Đủ điều kiện gửi API: <b class="text-success">{{ preflightDialog.data.preview.eligibleCount }}</b> ·
            Cần xác nhận KB: <b>{{ preflightDialog.data.preview.manualRequiredCount }}</b> ·
            Chặn chưa đồng ý/từ chối: <b>{{ preflightDialog.data.preview.notConsentedCount + preflightDialog.data.preview.optOutCount }}</b>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="preflightDialog.show = false">Đóng</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { SavedImageAttachment } from '@/api/media';
import QuickMessageSelect from '@/components/chat/QuickMessageSelect.vue';
import SavedImagePicker from '@/components/media/SavedImagePicker.vue';

const props = defineProps<{
  campaigns: any[];
  sourceGroups: any[];
  accounts: any[];
  selectedAccountIds: string[];
  loading: boolean;
  actionLoading: boolean;
  onPreview: (payload: Record<string, any>) => Promise<any>;
  onPreflight: (id: string) => Promise<any>;
}>();

const emit = defineEmits<{
  (e: 'reload'): void;
  (e: 'create', payload: Record<string, any>): void;
  (e: 'control', payload: { id: string; action: 'start' | 'pause' | 'resume' | 'stop' }): void;
  (e: 'remove', id: string): void;
  (e: 'viewLogs', campaignId: string): void;
  (e: 'exportLogs', campaignId: string): void;
}>();

const form = reactive({
  name: '',
  actionType: 'message' as 'message' | 'friend_request' | 'both',
  targetPreset: 'all',
  sourceGroupIds: [] as string[],
  accountIds: [...props.selectedAccountIds],
  messageTemplate: 'Xin chào {{name}}, mình gửi thông tin hỗ trợ bạn nhé!',
  imageAttachments: [] as SavedImageAttachment[],
  maxContacts: 50,
  delayMinSec: 15,
  delayMaxSec: 30,
  startTime: '',
  endTime: '',
  breakWindows: [] as Array<{ start: string; end: string }>,
  requireManualFriendConfirm: true,
});

watch(() => props.selectedAccountIds, (next) => {
  if (next.length) form.accountIds = [...next];
});

const previewResult = ref<any | null>(null);
const preflightDialog = reactive({ show: false, data: null as any | null });

const sampleText = computed(() =>
  (form.messageTemplate || '')
    .replace(/\{\{\s*name\s*\}\}/gi, 'Nguyễn Văn A')
    .replace(/\{\{\s*uid\s*\}\}/gi, '84901234567')
    .trim(),
);

const actionTypeOptions = [
  { title: 'Gửi tin nhắn Zalo (API hợp lệ)', value: 'message' },
  { title: 'Gửi lời mời kết bạn (Cần xác nhận)', value: 'friend_request' },
  { title: 'Cả kết bạn & nhắn tin (độc lập)', value: 'both' },
];
const targetPresetOptions = [
  { title: 'Tất cả thành viên (lọc tự động đồng ý/chống trùng)', value: 'all' },
  { title: 'Chưa từng tương tác', value: 'unprocessed' },
  { title: 'Chưa nhắn tin', value: 'not_messaged' },
  { title: 'Đã là bạn bè', value: 'friend' },
  { title: 'Chưa kết bạn', value: 'not_friend' },
];
const groupOptions = computed(() =>
  props.sourceGroups.map((g) => ({ title: g.name || g.groupId, value: g.groupId })),
);
const accountOptions = computed(() =>
  props.accounts.map((a) => ({
    title: `${a.displayName || a.zaloUid || a.id} (${a.status === 'connected' ? 'Online' : 'Offline'})`,
    value: a.id,
  })),
);

function appendToken(token: string) {
  form.messageTemplate = form.messageTemplate
    ? `${form.messageTemplate.trimEnd()} ${token}`
    : token;
}

function buildPayload() {
  return {
    name: form.name.trim() || `Chiến dịch ${new Date().toLocaleDateString('vi-VN')}`,
    actionType: form.actionType,
    sourceGroupIds: form.sourceGroupIds,
    accountIds: form.accountIds,
    targetFilters: { preset: form.targetPreset },
    messageTemplate: form.messageTemplate,
    imageAttachments: form.actionType === 'friend_request' ? [] : form.imageAttachments,
    maxContacts: form.maxContacts,
    delayMinSec: form.delayMinSec,
    delayMaxSec: form.delayMaxSec,
    startTime: form.startTime || null,
    endTime: form.endTime || null,
    breakWindows: form.breakWindows.filter((b) => b.start && b.end),
    requireManualFriendConfirm: form.requireManualFriendConfirm,
    allowAutoFriendApi: !form.requireManualFriendConfirm,
  };
}

function addBreakWindow() {
  form.breakWindows.push({ start: '12:00', end: '13:30' });
}
async function runPreview() {
  previewResult.value = await props.onPreview(buildPayload());
}
function submitCampaign() {
  emit('create', buildPayload());
}
async function runPreflight(id: string) {
  preflightDialog.data = await props.onPreflight(id);
  preflightDialog.show = true;
}

function progressPct(c: any) {
  if (!c.totalTargets) return 0;
  return Math.min(100, Math.round((c.processedCount / c.totalTargets) * 100));
}
function stateColor(s: string) {
  if (s === 'running') return 'primary';
  if (s === 'completed') return 'success';
  if (s === 'failed' || s === 'stopped') return 'error';
  if (s === 'paused') return 'warning';
  return 'default';
}
function stateLabel(s: string) {
  const map: Record<string, string> = {
    draft: 'Nháp',
    running: 'Đang chạy',
    paused: 'Tạm dừng',
    stopped: 'Đã dừng',
    completed: 'Hoàn thành',
    failed: 'Lỗi',
  };
  return map[s] ?? s;
}
function actionLabel(t: string) {
  if (t === 'friend_request') return 'Kết bạn';
  if (t === 'both') return 'Kết bạn + Nhắn tin';
  return 'Nhắn tin';
}
</script>

<style scoped>
.ic-root {
  width: 100%;
  max-width: 100%;
  min-width: 0;
}
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.gap-4 { gap: 16px; }
.ic-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding: 15px 20px;
  border-bottom: 1px solid var(--line, #e7eaf0);
  background: #ffffff;
}
.ic-head-meta {
  min-width: 0;
  flex: 1 1 280px;
}
.ic-head-title {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: 15px;
  font-weight: 700;
  color: #0f172a;
}
.ic-head-ico {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: #e0f2fe;
  color: #0c4a6e;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ic-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ic-builder-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(300px, 1fr);
  gap: 18px;
  padding: 18px 20px;
}
.ic-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.ic-section {
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.ic-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ic-section-title {
  font-size: 13px;
  font-weight: 700;
  color: #1e293b;
}
.ic-vars {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ic-var-chip {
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
.ic-var-chip:hover {
  background: #d0eaf8;
}
.ic-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.ic-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.ic-grid-limit {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.ic-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.ic-break-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
}
.ic-preview-card {
  border: 1px solid #d5e6f5;
  border-radius: 12px;
  background: linear-gradient(180deg, #f3f9fe 0%, #eaf3fb 100%);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ic-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  font-weight: 700;
  color: #0b5880;
}
.ic-preview-badge {
  font-size: 11px;
  font-weight: 600;
  background: #ffffff;
  color: #0f6fa0;
  border: 1px solid #bae0f5;
  border-radius: 999px;
  padding: 2px 9px;
}
.ic-zalo-bubble {
  align-self: flex-end;
  max-width: 92%;
  background: #d7ecf7;
  border: 1px solid #b4dcf2;
  border-radius: 12px 12px 4px 12px;
  padding: 10px 13px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}
.ic-zalo-text {
  font-size: 13px;
  line-height: 1.45;
  color: #0f172a;
  white-space: pre-wrap;
  word-break: break-word;
}
.ic-zalo-empty {
  font-size: 12px;
  color: #64748b;
  font-style: italic;
}
.ic-zalo-imgs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.ic-zalo-imgs img {
  width: 64px;
  height: 64px;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid #9fd0ee;
  background: #ffffff;
}
.ic-campaign-card {
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #f8fafd;
}
.ic-camp-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}
.ic-camp-info {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  flex: 1 1 320px;
}
.ic-camp-name {
  font-size: 14.5px;
  font-weight: 700;
  color: #0f172a;
}
.ic-camp-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12.5px;
  color: #475569;
}
.ic-camp-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
@media (max-width: 1120px) {
  .ic-builder-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 780px) {
  .ic-grid-2,
  .ic-grid-3,
  .ic-grid-limit {
    grid-template-columns: 1fr;
  }
}
</style>
