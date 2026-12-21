<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<template>
  <div class="sip-box">
    <div class="sip-head">
      <div class="sip-title-wrap">
        <v-icon size="18" color="primary">mdi-image-multiple-outline</v-icon>
        <span class="sip-title">{{ title }}</span>
        <span class="sip-counter">{{ modelValue.length }} / {{ limit }}</span>
      </div>
      <div class="sip-actions">
        <v-btn
          size="small"
          color="primary"
          variant="tonal"
          prepend-icon="mdi-cloud-upload-outline"
          :loading="uploading"
          :disabled="modelValue.length >= limit"
          @click="fileInputRef?.click()"
        >
          Tải ảnh mới (lưu Kho)
        </v-btn>
        <v-btn
          size="small"
          variant="outlined"
          prepend-icon="mdi-folder-multiple-image"
          :disabled="modelValue.length >= limit"
          @click="showLibrary = true"
        >
          Mở Kho ảnh
        </v-btn>
        <v-btn
          v-if="modelValue.length"
          size="small"
          variant="text"
          color="error"
          @click="clearAll"
        >
          Xóa hết
        </v-btn>
      </div>
    </div>

    <input
      ref="fileInputRef"
      class="sip-hidden-input"
      type="file"
      accept="image/jpeg,image/png,image/webp,image/gif"
      multiple
      @change="onUploadFiles"
    />

    <!-- Danh sách ảnh đang gắn vào tin nhắn / chiến dịch -->
    <div v-if="modelValue.length" class="sip-selected-strip">
      <div v-for="(img, idx) in modelValue" :key="attachmentKey(img, idx)" class="sip-selected-card">
        <img v-if="previewSrc(img)" :src="previewSrc(img)" :alt="img.name" class="sip-selected-img" />
        <div v-else class="sip-selected-ph">
          <v-icon size="22">mdi-image-outline</v-icon>
        </div>
        <span class="sip-order">#{{ idx + 1 }}</span>
        <button type="button" class="sip-remove" title="Gỡ ảnh" @click="removeAt(idx)">
          <v-icon size="13">mdi-close</v-icon>
        </button>
        <div class="sip-selected-name" :title="img.name">{{ img.name }}</div>
      </div>
    </div>

    <!-- Kệ chọn nhanh ảnh đã lưu trong Kho -->
    <div class="sip-library-shelf" :class="{ compact }">
      <div class="sip-shelf-head">
        <span class="sip-shelf-title">
          <v-icon size="14" color="primary">mdi-bookmark-multiple-outline</v-icon>
          Ảnh đã lưu trong Kho (bấm để gắn nhanh cho các lần sau)
        </span>
        <button type="button" class="sip-refresh" :disabled="loadingRecent" @click="loadRecent">
          <v-icon size="14" :class="{ spin: loadingRecent }">mdi-refresh</v-icon>
          Làm mới
        </button>
      </div>

      <div v-if="loadingRecent && !recentAssets.length" class="sip-shelf-empty">
        Đang tải ảnh đã lưu…
      </div>
      <div v-else-if="!recentAssets.length" class="sip-shelf-empty">
        Ảnh bạn tải lên ở đây sẽ tự động lưu vào Kho ảnh để dùng lại cho những lần sau mà không cần tải lại.
      </div>
      <div v-else class="sip-recent-grid">
        <button
          v-for="asset in recentAssets"
          :key="asset.id"
          type="button"
          class="sip-recent-item"
          :class="{ selected: isAssetSelected(asset) }"
          :title="`${asset.name} — Bấm để ${isAssetSelected(asset) ? 'bỏ chọn' : 'gắn nhanh'}`"
          @click="toggleRecentAsset(asset)"
        >
          <img v-if="asset.thumbnailUrl || asset.url" :src="asset.thumbnailUrl || asset.url || ''" :alt="asset.name" loading="lazy" />
          <div v-else class="sip-recent-ph">🖼</div>
          <span v-if="isAssetSelected(asset)" class="sip-recent-check">✓</span>
          <span class="sip-recent-name">{{ asset.name }}</span>
        </button>
      </div>
    </div>

    <Teleport to="body">
      <MediaPickerDialog
        v-if="showLibrary"
        :multiple="true"
        kind="image"
        @close="showLibrary = false"
        @pick="onPickFromLibrary"
      />
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import {
  listMedia,
  uploadMedia,
  type MediaAssetItem,
  type SavedImageAttachment,
} from '@/api/media';
import MediaPickerDialog from '@/components/media/MediaPickerDialog.vue';
import { useToast } from '@/composables/use-toast';

const props = withDefaults(
  defineProps<{
    modelValue: SavedImageAttachment[];
    maxImages?: number;
    title?: string;
    compact?: boolean;
  }>(),
  {
    maxImages: 5,
    title: 'Ảnh đính kèm (tự động lưu Kho để dùng lại)',
    compact: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: SavedImageAttachment[]];
}>();

const toast = useToast();
const limit = computed(() => Math.max(1, props.maxImages));
const fileInputRef = ref<HTMLInputElement | null>(null);
const uploading = ref(false);
const loadingRecent = ref(false);
const showLibrary = ref(false);
const recentAssets = ref<MediaAssetItem[]>([]);

function attachmentKey(img: SavedImageAttachment, idx: number) {
  return img.assetId || img.path || img.url || `${img.name}-${idx}`;
}

function previewSrc(img: SavedImageAttachment): string {
  return img.url || (img.path ? `/files/${img.path.replace(/^\/+/, '')}` : '');
}

function assetToAttachment(asset: MediaAssetItem): SavedImageAttachment | null {
  if (!asset.storageKey && !asset.id) return null;
  return {
    assetId: asset.id,
    name: asset.name,
    mimeType: asset.mimeType || 'image/webp',
    ...(asset.storageKey ? { path: asset.storageKey } : {}),
    ...(asset.url || asset.thumbnailUrl ? { url: asset.url || asset.thumbnailUrl || undefined } : {}),
    ...(asset.sizeBytes !== null && asset.sizeBytes !== undefined ? { size: asset.sizeBytes } : {}),
  };
}

function sameAttachment(a: SavedImageAttachment, b: SavedImageAttachment) {
  if (a.assetId && b.assetId) return a.assetId === b.assetId;
  if (a.path && b.path) return a.path === b.path;
  if (a.url && b.url) return a.url === b.url;
  return false;
}

function isAssetSelected(asset: MediaAssetItem): boolean {
  return props.modelValue.some((item) =>
    (item.assetId && item.assetId === asset.id) ||
    (item.path && asset.storageKey && item.path === asset.storageKey),
  );
}

async function loadRecent() {
  loadingRecent.value = true;
  try {
    recentAssets.value = await listMedia({ kind: 'image', sort: 'newest', limit: 12 });
  } catch {
    /* ignore */
  } finally {
    loadingRecent.value = false;
  }
}

async function onUploadFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const rawFiles = Array.from(input.files ?? []);
  input.value = '';
  if (!rawFiles.length) return;

  const remaining = limit.value - props.modelValue.length;
  if (remaining <= 0) {
    toast.warning(`Tối đa ${limit.value} ảnh đính kèm`);
    return;
  }

  const allowed = rawFiles.slice(0, remaining);
  if (rawFiles.length > remaining) {
    toast.warning(`Chỉ thêm tối đa ${remaining} ảnh nữa (giới hạn ${limit.value} ảnh)`);
  }

  uploading.value = true;
  try {
    const res = await uploadMedia(allowed, { visibility: 'public' });
    const next = [...props.modelValue];
    for (const a of res.assets) {
      const att: SavedImageAttachment = {
        assetId: a.id,
        name: a.name,
        mimeType: a.mimeType || 'image/webp',
        ...(a.storageKey ? { path: a.storageKey } : {}),
        ...(a.url || a.thumbnailUrl ? { url: a.url || a.thumbnailUrl || undefined } : {}),
        ...(a.sizeBytes !== undefined ? { size: a.sizeBytes } : {}),
      };
      if (!next.some((existing) => sameAttachment(existing, att)) && next.length < limit.value) {
        next.push(att);
      }
    }
    emit('update:modelValue', next);
    toast.success(`Đã tải & lưu ${res.assets.length} ảnh vào Kho ảnh`);
    await loadRecent();
  } catch (err: any) {
    toast.error(err?.response?.data?.error || 'Tải ảnh lên Kho thất bại');
  } finally {
    uploading.value = false;
  }
}

function toggleRecentAsset(asset: MediaAssetItem) {
  const att = assetToAttachment(asset);
  if (!att) return;
  const idx = props.modelValue.findIndex((item) => sameAttachment(item, att));
  if (idx >= 0) {
    const next = [...props.modelValue];
    next.splice(idx, 1);
    emit('update:modelValue', next);
    return;
  }
  if (props.modelValue.length >= limit.value) {
    toast.warning(`Chỉ chọn tối đa ${limit.value} ảnh`);
    return;
  }
  emit('update:modelValue', [...props.modelValue, att]);
}

function onPickFromLibrary(picked: MediaAssetItem[]) {
  const next = [...props.modelValue];
  for (const asset of picked) {
    const att = assetToAttachment(asset);
    if (!att) continue;
    if (!next.some((item) => sameAttachment(item, att)) && next.length < limit.value) {
      next.push(att);
    }
  }
  emit('update:modelValue', next);
}

function removeAt(idx: number) {
  const next = [...props.modelValue];
  next.splice(idx, 1);
  emit('update:modelValue', next);
}

function clearAll() {
  emit('update:modelValue', []);
}

onMounted(loadRecent);
</script>

<style scoped>
.sip-box {
  border: 1px solid #dce4ef;
  border-radius: 12px;
  background: #f8fafd;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.sip-title-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
}
.sip-title {
  font-size: 13px;
  font-weight: 700;
  color: #1e293b;
}
.sip-counter {
  font-size: 11px;
  font-weight: 700;
  font-family: var(--mono, monospace);
  padding: 1px 7px;
  border-radius: 999px;
  background: #e0f2fe;
  color: #0c4a6e;
}
.sip-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.sip-hidden-input {
  display: none;
}
.sip-selected-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 2px;
}
.sip-selected-card {
  position: relative;
  width: 82px;
  border: 1.5px solid #cbd5e1;
  border-radius: 10px;
  background: #ffffff;
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
}
.sip-selected-img,
.sip-selected-ph {
  width: 82px;
  height: 70px;
  object-fit: cover;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #eef2f6;
  color: #64748b;
}
.sip-selected-name {
  font-size: 10.5px;
  color: #334155;
  padding: 3px 5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  background: #ffffff;
}
.sip-order {
  position: absolute;
  top: 4px;
  left: 4px;
  background: rgba(15, 23, 42, 0.72);
  color: #ffffff;
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 999px;
}
.sip-remove {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 0;
  background: #ef4444;
  color: #ffffff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.sip-remove:hover {
  background: #dc2626;
}
.sip-library-shelf {
  border-top: 1px dashed #cbd5e1;
  padding-top: 9px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.sip-shelf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.sip-shelf-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  font-weight: 600;
  color: #475569;
}
.sip-refresh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: #0f6fa0;
  background: transparent;
  border: 0;
  padding: 2px 4px;
  cursor: pointer;
}
.sip-refresh:disabled {
  opacity: 0.5;
  cursor: default;
}
.sip-shelf-empty {
  font-size: 12px;
  color: #64748b;
  padding: 4px 0;
}
.sip-recent-grid {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 4px;
}
.sip-recent-item {
  position: relative;
  flex: 0 0 64px;
  width: 64px;
  border: 1.5px solid #dbe3ee;
  border-radius: 8px;
  background: #ffffff;
  padding: 0;
  overflow: hidden;
  cursor: pointer;
  text-align: left;
  transition: border-color 0.14s ease, transform 0.12s ease;
}
.sip-recent-item:hover {
  border-color: #1786be;
  transform: translateY(-1px);
}
.sip-recent-item.selected {
  border-color: #1786be;
  box-shadow: 0 0 0 2px rgba(23, 134, 190, 0.25);
}
.sip-recent-item img,
.sip-recent-ph {
  width: 64px;
  height: 50px;
  object-fit: cover;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #eef2f6;
}
.sip-recent-check {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #1786be;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
}
.sip-recent-name {
  display: block;
  font-size: 10px;
  color: #334155;
  padding: 2px 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
