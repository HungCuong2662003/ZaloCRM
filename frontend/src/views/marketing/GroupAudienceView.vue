<template>
  <div class="ga-page audience-page d-flex flex-column">
    <div class="mkt-top">
      <div>
        <div class="ga-breadcrumb">Marketing / Thành viên đã quét (theo nick)</div>
        <h1 class="mtt">Thành viên đã quét (theo từng nick)</h1>
        <div class="mts">Quản lý danh sách thành viên thu thập được theo từng nick Zalo, gửi kết bạn và nhắn riêng có kiểm soát.</div>
      </div>
      <div class="d-flex align-center gap-2 flex-wrap">
        <v-select
          v-model="selectedAccountId"
          :items="accounts"
          item-title="displayName"
          item-value="id"
          label="Nick Zalo"
          variant="outlined"
          density="compact"
          hide-details
          style="min-width: 220px; max-width: 260px"
          @update:model-value="onAccountChange"
        />
        <v-btn prepend-icon="mdi-refresh" variant="outlined" :loading="loading" @click="reload">Tải lại</v-btn>
        <v-btn prepend-icon="mdi-file-export" color="primary" variant="flat" @click="exportNow">Xuất Excel</v-btn>
      </div>
    </div>

    <div class="mkt-body d-flex flex-column gap-4">
      <v-alert type="info" variant="tonal" density="comfortable" icon="mdi-account-voice">
        <div class="d-flex align-center justify-space-between gap-3 flex-wrap">
          <div>
            <b>Phiên bản mới:</b> Toàn bộ thành viên quét được từ mọi nick đã được gộp chống trùng theo UID Zalo &amp; chạy chiến dịch tự động ở <b>Quản lý tương tác</b>.
          </div>
          <v-btn size="small" color="primary" variant="flat" prepend-icon="mdi-arrow-right" @click="router.push('/marketing/interactions')">
            Mở Quản lý tương tác →
          </v-btn>
        </div>
      </v-alert>

      <div class="stat-grid">
        <div v-for="item in statItems" :key="item.label" class="mstat">
          <div class="mv num">{{ (item.value ?? 0).toLocaleString('vi-VN') }}</div>
          <div class="ml">{{ item.label }}</div>
        </div>
      </div>

      <v-card variant="outlined">
        <div class="pa-4 border-b ga-toolbar-wrap">
          <div class="ga-filter-grid">
            <v-text-field v-model="filters.q" label="Tìm tên / UID" density="compact" variant="outlined" hide-details clearable @keyup.enter="reload" />
            <v-select v-model="filters.groupId" :items="groupOptions" label="Nhóm nguồn" density="compact" variant="outlined" hide-details clearable />
            <v-select v-model="filters.isFriend" :items="friendOptions" label="Bạn bè" density="compact" variant="outlined" hide-details clearable />
            <v-select v-model="filters.contacted" :items="yesNoOptions" label="Đã nhắn" density="compact" variant="outlined" hide-details clearable />
            <v-select v-model="filters.invited" :items="yesNoOptions" label="Đã kết bạn" density="compact" variant="outlined" hide-details clearable />
            <v-select v-model="filters.suppressed" :items="yesNoOptions" label="Không liên hệ" density="compact" variant="outlined" hide-details clearable />
          </div>
          <div class="d-flex align-center gap-2 mt-3 flex-wrap">
            <v-btn color="primary" variant="flat" prepend-icon="mdi-filter-check-outline" @click="reload">Áp dụng lọc</v-btn>
          </div>
        </div>
        <v-data-table
          v-model="selected"
          :headers="headers"
          :items="members"
          :loading="loading"
          item-value="memberUid"
          show-select
          density="comfortable"
        >
          <template #item.member="{ item }">
            <div class="d-flex align-center gap-2 py-1">
              <v-avatar :image="item.avatarUrl || undefined" size="34" :color="item.avatarUrl ? undefined : 'primary'">
                <span v-if="!item.avatarUrl" class="text-white text-caption font-weight-bold">
                  {{ initials(memberName(item)) }}
                </span>
              </v-avatar>
              <div>
                <div class="font-weight-medium">{{ memberName(item) }}</div>
                <div class="text-caption text-medium-emphasis">{{ item.memberUid }}</div>
              </div>
            </div>
          </template>
        <template #item.sourceGroups="{ item }">
          <div class="source-groups align-center">
            <v-chip
              v-for="gid in (item.sourceGroups || []).slice(0, 2)"
              :key="gid"
              size="x-small"
              variant="tonal"
              :title="groupName(gid)"
            >
              <span class="ga-chip-text">{{ groupName(gid) }}</span>
            </v-chip>
            <v-menu v-if="(item.sourceGroups || []).length > 2" :close-on-content-click="false" max-width="340">
              <template #activator="{ props: menuProps }">
                <v-chip
                  v-bind="menuProps"
                  size="x-small"
                  variant="outlined"
                  color="primary"
                  style="cursor: pointer"
                >
                  +{{ item.sourceGroups.length - 2 }} nhóm
                </v-chip>
              </template>
              <v-card class="pa-3" elevation="4">
                <div class="text-caption font-weight-bold mb-2">
                  Tất cả nhóm nguồn ({{ item.sourceGroups.length }})
                </div>
                <div class="d-flex flex-wrap gap-1" style="max-height: 260px; overflow-y: auto;">
                  <v-chip v-for="gid in item.sourceGroups" :key="gid" size="x-small" variant="tonal">
                    {{ groupName(gid) }}
                  </v-chip>
                </div>
              </v-card>
            </v-menu>
          </div>
        </template>
        <template #item.isFriend="{ item }">
          <v-chip size="small" :color="item.isFriend ? 'success' : 'warning'" variant="tonal">{{ item.isFriend ? 'Đã là bạn' : 'Người lạ' }}</v-chip>
        </template>
        <template #item.status="{ item }">
          <div class="d-flex gap-1 flex-wrap">
            <v-chip size="x-small" variant="tonal">IB: {{ item.privateMessageStatus || 'chưa' }}</v-chip>
            <v-chip size="x-small" variant="tonal">KB: {{ item.friendInviteStatus || 'chưa' }}</v-chip>
            <v-chip v-if="item.suppressedAt" size="x-small" color="error" variant="tonal">không liên hệ</v-chip>
          </div>
        </template>
        <template #item.actions="{ item }">
          <div class="row-actions">
            <v-btn
              size="small"
              color="primary"
              variant="tonal"
              prepend-icon="mdi-message-outline"
              @click="openMessageDialog(item)"
            >
              Nhắn
            </v-btn>
            <v-btn
              v-if="!item.isFriend"
              size="small"
              color="success"
              variant="tonal"
              prepend-icon="mdi-account-plus"
              :loading="invitingUid === item.memberUid"
              :disabled="Boolean(item.suppressedAt) || item.friendInviteStatus === 'sent'"
              @click="sendFriendInvite(item)"
            >
              {{ item.friendInviteStatus === 'sent' ? 'Đã gửi KB' : 'Kết bạn' }}
            </v-btn>
            <v-btn size="small" variant="text" @click="markMemberContacted(item)">Ghi đã nhắn</v-btn>
            <v-btn size="small" variant="text" @click="markMemberInvited(item)">Ghi đã gửi KB</v-btn>
            <v-btn size="small" variant="text" @click="toggleSuppressed(item)">
              {{ item.suppressedAt ? 'Bỏ chặn' : 'Không liên hệ' }}
            </v-btn>
          </div>
        </template>
      </v-data-table>
        <div class="d-flex align-center gap-2 px-4 py-3 border-t flex-wrap">
          <span class="text-caption text-medium-emphasis">Đã chọn <b>{{ selected.length }}</b> thành viên</span>
          <v-spacer />
          <v-btn size="small" variant="outlined" :disabled="!selected.length" :loading="actionLoading" @click="markSelectedContacted">Ghi đã nhắn</v-btn>
          <v-btn size="small" variant="outlined" :disabled="!selected.length" :loading="actionLoading" @click="markSelectedInvited">Ghi đã gửi KB</v-btn>
          <v-btn size="small" variant="outlined" :disabled="!selected.length" :loading="actionLoading" @click="markSelectedSuppressed">Đưa vào không liên hệ</v-btn>
        </div>
      </v-card>
    </div>

    <v-dialog v-model="messageDialog.show" max-width="520" persistent>
      <v-card>
        <v-card-title class="d-flex align-center gap-2">
          <v-icon icon="mdi-message-outline" size="20" />
          Nhắn tin riêng
        </v-card-title>
        <v-card-text class="d-flex flex-column gap-3">
          <div class="text-body-2">
            Tới: <strong>{{ messageDialog.member ? memberName(messageDialog.member) : '' }}</strong>
            <span class="text-medium-emphasis"> · {{ selectedAccountName }}</span>
          </div>
          <v-textarea
            v-model="messageDialog.content"
            label="Nội dung"
            rows="5"
            auto-grow
            variant="outlined"
            hide-details="auto"
            autofocus
          />
          <QuickMessageSelect v-model="messageDialog.content" />
          <div class="d-flex align-center gap-2 flex-wrap">
            <input
              ref="imageInput"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              hidden
              @change="onImageInput"
            />
            <v-btn
              variant="outlined"
              prepend-icon="mdi-image-plus"
              :disabled="messageDialog.sending"
              @click="imageInput?.click()"
            >
              Chọn ảnh
            </v-btn>
            <span class="text-caption text-medium-emphasis">Ảnh sẽ gửi kèm nội dung bên trên.</span>
          </div>
          <div v-if="messageDialog.imagePreviews.length" class="image-previews">
            <div v-for="(src, index) in messageDialog.imagePreviews" :key="src" class="image-preview">
              <v-img :src="src" cover />
              <v-btn
                icon="mdi-close"
                size="x-small"
                color="error"
                variant="elevated"
                class="image-remove"
                title="Bỏ ảnh"
                :disabled="messageDialog.sending"
                @click="removeImage(index)"
              />
            </div>
          </div>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" :disabled="messageDialog.sending" @click="closeMessageDialog">Hủy</v-btn>
          <v-btn color="primary" :loading="messageDialog.sending" :disabled="!canSendMessage" @click="sendMemberMessage">
            Gửi tin
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@/api/index';
import { useSelectedAccount } from '@/composables/use-selected-account';
import { useGroups } from '@/composables/use-groups';
import { useGroupAudience } from '@/composables/use-group-audience';
import { useToast } from '@/composables/use-toast';
import QuickMessageSelect from '@/components/chat/QuickMessageSelect.vue';

const { accounts, selectedAccountId, selectAccount } = useSelectedAccount();
const { groups, fetchGroups } = useGroups();
const { members, memberStats, loading, actionLoading, fetchAudience, exportAudience, updateAudienceMember } = useGroupAudience();
const route = useRoute();
const router = useRouter();
const toast = useToast();

const selected = ref<string[]>([]);
const invitingUid = ref<string | null>(null);
const imageInput = ref<HTMLInputElement | null>(null);
const filters = reactive({ q: '', groupId: '', isFriend: null as boolean | null, contacted: null as boolean | null, invited: null as boolean | null, suppressed: null as boolean | null });
const friendRequestMessage = 'Xin chào, tôi muốn kết bạn với bạn.';
const messageDialog = reactive({
  show: false,
  member: null as any | null,
  content: '',
  files: [] as File[],
  imagePreviews: [] as string[],
  sending: false,
});

const headers = [
  { title: 'Thành viên', key: 'member', sortable: false },
  { title: 'Nhóm nguồn', key: 'sourceGroups', sortable: false },
  { title: 'Bạn bè', key: 'isFriend' },
  { title: 'Trạng thái xử lý', key: 'status', sortable: false },
  { title: 'Lần quét', key: 'lastSeenAt' },
  { title: '', key: 'actions', sortable: false },
];
const friendOptions = [{ title: 'Đã là bạn', value: true }, { title: 'Người lạ', value: false }];
const yesNoOptions = [{ title: 'Có', value: true }, { title: 'Không', value: false }];
const groupOptions = computed(() => groups.value.map((g: any) => ({ title: g.name || g.groupName || g.id, value: g.id })));
const statItems = computed(() => [
  { label: 'Tổng', value: memberStats.value.total },
  { label: 'Người lạ', value: memberStats.value.strangers },
  { label: 'Đã nhắn', value: memberStats.value.contacted },
  { label: 'Nhắn lỗi', value: memberStats.value.contactFailed },
  { label: 'Đã gửi KB', value: memberStats.value.invited },
  { label: 'Không liên hệ', value: memberStats.value.suppressed },
]);
const selectedAccountName = computed(() => accounts.value.find((account: any) => account.id === selectedAccountId.value)?.displayName || 'Nick đang chọn');
const canSendMessage = computed(() => Boolean(messageDialog.content.trim() || messageDialog.files.length));

function params() {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== '' && value !== null && value !== undefined));
}
function groupName(groupId: string) {
  return groups.value.find((g: any) => g.id === groupId)?.name || groupId;
}
function memberName(item: any) {
  return item.displayName || item.zaloName || item.memberUid;
}
function initials(name?: string): string {
  if (!name) return '?';
  const words = name
    .trim()
    .split(/\s+/)
    .map((word) => Array.from(word).filter((ch) => /[\p{L}\p{N}]/u.test(ch)))
    .filter((chars) => chars.length > 0);
  if (!words.length) return '#';
  if (words.length === 1) return words[0].slice(0, 2).join('').toUpperCase();
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}
async function reload() {
  if (!selectedAccountId.value) return;
  await fetchAudience(selectedAccountId.value, params());
}
function exportNow() {
  if (selectedAccountId.value) exportAudience(selectedAccountId.value, params());
}
async function toggleSuppressed(item: any) {
  await updateAudienceMember(selectedAccountId.value, item.memberUid, { suppressed: !item.suppressedAt });
  await reload();
}

function openMessageDialog(item: any) {
  messageDialog.member = item;
  messageDialog.content = '';
  clearMessageImages();
  messageDialog.show = true;
}

function clearMessageImages() {
  for (const url of messageDialog.imagePreviews) URL.revokeObjectURL(url);
  messageDialog.files = [];
  messageDialog.imagePreviews = [];
  if (imageInput.value) imageInput.value.value = '';
}

function onImageInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []).filter((file) => file.type.startsWith('image/'));
  clearMessageImages();
  messageDialog.files = files;
  messageDialog.imagePreviews = files.map((file) => URL.createObjectURL(file));
}

function removeImage(index: number) {
  const [preview] = messageDialog.imagePreviews.splice(index, 1);
  if (preview) URL.revokeObjectURL(preview);
  messageDialog.files.splice(index, 1);
}

function closeMessageDialog() {
  if (messageDialog.sending) return;
  messageDialog.show = false;
  messageDialog.member = null;
  messageDialog.content = '';
  clearMessageImages();
}

async function sendMemberMessage() {
  if (!selectedAccountId.value || !messageDialog.member || !canSendMessage.value) return;
  const item = messageDialog.member;
  messageDialog.sending = true;
  try {
    const res = await api.post<{ conversationId: string }>(
      '/conversations/ensure-by-uid',
      {
        zaloAccountId: selectedAccountId.value,
        uid: item.memberUid,
        commit: true,
        contactMode: 'create',
        zaloName: memberName(item),
        zaloAvatarUrl: item.avatarUrl || null,
        zaloGlobalId: item.globalId || null,
      },
    );
    let sent: any;
    if (messageDialog.files.length) {
      const formData = new FormData();
      for (const file of messageDialog.files) formData.append('files', file, file.name);
      if (messageDialog.content.trim()) formData.append('caption', messageDialog.content.trim());
      sent = await api.post(`/conversations/${res.data.conversationId}/attachments`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
    } else {
      sent = await api.post(`/conversations/${res.data.conversationId}/messages`, { content: messageDialog.content.trim() });
    }
    const failed = sent.data?.metadata?.sendStatus === 'failed';
    await updateAudienceMember(selectedAccountId.value, item.memberUid, {
      privateMessageStatus: failed ? 'failed' : 'sent',
      privateMessageLastAt: new Date().toISOString(),
      lastFailureReason: failed ? sent.data?.metadata?.failReason || 'Zalo từ chối gửi tin' : null,
    });
    if (failed) toast.error(sent.data?.metadata?.failReason || 'Zalo từ chối gửi tin', 5000);
    else toast.success('Đã gửi tin nhắn');
    messageDialog.sending = false;
    closeMessageDialog();
    await reload();
  } catch (err: any) {
    toast.error(err?.response?.data?.error || 'Không gửi được tin nhắn', 5000);
  } finally {
    messageDialog.sending = false;
  }
}
async function sendFriendInvite(item: any) {
  if (!selectedAccountId.value) return;
  invitingUid.value = item.memberUid;
  try {
    const statusRes = await api.get(`/zalo-accounts/${selectedAccountId.value}/friends/requests/${item.memberUid}/status`);
    const status = statusRes.data?.data ?? statusRes.data;
    if (status?.is_friend === 1) {
      await updateAudienceMember(selectedAccountId.value, item.memberUid, {
        friendInviteStatus: 'accepted',
        friendInviteLastAt: new Date().toISOString(),
        lastFailureReason: null,
      });
      toast.success('Nick này đã là bạn bè');
      await reload();
      return;
    }
    if (status?.is_requested === 1) {
      await updateAudienceMember(selectedAccountId.value, item.memberUid, {
        friendInviteStatus: 'sent',
        friendInviteLastAt: new Date().toISOString(),
        lastFailureReason: null,
      });
      toast.warning('Đã gửi lời mời trước đó');
      await reload();
      return;
    }
    await api.post(`/zalo-accounts/${selectedAccountId.value}/friends/requests`, {
      userId: item.memberUid,
      message: friendRequestMessage,
    });
    await updateAudienceMember(selectedAccountId.value, item.memberUid, {
      friendInviteStatus: 'sent',
      friendInviteLastAt: new Date().toISOString(),
      lastFailureReason: null,
    });
    toast.success('Đã gửi lời mời kết bạn');
    await reload();
  } catch (err: any) {
    const message = err?.response?.data?.error || 'Không gửi được lời mời kết bạn';
    if (err?.response?.status === 429 || err?.response?.data?.code === 'RATE_LIMITED') {
      toast.warning(`${message}. Chờ rồi gửi tiếp, không ghi lỗi vào thành viên.`, 6000);
    } else {
      await updateAudienceMember(selectedAccountId.value, item.memberUid, {
        friendInviteStatus: 'failed',
        friendInviteLastAt: new Date().toISOString(),
        lastFailureReason: message,
      });
      toast.error(message, 5000);
    }
  } finally {
    invitingUid.value = null;
  }
}
async function markMemberContacted(item: any) {
  await updateAudienceMember(selectedAccountId.value, item.memberUid, { privateMessageStatus: 'sent', privateMessageLastAt: new Date().toISOString() });
  await reload();
}
async function markMemberInvited(item: any) {
  await updateAudienceMember(selectedAccountId.value, item.memberUid, { friendInviteStatus: 'sent', friendInviteLastAt: new Date().toISOString() });
  await reload();
}
async function markSelectedContacted() {
  const now = new Date().toISOString();
  for (const uid of selected.value) await updateAudienceMember(selectedAccountId.value, uid, { privateMessageStatus: 'sent', privateMessageLastAt: now });
  selected.value = [];
  await reload();
}
async function markSelectedInvited() {
  const now = new Date().toISOString();
  for (const uid of selected.value) await updateAudienceMember(selectedAccountId.value, uid, { friendInviteStatus: 'sent', friendInviteLastAt: now });
  selected.value = [];
  await reload();
}
async function markSelectedSuppressed() {
  for (const uid of selected.value) await updateAudienceMember(selectedAccountId.value, uid, { suppressed: true });
  selected.value = [];
  await reload();
}
async function onAccountChange(id: string) {
  selectAccount(id);
  selected.value = [];
  await fetchGroups(id);
  await reload();
}
onMounted(async () => {
  const accountId = typeof route.query.accountId === 'string' ? route.query.accountId : '';
  if (accountId) selectAccount(accountId);
  if (route.query.isFriend === 'true') filters.isFriend = true;
  if (route.query.isFriend === 'false') filters.isFriend = false;
  if (selectedAccountId.value) {
    await fetchGroups(selectedAccountId.value);
    await reload();
  }
});

onBeforeUnmount(clearMessageImages);
</script>

<style scoped>
.gap-2 { gap: 8px; }
.gap-3 { gap: 12px; }
.gap-4 { gap: 16px; }
.ga-page,
.audience-page { background: var(--surface-2, #f7f9fc); min-height: 100%; width: 100%; max-width: 100%; min-width: 0; overflow-x: hidden; }
.ga-page .mkt-top { max-width: 100%; padding: 16px 24px; }
.ga-page .mkt-top .mts { color: #475569; }
.ga-page .mkt-body { padding: 18px 24px 28px; min-width: 0; max-width: 100%; }
.ga-breadcrumb { font-size: 11.5px; font-weight: 600; color: #475569; margin-bottom: 2px; }
.ga-toolbar-wrap { background: var(--surface, #ffffff); }
.ga-filter-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
  gap: 12px;
}
.stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
.source-groups { display: flex; flex-wrap: wrap; gap: 4px; max-width: 260px; }
.ga-chip-text { display: inline-block; max-width: 165px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gap-1 { gap: 4px; }
.row-actions { display: flex; flex-wrap: wrap; gap: 4px; min-width: 360px; }
.border-b { border-bottom: 1px solid var(--line, #e7eaf0); }
.border-t { border-top: 1px solid var(--line, #e7eaf0); }
.image-previews { display: flex; flex-wrap: wrap; gap: 8px; }
.image-preview { position: relative; width: 84px; height: 84px; overflow: hidden; border-radius: 6px; border: 1px solid var(--line, #e7eaf0); }
.image-preview .v-img { width: 100%; height: 100%; }
.image-remove { position: absolute; top: 3px; right: 3px; }
</style>
