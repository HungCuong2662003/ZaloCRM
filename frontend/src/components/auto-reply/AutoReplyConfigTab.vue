<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="d-flex flex-column gap-4">
    <!-- Thanh chọn đối tượng cấu hình -->
    <v-card variant="outlined" class="pa-4">
      <div class="d-flex align-center gap-4 flex-wrap">
        <v-select
          :model-value="targetAccountId"
          :items="targetOptions"
          item-title="title"
          item-value="value"
          label="Đối tượng cấu hình"
          variant="outlined"
          density="compact"
          hide-details
          class="cfg-target-select"
          @update:model-value="(val) => emit('selectTarget', String(val || '__default__'))"
        />
        <v-switch
          v-if="targetAccountId !== '__default__'"
          v-model="form.overrideDefault"
          label="Ghi đè cấu hình mặc định"
          color="warning"
          density="compact"
          hide-details
        />
        <v-switch
          v-if="targetAccountId !== '__default__'"
          v-model="form.enabled"
          label="Bật Bot cho nick này"
          color="success"
          density="compact"
          hide-details
        />
        <v-spacer />
        <v-btn
          color="primary"
          variant="flat"
          prepend-icon="mdi-content-save-outline"
          :loading="actionLoading"
          @click="save"
        >
          Lưu cấu hình
        </v-btn>
      </div>
      <v-alert
        v-if="targetAccountId !== '__default__' && !form.overrideDefault"
        type="info"
        variant="tonal"
        density="compact"
        class="mt-3"
      >
        Tài khoản này đang dùng chung <b>Cấu hình mặc định toàn hệ thống</b> (trừ nút Bật/Tắt riêng). Bật <b>"Ghi đè cấu hình mặc định"</b> nếu muốn thiết lập riêng cho nick này.
      </v-alert>
    </v-card>

    <v-progress-linear v-if="loading" indeterminate color="primary" />

    <!-- 1. Chế độ trả lời & Nhà cung cấp AI -->
    <v-card variant="outlined">
      <v-card-title class="border-b px-5 py-3 text-subtitle-1 font-weight-bold d-flex align-center gap-2">
        <v-icon color="primary" size="20">mdi-robot-outline</v-icon>
        1. Chế độ trả lời &amp; Kết nối AI
      </v-card-title>
      <v-card-text class="d-flex flex-column gap-4 pt-4">
        <div class="cfg-2col align-start">
          <v-select
            v-model="form.replyMode"
            :items="replyModeOptions"
            label="Chế độ trả lời"
            variant="outlined"
            density="compact"
            :hint="replyModeHint"
            persistent-hint
          />
          <v-text-field
            v-model.number="form.replyCooldownSec"
            type="number"
            min="0"
            max="300"
            label="Giãn nhịp giữa 2 lần trả lời (giây)"
            hint="Nên để 2–5 giây để tránh spam khi khách gửi liên tiếp"
            persistent-hint
            variant="outlined"
            density="compact"
          />
        </div>

        <v-alert
          v-if="!needsAi"
          type="info"
          variant="tonal"
          density="compact"
        >
          <span v-if="form.replyMode === 'keyword'">
            Chế độ <b>Chỉ theo từ khóa</b> chạy ngay không cần AI API Key. Bạn hãy tạo các quy tắc ở tab <b>3. Quy tắc từ khóa</b> rồi bấm <b>Chat thử Bot</b>.
          </span>
          <span v-else>
            Chế độ <b>Trả lời mặc định</b> chỉ dùng Lời chào / Tin ngoài giờ / Tin nhân viên bận ở Mục 2 bên dưới, không cần AI API Key.
          </span>
        </v-alert>

        <template v-else>
          <div class="cfg-2col">
            <v-select
              v-model="form.aiProvider"
              :items="providerOptions"
              label="Nhà cung cấp AI"
              variant="outlined"
              density="compact"
              hide-details
              @update:model-value="onProviderChange"
            />
            <div>
              <v-text-field
                v-model="form.aiModel"
                label="Model AI"
                placeholder="gpt-4o-mini hoặc gemini-2.5-flash"
                variant="outlined"
                density="compact"
                hide-details
              />
              <div class="d-flex align-center gap-1 mt-1 flex-wrap">
                <span class="text-caption text-medium-emphasis mr-1">Gợi ý nhanh:</span>
                <v-chip
                  v-for="m in suggestedModels"
                  :key="m.model"
                  size="x-small"
                  :color="form.aiModel === m.model ? 'primary' : 'default'"
                  variant="tonal"
                  style="cursor: pointer"
                  @click="pickSuggestedModel(m)"
                >
                  {{ m.model }}
                </v-chip>
              </div>
            </div>
            <v-text-field
              v-model="apiKeyInput"
              type="password"
              label="API Key"
              :placeholder="form.hasAiApiKey ? `Đã lưu (${form.aiApiKeyMask}) — để trống nếu giữ nguyên` : 'Dán API Key của OpenAI / Gemini...'"
              variant="outlined"
              density="compact"
              hide-details
              autocomplete="new-password"
            />
            <v-text-field
              v-model="form.aiBaseUrl"
              label="Base URL (tùy chọn)"
              placeholder="Để trống nếu dùng mặc định nhà cung cấp"
              variant="outlined"
              density="compact"
              hide-details
            />
          </div>

          <div class="cfg-3col">
            <v-text-field
              v-model.number="form.maxReplyLength"
              type="number"
              min="50"
              max="4000"
              label="Giới hạn độ dài trả lời (ký tự)"
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-text-field
              v-model.number="form.maxHistoryMessages"
              type="number"
              min="0"
              max="30"
              label="Số tin lịch sử gửi kèm AI"
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-text-field
              v-model.number="form.temperature"
              type="number"
              min="0"
              max="1.5"
              step="0.1"
              label="Độ sáng tạo AI (0 = bám sát, 1 = tự do)"
              variant="outlined"
              density="compact"
              hide-details
            />
          </div>

          <div class="d-flex align-center gap-3 flex-wrap">
            <v-chip v-if="form.hasAiApiKey" size="small" color="success" variant="tonal">
              Key đang lưu: {{ form.aiApiKeyMask }}
            </v-chip>
            <v-checkbox
              v-if="form.hasAiApiKey"
              v-model="clearApiKey"
              label="Xóa API Key đã lưu"
              density="compact"
              hide-details
            />
            <v-spacer />
            <v-btn
              variant="outlined"
              color="primary"
              prepend-icon="mdi-connection"
              :loading="testingAi"
              @click="runTestAi"
            >
              Kiểm tra kết nối AI
            </v-btn>
          </div>

          <v-alert v-if="testResult" :type="testResult.ok ? 'success' : 'error'" variant="tonal" density="compact">
            <template v-if="testResult.ok">
              Kết nối thành công ({{ testResult.latencyMs }}ms · {{ testResult.provider }} / {{ testResult.model }}): "{{ testResult.replyPreview }}"
            </template>
            <template v-else>
              Kết nối thất bại ({{ testResult.latencyMs }}ms): {{ testResult.error }}
            </template>
          </v-alert>

          <v-textarea
            v-model="form.systemPrompt"
            label="System Prompt (vai trò & phong cách trả lời của Bot)"
            rows="3"
            variant="outlined"
            hide-details
          />
        </template>
      </v-card-text>
    </v-card>

    <!-- 2. Tin nhắn mặc định, Giờ làm việc & Chuyển tiếp nhân viên -->
    <v-card variant="outlined">
      <v-card-title class="border-b px-5 py-3 text-subtitle-1 font-weight-bold d-flex align-center gap-2">
        <v-icon color="primary" size="20">mdi-clock-outline</v-icon>
        2. Tin nhắn mặc định, Giờ làm việc &amp; Chuyển tiếp nhân viên
      </v-card-title>
      <v-card-text class="d-flex flex-column gap-4 pt-4">
        <div class="d-flex align-center gap-6 flex-wrap">
          <v-switch v-model="form.workingHoursEnabled" label="Bật kiểm tra giờ làm việc" color="primary" density="compact" hide-details />
          <v-switch v-model="form.staffBusyMode" label="Bật chế độ Nhân viên đang bận" color="warning" density="compact" hide-details />
        </div>

        <template v-if="form.workingHoursEnabled">
          <div class="cfg-3col">
            <v-text-field v-model="form.workingHoursJson.start" type="time" label="Giờ bắt đầu" variant="outlined" density="compact" hide-details />
            <v-text-field v-model="form.workingHoursJson.end" type="time" label="Giờ kết thúc" variant="outlined" density="compact" hide-details />
            <v-select
              v-model="form.workingHoursJson.days"
              :items="weekdayOptions"
              item-title="title"
              item-value="value"
              label="Ngày làm việc (+07:00)"
              multiple
              chips
              variant="outlined"
              density="compact"
              hide-details
            />
          </div>
          <v-textarea
            v-model="form.offHoursMessage"
            label="Thông báo tự động ngoài giờ làm việc"
            placeholder="Hiện ngoài giờ làm việc, shop sẽ phản hồi lại vào sáng mai ạ."
            rows="2"
            variant="outlined"
            hide-details
          />
        </template>

        <v-textarea
          v-if="form.staffBusyMode"
          v-model="form.staffBusyMessage"
          label="Thông báo khi nhân viên đang bận"
          placeholder="Hiện nhân viên đang bận, vui lòng đợi trong giây lát ạ."
          rows="2"
          variant="outlined"
          hide-details
        />

        <div class="cfg-2col">
          <v-textarea
            v-model="form.greetingMessage"
            label="Lời chào mặc định"
            placeholder="Xin chào anh/chị! Em có thể hỗ trợ gì cho mình ạ?"
            rows="2"
            variant="outlined"
            hide-details
          />
          <v-textarea
            v-model="form.handoffMessage"
            label="Thông báo khi chuyển cho nhân viên"
            placeholder="Em xin phép chuyển thông tin sang nhân viên hỗ trợ mình ngay ạ."
            rows="2"
            variant="outlined"
            hide-details
          />
          <v-textarea
            v-if="form.replyMode === 'hybrid'"
            v-model="form.fallbackMessage"
            label="Nội dung dự phòng khi AI lỗi (chế độ Kết hợp)"
            placeholder="Cảm ơn anh/chị đã nhắn tin, nhân viên sẽ phản hồi sớm nhất ạ."
            rows="2"
            variant="outlined"
            hide-details
          />
          <div class="cfg-2col" style="gap: 12px;">
            <v-text-field
              v-model.number="form.handoffAutoPauseMinutes"
              type="number"
              min="0"
              label="Tạm dừng bot khi NV nhắn (phút)"
              hint="0 = tạm dừng hẳn đến khi bật lại"
              persistent-hint
              variant="outlined"
              density="compact"
            />
            <v-text-field
              v-model.number="form.logRetentionDays"
              type="number"
              min="1"
              max="3650"
              label="Thời hạn lưu nhật ký (ngày)"
              hint="Tự xóa log quá hạn"
              persistent-hint
              variant="outlined"
              density="compact"
            />
          </div>
        </div>
      </v-card-text>
    </v-card>

    <!-- 3. Phạm vi trả lời & Kho kiến thức -->
    <v-card variant="outlined">
      <v-card-title class="border-b px-5 py-3 text-subtitle-1 font-weight-bold d-flex align-center gap-2">
        <v-icon color="primary" size="20">mdi-shield-check-outline</v-icon>
        3. Phạm vi trả lời, Loại trừ &amp; Kho kiến thức
      </v-card-title>
      <v-card-text class="d-flex flex-column gap-4 pt-4">
        <div class="d-flex gap-6 flex-wrap">
          <v-switch v-model="form.replyPrivateMessages" label="Trả lời tin nhắn riêng (1-1)" color="primary" density="compact" hide-details />
          <v-switch v-model="form.replyGroupMessages" label="Trả lời trong nhóm được cấp quyền" color="primary" density="compact" hide-details />
        </div>

        <template v-if="form.replyGroupMessages">
          <v-switch v-model="form.groupRequireMentionOrCommand" label="Trong nhóm chỉ trả lời khi @nhắc tên hoặc gõ lệnh" color="primary" density="compact" hide-details />
          <div class="cfg-2col">
            <v-select
              v-model="form.allowedGroupIds"
              :items="groupItems"
              item-title="title"
              item-value="value"
              label="Nhóm được phép trả lời (để trống = tất cả trừ DS loại trừ)"
              multiple
              chips
              closable-chips
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-select
              v-model="form.excludedGroupIds"
              :items="groupItems"
              item-title="title"
              item-value="value"
              label="Nhóm loại trừ (bot không trả lời)"
              multiple
              chips
              closable-chips
              variant="outlined"
              density="compact"
              hide-details
            />
            <v-text-field
              v-model="triggerKeywordsText"
              label="Lệnh kích hoạt trong nhóm (cách nhau dấu phẩy)"
              placeholder="/bot, @bot, hỗ trợ"
              variant="outlined"
              density="compact"
              hide-details
            />
          </div>
        </template>

        <div class="cfg-2col">
          <v-text-field
            v-model="excludedUsersText"
            label="UID người dùng loại trừ (cách nhau dấu phẩy)"
            placeholder="uid1, uid2..."
            variant="outlined"
            density="compact"
            hide-details
          />
          <v-select
            v-model="form.knowledgeBaseIds"
            :items="kbItems"
            item-title="title"
            item-value="value"
            label="Bộ kiến thức gán thêm riêng cho bot này"
            multiple
            chips
            closable-chips
            variant="outlined"
            density="compact"
            hide-details
          />
        </div>

        <div class="d-flex gap-6 flex-wrap">
          <v-switch v-model="form.useSharedKnowledge" label="Dùng chung Kho kiến thức toàn hệ thống" color="primary" density="compact" hide-details />
          <v-switch v-model="form.strictKnowledgeOnly" label="Không tự bịa — thiếu dữ liệu sẽ chuyển nhân viên" color="primary" density="compact" hide-details />
        </div>
      </v-card-text>
    </v-card>

    <!-- Thanh lưu cuối trang để đỡ phải cuộn lên -->
    <div class="d-flex justify-end">
      <v-btn
        color="primary"
        variant="flat"
        size="large"
        prepend-icon="mdi-content-save-outline"
        :loading="actionLoading"
        @click="save"
      >
        Lưu cấu hình Auto Reply Bot
      </v-btn>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { BotAccountRow, BotConfigDto } from '@/composables/use-auto-reply';

const props = defineProps<{
  targetAccountId: string;
  bots: BotAccountRow[];
  config: BotConfigDto | null;
  groups: Array<{ groupId: string; name: string; totalMembers: number }>;
  knowledgeBases: any[];
  loading: boolean;
  actionLoading: boolean;
  onTestAi: (payload: any) => Promise<any>;
}>();

const emit = defineEmits<{
  selectTarget: [targetId: string];
  save: [payload: { targetAccountId: string; patch: Record<string, any> }];
}>();

const replyModeOptions = [
  { title: 'Kết hợp (Từ khóa → AI → Dự phòng)', value: 'hybrid' },
  { title: 'Chỉ theo từ khóa (Không cần AI Key)', value: 'keyword' },
  { title: 'Trả lời bằng AI', value: 'ai' },
  { title: 'Trả lời mặc định (Chào / Ngoài giờ / Bận)', value: 'default' },
];

const providerOptions = [
  { title: 'OpenAI API', value: 'openai' },
  { title: 'Google Gemini API', value: 'gemini' },
  { title: 'Endpoint tương thích OpenAI', value: 'openai_compat' },
];

const weekdayOptions = [
  { title: 'Thứ 2', value: 1 },
  { title: 'Thứ 3', value: 2 },
  { title: 'Thứ 4', value: 3 },
  { title: 'Thứ 5', value: 4 },
  { title: 'Thứ 6', value: 5 },
  { title: 'Thứ 7', value: 6 },
  { title: 'Chủ nhật', value: 0 },
];

const suggestedModels = [
  { provider: 'gemini', model: 'gemini-2.5-flash' },
  { provider: 'gemini', model: 'gemini-2.0-flash' },
  { provider: 'openai', model: 'gpt-4o-mini' },
];

const needsAi = computed(() => form.replyMode === 'ai' || form.replyMode === 'hybrid');

const replyModeHint = computed(() => {
  if (form.replyMode === 'hybrid') return 'Ưu tiên khớp quy tắc từ khóa trước; nếu không khớp sẽ gọi AI tra Kho kiến thức; nếu AI lỗi dùng câu dự phòng.';
  if (form.replyMode === 'keyword') return 'Chỉ phản hồi khi tin nhắn khớp quy tắc ở Tab 3. Không tốn chi phí AI.';
  if (form.replyMode === 'ai') return 'Bot luôn dùng AI + Kho kiến thức ở Tab 4 để trả lời và tự chuyển nhân viên khi thiếu dữ liệu.';
  return 'Luôn trả lời bằng Lời chào / Thông báo ngoài giờ / Nhân viên bận.';
});

function onProviderChange(provider: string) {
  if (provider === 'gemini' && (!form.aiModel || form.aiModel === 'gpt-4o-mini')) {
    form.aiModel = 'gemini-2.5-flash';
  } else if (provider === 'openai' && (!form.aiModel || form.aiModel.startsWith('gemini'))) {
    form.aiModel = 'gpt-4o-mini';
  }
}

function pickSuggestedModel(item: { provider: string; model: string }) {
  form.aiProvider = item.provider;
  form.aiModel = item.model;
}

const targetOptions = computed(() => [
  { title: 'Cấu hình mặc định toàn hệ thống', value: '__default__' },
  ...props.bots.map((b) => ({
    title: `${b.displayName}${b.overrideDefault ? ' (Ghi đè riêng)' : ''}`,
    value: b.accountId,
  })),
]);

const groupItems = computed(() =>
  props.groups.map((g) => ({
    title: `${g.name || g.groupId} (${g.groupId})`,
    value: g.groupId,
  })),
);

const kbItems = computed(() =>
  props.knowledgeBases.map((k) => ({
    title: `${k.name}${k.isShared ? ' [Dùng chung]' : ' [Riêng]'}`,
    value: k.id,
  })),
);

const form = reactive<any>({
  overrideDefault: false,
  enabled: false,
  replyMode: 'hybrid',
  aiProvider: 'openai',
  aiBaseUrl: '',
  hasAiApiKey: false,
  aiApiKeyMask: '',
  aiModel: 'gpt-4o-mini',
  systemPrompt: '',
  maxReplyLength: 500,
  maxHistoryMessages: 10,
  temperature: 0.3,
  greetingMessage: '',
  offHoursMessage: '',
  staffBusyMessage: '',
  fallbackMessage: '',
  handoffMessage: '',
  workingHoursEnabled: false,
  workingHoursJson: { timezone: '+07:00', days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '18:00' },
  staffBusyMode: false,
  replyPrivateMessages: true,
  replyGroupMessages: false,
  allowedGroupIds: [] as string[],
  groupRequireMentionOrCommand: true,
  groupTriggerKeywords: ['/bot', '@bot'],
  excludedUserUids: [] as string[],
  excludedGroupIds: [] as string[],
  useSharedKnowledge: true,
  knowledgeBaseIds: [] as string[],
  strictKnowledgeOnly: true,
  handoffAutoPauseMinutes: 60,
  logRetentionDays: 90,
  replyCooldownSec: 3,
});

const apiKeyInput = ref('');
const clearApiKey = ref(false);
const triggerKeywordsText = ref('/bot, @bot');
const excludedUsersText = ref('');
const testingAi = ref(false);
const testResult = ref<any | null>(null);

watch(
  () => props.config,
  (cfg) => {
    if (!cfg) return;
    Object.assign(form, JSON.parse(JSON.stringify(cfg)));
    if (!form.workingHoursJson) {
      form.workingHoursJson = { timezone: '+07:00', days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '18:00' };
    }
    apiKeyInput.value = '';
    clearApiKey.value = false;
    testResult.value = null;
    triggerKeywordsText.value = (cfg.groupTriggerKeywords ?? []).join(', ');
    excludedUsersText.value = (cfg.excludedUserUids ?? []).join(', ');
  },
  { immediate: true },
);

async function runTestAi() {
  testingAi.value = true;
  testResult.value = null;
  try {
    testResult.value = await props.onTestAi({
      accountId: props.targetAccountId === '__default__' ? null : props.targetAccountId,
      provider: form.aiProvider,
      baseUrl: form.aiBaseUrl || null,
      apiKey: apiKeyInput.value.trim() || undefined,
      model: form.aiModel,
    });
  } catch (err: any) {
    testResult.value = {
      ok: false,
      latencyMs: 0,
      error: err?.response?.data?.error || err?.message || 'Lỗi kiểm tra kết nối AI',
    };
  } finally {
    testingAi.value = false;
  }
}

function save() {
  const patch: Record<string, any> = {
    overrideDefault: form.overrideDefault,
    enabled: form.enabled,
    replyMode: form.replyMode,
    aiProvider: form.aiProvider,
    aiBaseUrl: form.aiBaseUrl || null,
    aiModel: form.aiModel,
    systemPrompt: form.systemPrompt,
    maxReplyLength: form.maxReplyLength,
    maxHistoryMessages: form.maxHistoryMessages,
    temperature: form.temperature,
    greetingMessage: form.greetingMessage,
    offHoursMessage: form.offHoursMessage,
    staffBusyMessage: form.staffBusyMessage,
    fallbackMessage: form.fallbackMessage,
    handoffMessage: form.handoffMessage,
    workingHoursEnabled: form.workingHoursEnabled,
    workingHoursJson: form.workingHoursJson,
    staffBusyMode: form.staffBusyMode,
    replyPrivateMessages: form.replyPrivateMessages,
    replyGroupMessages: form.replyGroupMessages,
    allowedGroupIds: form.allowedGroupIds,
    groupRequireMentionOrCommand: form.groupRequireMentionOrCommand,
    groupTriggerKeywords: triggerKeywordsText.value
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
    excludedUserUids: excludedUsersText.value
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
    excludedGroupIds: form.excludedGroupIds,
    useSharedKnowledge: form.useSharedKnowledge,
    knowledgeBaseIds: form.knowledgeBaseIds,
    strictKnowledgeOnly: form.strictKnowledgeOnly,
    handoffAutoPauseMinutes: form.handoffAutoPauseMinutes,
    logRetentionDays: form.logRetentionDays,
    replyCooldownSec: form.replyCooldownSec,
  };
  if (clearApiKey.value) patch.clearApiKey = true;
  else if (apiKeyInput.value.trim()) patch.aiApiKey = apiKeyInput.value.trim();

  emit('save', { targetAccountId: props.targetAccountId, patch });
}
</script>

<style scoped>
.cfg-target-select {
  min-width: 260px;
  max-width: 360px;
  flex: 1 1 280px;
}
.cfg-2col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.cfg-3col {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
@media (max-width: 960px) {
  .cfg-2col,
  .cfg-3col {
    grid-template-columns: 1fr;
  }
}
</style>
