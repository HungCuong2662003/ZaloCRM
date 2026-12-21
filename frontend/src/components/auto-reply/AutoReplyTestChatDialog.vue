<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <v-dialog :model-value="modelValue" max-width="760" @update:model-value="emit('update:modelValue', $event)">
    <v-card class="sim-dialog">
      <v-card-title class="d-flex align-center gap-2 border-b px-5 py-3">
        <v-icon color="primary">mdi-chat-processing-outline</v-icon>
        <span>Chat thử với Bot (Mô phỏng trước khi bật thật)</span>
        <v-spacer />
        <v-btn icon="mdi-close" size="small" variant="text" @click="emit('update:modelValue', false)" />
      </v-card-title>

      <v-card-text class="pa-4 d-flex flex-column gap-3">
        <div class="d-flex align-center gap-3 flex-wrap">
          <v-select
            v-model="selectedAccountId"
            :items="accountOptions"
            label="Dùng cấu hình Bot của"
            density="compact"
            variant="outlined"
            hide-details
            style="min-width: 240px; max-width: 300px"
          />
          <v-switch v-model="isFirstInbound" label="Tin nhắn đầu" color="primary" density="compact" hide-details />
          <v-switch v-model="isGroupSim" label="Mô phỏng tin nhóm" color="info" density="compact" hide-details />
          <v-spacer />
          <v-btn size="small" variant="outlined" prepend-icon="mdi-refresh" @click="messages = []">
            Xóa đoạn chat thử
          </v-btn>
        </div>

        <div class="sim-chat-box pa-3 d-flex flex-column gap-3">
          <div v-if="!messages.length" class="text-center text-caption text-medium-emphasis my-auto">
            Nhập tin nhắn bên dưới để kiểm tra cách Bot khớp từ khóa, tra Kho kiến thức, gọi AI hoặc chuyển nhân viên.
          </div>
          <div
            v-for="(m, idx) in messages"
            :key="idx"
            class="sim-msg-row"
            :class="m.role === 'user' ? 'is-user' : 'is-bot'"
          >
            <div class="sim-bubble">
              <div class="text-caption font-weight-bold mb-1">
                {{ m.role === 'user' ? 'Khách hàng (Thử)' : '🤖 Bot trả lời' }}
              </div>
              <div class="sim-text">{{ m.content }}</div>
              <div v-if="m.meta" class="d-flex flex-wrap gap-1 mt-2">
                <v-chip size="x-small" color="primary" variant="tonal">{{ m.meta.replyMode }}</v-chip>
                <v-chip size="x-small" :color="m.meta.status === 'SUCCESS' ? 'success' : 'warning'" variant="tonal">
                  {{ m.meta.status }}
                </v-chip>
                <v-chip v-if="m.meta.matchedRuleName" size="x-small" color="info" variant="tonal">
                  Rule: {{ m.meta.matchedRuleName }}
                </v-chip>
                <v-chip v-if="m.meta.knowledgeUsedCount" size="x-small" variant="tonal">
                  KB: {{ m.meta.knowledgeUsedCount }} mục
                </v-chip>
                <v-chip v-if="m.meta.needsHuman" size="x-small" color="error" variant="tonal">
                  Cần chuyển NV
                </v-chip>
                <v-chip v-if="m.meta.totalTokens" size="x-small" variant="tonal">
                  {{ m.meta.totalTokens }} tok · ${{ Number(m.meta.estimatedCostUsd || 0).toFixed(4) }}
                </v-chip>
              </div>
            </div>
          </div>
        </div>

        <div class="d-flex align-end gap-2">
          <v-textarea
            v-model="inputText"
            label="Nhập tin nhắn khách hỏi thử..."
            rows="2"
            auto-grow
            variant="outlined"
            density="compact"
            hide-details
            class="flex-1-1"
            @keydown.enter.exact.prevent="send"
          />
          <v-btn color="primary" variant="flat" prepend-icon="mdi-send" :loading="loading" :disabled="!inputText.trim()" @click="send">
            Gửi thử
          </v-btn>
        </div>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { BotAccountRow } from '@/composables/use-auto-reply';

const props = defineProps<{
  modelValue: boolean;
  bots: BotAccountRow[];
  initialAccountId?: string;
  onSimulate: (payload: {
    accountId?: string | null;
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; content: string }>;
    isFirstInbound?: boolean;
    threadType?: 'user' | 'group';
  }) => Promise<any>;
}>();

const emit = defineEmits<{
  'update:modelValue': [val: boolean];
}>();

const selectedAccountId = ref<string>('');
const isFirstInbound = ref(false);
const isGroupSim = ref(false);
const inputText = ref('');
const loading = ref(false);
const messages = ref<Array<{ role: 'user' | 'assistant'; content: string; meta?: any }>>([]);

watch(
  () => [props.modelValue, props.initialAccountId] as const,
  ([open, initialId]) => {
    if (open) {
      selectedAccountId.value = initialId || '';
    }
  },
  { immediate: true },
);

const accountOptions = computed(() => [
  { title: 'Cấu hình mặc định hệ thống', value: '' },
  ...props.bots.map((b) => ({ title: b.displayName, value: b.accountId })),
]);

async function send() {
  const text = inputText.value.trim();
  if (!text || loading.value) return;
  inputText.value = '';
  const history = messages.value.map((m) => ({ role: m.role, content: m.content }));
  messages.value.push({ role: 'user', content: text });
  loading.value = true;
  try {
    const res = await props.onSimulate({
      accountId: selectedAccountId.value || null,
      message: text,
      history,
      isFirstInbound: isFirstInbound.value,
      threadType: isGroupSim.value ? 'group' : 'user',
    });
    const reply = res.replyText || (res.errorMessage ? `(Không trả lời: ${res.errorMessage})` : '(Bot bỏ qua / chưa khớp từ khóa)');
    messages.value.push({ role: 'assistant', content: reply, meta: res });
  } catch (err: any) {
    messages.value.push({
      role: 'assistant',
      content: `Lỗi mô phỏng: ${err?.response?.data?.error || err?.message || 'Thất bại'}`,
    });
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.gap-1 { gap: 4px; }
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.sim-chat-box {
  height: 360px;
  overflow-y: auto;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
}
.sim-msg-row { display: flex; }
.sim-msg-row.is-user { justify-content: flex-end; }
.sim-msg-row.is-bot { justify-content: flex-start; }
.sim-bubble {
  max-width: 78%;
  padding: 10px 14px;
  border-radius: 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
}
.sim-msg-row.is-user .sim-bubble {
  background: #e0f2fe;
  border-color: #bae6fd;
}
.sim-text { white-space: pre-wrap; word-break: break-word; font-size: 13.5px; color: #0f172a; }
</style>
