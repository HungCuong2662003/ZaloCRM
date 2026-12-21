<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright (C) 2026 Nguyễn Tiến Lộc -->
<!--
  CommunityMarketingShell — menu Marketing cho bản COMMUNITY (open-core).
  Chỉ gồm chức năng CORE: Quét nhóm + Tệp khách hàng. KHÔNG chứa chức năng EE
  (triggers/sequences/blocks/broadcasts/care…). Route /marketing này chỉ đăng ký
  khi !isExtension (xem router/index.ts) nên KHÔNG đụng shell Marketing của EE.
-->
<template>
  <div class="ce-marketing-shell">
    <aside class="mkt-side ce-mkt-sidebar">
      <div class="mkt-brand">
        <div class="mi">
          <v-icon size="20">mdi-bullhorn-variant-outline</v-icon>
        </div>
        <div>
          <div class="mt">Marketing</div>
          <div class="ms">Quét nhóm &amp; tệp khách hàng</div>
        </div>
      </div>

      <nav class="mkt-nav ce-mkt-nav" aria-label="Menu Marketing">
        <!-- Cụm 1: Nhóm Zalo (menu cha xổ con) -->
        <div class="ce-mkt-group">
          <button
            type="button"
            class="ce-mkt-parent"
            :class="{ 'has-active': isZaloGroupsActive, 'is-open': isGroupsOpen }"
            :aria-expanded="isGroupsOpen"
            @click="toggleZaloGroups"
          >
            <span class="ce-mkt-ico">
              <v-icon size="18">mdi-account-group-outline</v-icon>
            </span>
            <span class="ce-mkt-meta">
              <span class="ce-mkt-label">Nhóm Zalo</span>
              <span class="ce-mkt-desc">Quản lý, quét TV &amp; link nhóm</span>
            </span>
            <v-icon size="17" class="ce-mkt-chevron" :class="{ rotated: !isGroupsOpen }">
              mdi-chevron-down
            </v-icon>
          </button>

          <div v-show="isGroupsOpen" class="ce-mkt-children">
            <RouterLink
              v-for="item in zaloGroupItems"
              :key="item.to"
              :to="item.to"
              class="mkt-link ce-mkt-link ce-mkt-sublink"
              :class="{ 'is-active': isActive(item.to) }"
            >
              <span class="ce-mkt-subico">
                <v-icon size="16">{{ item.icon }}</v-icon>
              </span>
              <span class="ce-mkt-meta">
                <span class="ce-mkt-label">{{ item.label }}</span>
                <span class="ce-mkt-desc">{{ item.desc }}</span>
              </span>
            </RouterLink>
          </div>
        </div>

        <!-- Cụm 2: Thành viên & Tương tác -->
        <div class="ce-mkt-section">
          <div class="ce-mkt-section-title">Thành viên &amp; Tương tác</div>
          <RouterLink
            to="/marketing/interactions"
            class="mkt-link ce-mkt-link"
            :class="{ 'is-active': isInteractionActive }"
          >
            <span class="ce-mkt-ico">
              <v-icon size="18">mdi-account-voice</v-icon>
            </span>
            <span class="ce-mkt-meta">
              <span class="ce-mkt-label">Quản lý tương tác</span>
              <span class="ce-mkt-desc">Hồ sơ UID, chiến dịch &amp; log</span>
            </span>
          </RouterLink>
        </div>

        <!-- Cụm 3: Auto Reply Bot -->
        <div class="ce-mkt-section">
          <div class="ce-mkt-section-title">Auto Reply Bot</div>
          <RouterLink
            to="/marketing/auto-reply"
            class="mkt-link ce-mkt-link"
            :class="{ 'is-active': isActive('/marketing/auto-reply') }"
          >
            <span class="ce-mkt-ico">
              <v-icon size="18">mdi-robot-happy-outline</v-icon>
            </span>
            <span class="ce-mkt-meta">
              <span class="ce-mkt-label">Zalo Auto Reply Bot</span>
              <span class="ce-mkt-desc">Trả lời tự động, AI, KB &amp; Inbox</span>
            </span>
          </RouterLink>
        </div>

        <!-- Cụm 4: Tệp khách hàng -->
        <div class="ce-mkt-section">
          <div class="ce-mkt-section-title">Tệp khách hàng</div>
          <RouterLink
            to="/marketing/lists"
            class="mkt-link ce-mkt-link"
            :class="{ 'is-active': isActive('/marketing/lists') }"
          >
            <span class="ce-mkt-ico">
              <v-icon size="18">mdi-format-list-bulleted</v-icon>
            </span>
            <span class="ce-mkt-meta">
              <span class="ce-mkt-label">Tệp khách hàng</span>
              <span class="ce-mkt-desc">Import SĐT &amp; kiểm tra Zalo</span>
            </span>
          </RouterLink>
        </div>
      </nav>

      <div class="mkt-foot">
        <div class="ft">Mẹo vận hành</div>
        <div class="fd">
          Giãn nhịp gửi tin tối thiểu 10 giây, ưu tiên lọc nhóm "Là bạn" trước khi nhắn riêng để bảo vệ nick Zalo.
        </div>
      </div>
    </aside>
    <main class="ce-mkt-content">
      <router-view />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

const STORAGE_KEY = 'ce-mkt.group.zalo-groups';
function readInitialGroupOpen(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

const isGroupsOpen = ref<boolean>(readInitialGroupOpen());

const zaloGroupItems = [
  {
    to: '/marketing/groups',
    label: 'Quản lý & Gửi tin nhóm',
    desc: 'Quyền nhắn, thông báo & gửi tin',
    icon: 'mdi-view-grid-outline',
  },
  {
    to: '/marketing/group-scan',
    label: 'Quét thành viên nhóm',
    desc: 'Lấy thành viên & theo dõi job',
    icon: 'mdi-account-search-outline',
  },
  {
    to: '/marketing/group-links',
    label: 'Quét & Tham gia Link nhóm',
    desc: 'Import link, quét chat & auto join',
    icon: 'mdi-link-variant',
  },
];

function isActive(to: string): boolean {
  return route.path === to || route.path.startsWith(to + '/');
}

const isZaloGroupsActive = computed(() =>
  zaloGroupItems.some((item) => isActive(item.to)),
);

const isInteractionActive = computed(
  () => isActive('/marketing/interactions') || isActive('/marketing/group-audience'),
);

watch(
  isZaloGroupsActive,
  (active) => {
    if (active && !isGroupsOpen.value) {
      isGroupsOpen.value = true;
    }
  },
  { immediate: true },
);

function toggleZaloGroups() {
  isGroupsOpen.value = !isGroupsOpen.value;
  try {
    localStorage.setItem(STORAGE_KEY, isGroupsOpen.value ? '1' : '0');
  } catch {
    // ignore storage quota errors
  }
}
</script>

<style scoped>
.ce-marketing-shell {
  display: flex;
  width: 100%;
  max-width: 100%;
  height: calc(100vh - var(--smax-topnav-h, 48px));
  min-height: 0;
  overflow: hidden;
  background: var(--surface-2, #f7f9fc);
}
.ce-mkt-sidebar {
  width: 264px;
  flex: 0 0 264px;
  background: var(--surface, #ffffff);
  border-right: 1px solid var(--line, #e7eaf0);
  padding: 16px 12px 14px;
  gap: 14px;
  overflow-y: auto;
}
.ce-mkt-nav {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ce-mkt-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ce-mkt-parent {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 10px;
  border-radius: var(--r-md, 10px);
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: background .15s ease, border-color .15s ease, color .15s ease;
}
.ce-mkt-parent:hover {
  background: var(--surface-3, #f1f4f9);
}
.ce-mkt-parent.has-active {
  background: #f4f9fd;
  border-color: var(--brand-soft, #e4f1f8);
}
.ce-mkt-parent.has-active .ce-mkt-ico {
  background: var(--brand-soft, #e4f1f8);
  color: var(--brand, #1786be);
}
.ce-mkt-parent.has-active .ce-mkt-label {
  color: var(--brand-700, #0b5880);
  font-weight: 700;
}
.ce-mkt-chevron {
  margin-left: auto;
  color: var(--ink-3, #6b7488);
  transition: transform .18s ease;
  flex: none;
}
.ce-mkt-chevron.rotated {
  transform: rotate(-90deg);
}
.ce-mkt-children {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-left: 16px;
  padding-left: 10px;
  border-left: 2px solid #e2e8f0;
}
.ce-mkt-sublink {
  padding: 8px 10px !important;
  gap: 9px !important;
}
.ce-mkt-subico {
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--surface-3, #f1f4f9);
  color: var(--ink-3, #6b7488);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background .15s ease, color .15s ease;
}
.ce-mkt-sublink:hover .ce-mkt-subico {
  color: var(--brand, #1786be);
}
.ce-mkt-sublink.is-active .ce-mkt-subico {
  background: var(--brand-soft, #e4f1f8);
  color: var(--brand, #1786be);
}
.ce-mkt-section {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--line, #e7eaf0);
}
.ce-mkt-section-title {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #64748b;
  padding: 0 10px 2px;
}
.ce-mkt-link {
  text-decoration: none;
  border-radius: var(--r-md, 10px);
  padding: 10px 12px;
  gap: 11px;
  border: 1px solid transparent;
  transition: background .15s ease, border-color .15s ease, color .15s ease, box-shadow .15s ease;
}
.ce-mkt-link:hover {
  background: var(--surface-3, #f1f4f9);
  color: var(--ink, #141a24);
}
.ce-mkt-link:hover .ce-mkt-ico {
  color: var(--brand, #1786be);
}
.ce-mkt-link.is-active {
  background: var(--brand-softer, #f2f8fc);
  border-color: var(--brand-soft, #e4f1f8);
  color: var(--brand-700, #0b5880);
  box-shadow: inset 3px 0 0 var(--brand, #1786be);
}
.ce-mkt-link.is-active .ce-mkt-ico {
  background: var(--brand-soft, #e4f1f8);
  color: var(--brand, #1786be);
}
.ce-mkt-link.is-active .ce-mkt-label {
  color: var(--brand-700, #0b5880);
  font-weight: 700;
}
.ce-mkt-link.is-active .ce-mkt-desc {
  color: var(--brand-600, #0f6fa0);
}
.ce-mkt-ico {
  width: 32px;
  height: 32px;
  border-radius: var(--r-sm, 8px);
  background: var(--surface-3, #f1f4f9);
  color: var(--ink-3, #6b7488);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  transition: background .15s ease, color .15s ease;
}
.ce-mkt-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.25;
}
.ce-mkt-label {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink, #141a24);
}
.ce-mkt-desc {
  font-size: 11px;
  font-weight: 500;
  color: var(--ink-3, #6b7488);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ce-mkt-content {
  flex: 1 1 0%;
  width: auto;
  max-width: 100%;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  background: var(--surface-2, #f7f9fc);
  display: flex;
  flex-direction: column;
}
.ce-mkt-content :deep(.v-input),
.ce-mkt-content :deep(.v-field),
.ce-mkt-content :deep(.v-card) {
  min-width: 0;
  max-width: 100%;
}
.ce-mkt-content :deep(.v-select__selection-text) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Fix Vuetify 3 border-color = currentColor (#141a24) khiến outlined cards & buttons bị viền đen gắt */
.ce-mkt-content :deep(.v-card--variant-outlined) {
  border-color: var(--line, #e7eaf0) !important;
  background: var(--surface, #ffffff);
  box-shadow: var(--sh-xs, 0 1px 2px rgba(20, 26, 36, .05));
  border-radius: var(--r-lg, 14px);
}
.ce-mkt-content :deep(.v-btn--variant-outlined:not([class*="text-"])) {
  border-color: #d4dce8 !important;
  color: var(--ink-2, #475066);
  background: var(--surface, #ffffff);
}
.ce-mkt-content :deep(.v-btn--variant-outlined:not([class*="text-"]):hover) {
  border-color: var(--brand, #1786be) !important;
  background: var(--brand-softer, #f2f8fc);
  color: var(--brand-700, #0b5880);
}
.ce-mkt-content :deep(.v-field--variant-outlined .v-field__outline) {
  --v-field-border-opacity: 1;
  color: #334155;
}
.ce-mkt-content :deep(.v-field--variant-outlined .v-field__outline__start),
.ce-mkt-content :deep(.v-field--variant-outlined .v-field__outline__notch::before),
.ce-mkt-content :deep(.v-field--variant-outlined .v-field__outline__notch::after),
.ce-mkt-content :deep(.v-field--variant-outlined .v-field__outline__end) {
  border-color: #cbd5e1;
}
.ce-mkt-content :deep(.v-field--variant-outlined:hover .v-field__outline__start),
.ce-mkt-content :deep(.v-field--variant-outlined:hover .v-field__outline__notch::before),
.ce-mkt-content :deep(.v-field--variant-outlined:hover .v-field__outline__notch::after),
.ce-mkt-content :deep(.v-field--variant-outlined:hover .v-field__outline__end) {
  border-color: #94a3b8;
}
.ce-mkt-content :deep(.v-field--variant-outlined.v-field--focused .v-field__outline__start),
.ce-mkt-content :deep(.v-field--variant-outlined.v-field--focused .v-field__outline__notch::before),
.ce-mkt-content :deep(.v-field--variant-outlined.v-field--focused .v-field__outline__notch::after),
.ce-mkt-content :deep(.v-field--variant-outlined.v-field--focused .v-field__outline__end) {
  border-color: var(--brand, #1786be);
}
.ce-mkt-content :deep(.v-field) {
  --v-medium-emphasis-opacity: 0.88;
}
.ce-mkt-content :deep(.v-field .v-label.v-field-label) {
  color: #334155 !important;
}
.ce-mkt-content :deep(.v-field .v-label.v-field-label--floating) {
  color: #334155 !important;
  font-weight: 600;
}
.ce-mkt-content :deep(.v-field.v-field--focused .v-label.v-field-label) {
  color: var(--brand-700, #0b5880) !important;
}
.ce-mkt-content :deep(.v-field__input),
.ce-mkt-content :deep(.v-select__selection-text) {
  color: #0f172a;
}
.ce-mkt-content :deep(.v-field__input::placeholder) {
  color: #64748b;
  opacity: 1;
}

/* Nút đang disabled vẫn đọc rõ nhãn trên nền trắng */
.ce-mkt-content :deep(.v-btn.v-btn--disabled) {
  opacity: 0.72 !important;
  background: #f1f5f9 !important;
  color: #475569 !important;
  border: 1px solid #cbd5e1 !important;
}
.ce-mkt-content :deep(.v-btn.v-btn--disabled .v-btn__overlay) {
  opacity: 0 !important;
}

/* Chip trạng thái & nhóm nguồn đậm nét, đạt độ tương phản cao trên nền trắng */
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal) {
  font-weight: 600;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal.v-chip--size-x-small) {
  font-size: 11.5px;
  height: 22px;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal .v-chip__underlay) {
  opacity: 0 !important;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal.text-warning) {
  background: #fef3c7 !important;
  color: #92400e !important;
  border: 1px solid #fcd34d;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal.text-primary) {
  background: #e0f2fe !important;
  color: #0c4a6e !important;
  border: 1px solid #7dd3fc;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal.text-success) {
  background: #dcfce7 !important;
  color: #166534 !important;
  border: 1px solid #86efac;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal.text-error) {
  background: #fee2e2 !important;
  color: #991b1b !important;
  border: 1px solid #fca5a5;
}
.ce-mkt-content :deep(.v-chip.v-chip--variant-tonal:not(.text-warning):not(.text-primary):not(.text-success):not(.text-error):not(.text-info)) {
  background: #f1f5f9 !important;
  color: #334155 !important;
  border: 1px solid #cbd5e1;
}

/* Bảng dữ liệu & chữ phụ sắc nét */
.ce-mkt-content :deep(.v-data-table thead th),
.ce-mkt-content :deep(.v-table thead th) {
  color: #1e293b !important;
  font-weight: 700 !important;
  background: #f8fafc !important;
}
.ce-mkt-content :deep(.v-data-table tbody td),
.ce-mkt-content :deep(.v-table tbody td) {
  color: #0f172a;
}
.ce-mkt-content :deep(.text-medium-emphasis) {
  color: #475569 !important;
  opacity: 1 !important;
}

@media (max-width: 1200px) {
  .ce-mkt-sidebar {
    width: 232px;
    flex: 0 0 232px;
    padding: 14px 10px;
  }
}

@media (max-width: 768px) {
  .ce-marketing-shell { flex-direction: column; height: auto; min-height: calc(100vh - var(--smax-topnav-h, 48px)); }
  .ce-mkt-sidebar {
    width: 100%;
    flex: 0 0 auto;
    border-right: none;
    border-bottom: 1px solid var(--line, #e7eaf0);
    padding: 10px 12px;
    gap: 8px;
  }
  .ce-mkt-nav {
    flex-direction: row;
    align-items: center;
    overflow-x: auto;
    gap: 6px;
    padding-bottom: 2px;
  }
  .ce-mkt-group,
  .ce-mkt-children,
  .ce-mkt-section {
    display: contents;
  }
  .ce-mkt-parent,
  .ce-mkt-section-title,
  .ce-mkt-desc,
  .mkt-foot {
    display: none;
  }
  .ce-mkt-link {
    flex: none;
    padding: 8px 12px !important;
  }
  .ce-mkt-link.is-active {
    box-shadow: inset 0 -2px 0 var(--brand, #1786be);
  }
}
</style>
