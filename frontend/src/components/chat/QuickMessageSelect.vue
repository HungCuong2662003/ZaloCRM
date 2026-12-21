<template>
  <div class="quick-message-select">
    <v-select
      v-model="selectedId"
      :items="templates"
      item-title="name"
      item-value="id"
      label="Tin nhắn nhanh"
      variant="outlined"
      density="compact"
      hide-details
      clearable
      :loading="loading"
      @update:model-value="applySelected"
    >
      <template #item="{ props: itemProps, item }">
        <v-list-item v-bind="itemProps">
          <template #append>
            <span v-if="attachmentCount(item) > 0" class="qm-img-badge">
              📷 {{ attachmentCount(item) }} ảnh
            </span>
          </template>
          <v-list-item-subtitle>{{ preview(item) }}</v-list-item-subtitle>
        </v-list-item>
      </template>
    </v-select>
    <v-btn
      variant="outlined"
      prepend-icon="mdi-content-save-outline"
      :loading="saving"
      :disabled="!canSaveCurrent"
      @click="saveCurrent"
    >
      Lưu tin này
    </v-btn>
    <v-btn icon="mdi-refresh" variant="text" :loading="loading" title="Tải lại mẫu" @click="loadTemplates" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { SavedImageAttachment } from '@/api/media';
import { useMessageTemplates, type MessageTemplate } from '@/composables/use-message-templates';
import { useToast } from '@/composables/use-toast';

const props = defineProps<{
  modelValue: string;
  attachments?: SavedImageAttachment[];
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  'update:attachments': [value: SavedImageAttachment[]];
}>();

const selectedId = ref<string | null>(null);
const toast = useToast();
const { templates, loading, saving, fetchTemplates, createTemplate, trackUse } = useMessageTemplates();
const currentText = computed(() => props.modelValue.trim());
const currentAttachments = computed(() => props.attachments ?? []);
const canSaveCurrent = computed(() => currentText.value.length > 0 || currentAttachments.value.length > 0);

function rawTemplate(value: MessageTemplate | { raw?: MessageTemplate }): MessageTemplate {
  return ((value as { raw?: MessageTemplate }).raw ?? value) as MessageTemplate;
}

function attachmentCount(value: MessageTemplate | { raw?: MessageTemplate }): number {
  const template = rawTemplate(value);
  return Array.isArray(template?.contentRich?.attachments) ? template.contentRich!.attachments!.length : 0;
}

function preview(value: MessageTemplate | { raw?: MessageTemplate }): string {
  const template = rawTemplate(value);
  const txt = (template?.contentRich?.text || template?.content || '').replace(/\s+/g, ' ').slice(0, 120);
  const count = attachmentCount(template);
  if (!txt && count) return `[Tin nhắn kèm ${count} ảnh]`;
  return txt;
}

function defaultName(content: string, attCount: number): string {
  const first = content.split(/\r?\n/).find(Boolean)?.slice(0, 60);
  if (first) return first;
  return attCount ? `Mẫu kèm ${attCount} ảnh` : 'Tin nhắn nhanh';
}

async function loadTemplates() {
  await fetchTemplates({ includeArchived: false });
}

async function applySelected(id: string | null) {
  if (!id) return;
  const template = templates.value.find((item) => item.id === id);
  if (!template) return;
  const nextText = template.contentRich?.text ?? template.content ?? '';
  emit('update:modelValue', nextText === '[Tin nhắn kèm ảnh]' && template.contentRich?.text === '' ? '' : nextText);
  if (props.attachments !== undefined) {
    const nextImages = Array.isArray(template.contentRich?.attachments)
      ? template.contentRich!.attachments!.map((img) => ({ ...img }))
      : [];
    emit('update:attachments', nextImages);
  }
  await trackUse(id);
}

async function saveCurrent() {
  const text = currentText.value;
  const atts = currentAttachments.value.map((img) => ({ ...img }));
  if (!text && !atts.length) return;
  const sig = JSON.stringify({
    text,
    paths: atts.map((a) => a.assetId || a.path || a.url || a.name),
  });
  const exists = templates.value.find((item) => {
    const itemText = (item.contentRich?.text ?? item.content ?? '').trim();
    const itemAtts = Array.isArray(item.contentRich?.attachments) ? item.contentRich!.attachments! : [];
    const itemSig = JSON.stringify({
      text: itemText,
      paths: itemAtts.map((a) => a.assetId || a.path || a.url || a.name),
    });
    return itemSig === sig;
  });
  if (exists) {
    selectedId.value = exists.id;
    toast.warning('Tin này (kèm ảnh) đã có trong mẫu');
    return;
  }
  const suggested = defaultName(text, atts.length);
  const name = window.prompt('Tên tin nhắn nhanh', suggested);
  if (name === null) return;
  const saved = await createTemplate({
    name: name.trim() || suggested,
    content: text || (name.trim() || suggested),
    contentRich: {
      text,
      styles: [],
      ...(atts.length ? { attachments: atts } : {}),
    },
    category: 'quick',
    visibility: 'private',
  });
  templates.value.unshift(saved);
  selectedId.value = saved.id;
  toast.success(atts.length ? `Đã lưu tin nhắn nhanh kèm ${atts.length} ảnh` : 'Đã lưu tin nhắn nhanh');
}

onMounted(loadTemplates);
</script>

<style scoped>
.quick-message-select {
  display: grid;
  grid-template-columns: minmax(200px, 1fr) auto auto;
  gap: 8px;
  align-items: center;
}
.qm-img-badge {
  font-size: 11px;
  font-weight: 600;
  color: #0c4a6e;
  background: #e0f2fe;
  border: 1px solid #7dd3fc;
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}
@media (max-width: 700px) {
  .quick-message-select {
    grid-template-columns: 1fr;
  }
}
</style>
