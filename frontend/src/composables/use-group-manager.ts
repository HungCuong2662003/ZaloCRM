// SPDX-License-Identifier: AGPL-3.0-or-later
import { ref } from 'vue';
import { api } from '@/api/index';
import type { SavedImageAttachment } from '@/api/media';

export interface SavedFileAttachment {
  assetId?: string;
  name: string;
  mimeType: string;
  path?: string;
  url?: string;
  size?: number;
}

export interface GroupListFilter {
  q?: string;
  preset?: string;
  messagePermission?: string;
  notificationStatus?: string;
  crawlStatus?: string;
  role?: string;
  membershipStatus?: string;
  notifyConsent?: string;
  accountIds?: string[];
  minMembers?: string | number;
  maxMembers?: string | number;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

export interface GroupActionLogFilter {
  q?: string;
  accountId?: string;
  groupId?: string;
  actionType?: string;
  result?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

export interface GroupBroadcastLogFilter {
  q?: string;
  campaignId?: string;
  accountId?: string;
  groupId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

function cleanParams(obj: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === '' || v === null || v === undefined) continue;
    if (Array.isArray(v)) {
      if (v.length) out[k] = v.join(',');
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function downloadBlob(url: string, params: Record<string, any>, filename: string) {
  const res = await api.get(url, { params: cleanParams(params), responseType: 'blob' });
  const blobUrl = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
}

export function useGroupManager() {
  const groups = ref<any[]>([]);
  const groupsTotal = ref(0);
  const uniqueGroupsCount = ref(0);
  const accounts = ref<any[]>([]);
  const batchJobs = ref<any[]>([]);
  const actionLogs = ref<any[]>([]);
  const actionLogsTotal = ref(0);
  const broadcasts = ref<any[]>([]);
  const broadcastLogs = ref<any[]>([]);
  const broadcastLogsTotal = ref(0);
  const statsData = ref<any>({ kpis: {}, actionSummary: [], broadcastSummary: [] });

  const loadingGroups = ref(false);
  const loadingJobs = ref(false);
  const loadingActionLogs = ref(false);
  const loadingBroadcasts = ref(false);
  const loadingBroadcastLogs = ref(false);
  const loadingStats = ref(false);
  const actionLoading = ref(false);

  async function fetchGroups(filters: GroupListFilter = {}) {
    loadingGroups.value = true;
    try {
      const res = await api.get('/group-manager/groups', { params: cleanParams(filters) });
      groups.value = res.data.items ?? [];
      groupsTotal.value = res.data.total ?? 0;
      uniqueGroupsCount.value = res.data.uniqueGroupsCount ?? 0;
      if (Array.isArray(res.data.accounts)) accounts.value = res.data.accounts;
      return res.data;
    } finally {
      loadingGroups.value = false;
    }
  }

  async function fetchFilteredGroupIds(filters: GroupListFilter = {}) {
    const res = await api.get('/group-manager/groups/ids', { params: cleanParams(filters) });
    return (res.data.ids ?? []) as string[];
  }

  async function exportGroupsExcel(filters: GroupListFilter = {}) {
    await downloadBlob('/group-manager/groups/export.xlsx', filters, 'zalo-groups.xlsx');
  }

  async function syncFromZalo(accountIds?: string[]) {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/groups/sync', { accountIds });
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function backfillFromCrawl() {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/groups/backfill');
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function bulkGroupConsent(accountGroupIds: string[], notifyConsent: 'consented' | 'not_consented' | 'opt_out') {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/groups/bulk-consent', { accountGroupIds, notifyConsent });
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchBatchJobs() {
    loadingJobs.value = true;
    try {
      const res = await api.get('/group-manager/batch-jobs');
      batchJobs.value = res.data.jobs ?? [];
      return batchJobs.value;
    } finally {
      loadingJobs.value = false;
    }
  }

  async function createBatchJob(payload: {
    actionType: 'leave' | 'mute' | 'unmute' | 'sync_info' | 'check_permission';
    accountGroupIds: string[];
    confirmed?: boolean;
  }) {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/batch-jobs', payload);
      await fetchBatchJobs();
      return res.data.job;
    } finally {
      actionLoading.value = false;
    }
  }

  async function controlBatchJob(id: string, action: 'pause' | 'resume' | 'stop') {
    actionLoading.value = true;
    try {
      const res = await api.post(`/group-manager/batch-jobs/${id}/${action}`);
      await fetchBatchJobs();
      return res.data.job;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchActionLogs(filters: GroupActionLogFilter = {}) {
    loadingActionLogs.value = true;
    try {
      const res = await api.get('/group-manager/action-logs', { params: cleanParams(filters) });
      actionLogs.value = res.data.items ?? [];
      actionLogsTotal.value = res.data.total ?? 0;
      return res.data;
    } finally {
      loadingActionLogs.value = false;
    }
  }

  async function exportActionLogsExcel(filters: GroupActionLogFilter = {}) {
    await downloadBlob('/group-manager/action-logs/export.xlsx', filters, 'zalo-group-action-logs.xlsx');
  }

  async function fetchStats() {
    loadingStats.value = true;
    try {
      const res = await api.get('/group-manager/stats');
      statsData.value = res.data;
      return res.data;
    } finally {
      loadingStats.value = false;
    }
  }

  async function fetchBroadcasts() {
    loadingBroadcasts.value = true;
    try {
      const res = await api.get('/group-manager/broadcasts');
      broadcasts.value = res.data.campaigns ?? [];
      return broadcasts.value;
    } finally {
      loadingBroadcasts.value = false;
    }
  }

  async function previewBroadcast(payload: {
    name?: string;
    accountIds?: string[];
    targetAccountGroupIds?: string[];
    messageTemplate?: string;
    imageAttachments?: SavedImageAttachment[];
    fileAttachments?: SavedFileAttachment[];
  }) {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/broadcasts/preview', payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function createBroadcast(payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post('/group-manager/broadcasts', payload);
      await fetchBroadcasts();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function controlBroadcast(id: string, action: 'start' | 'pause' | 'resume' | 'stop') {
    actionLoading.value = true;
    try {
      const res = await api.post(`/group-manager/broadcasts/${id}/${action}`);
      await fetchBroadcasts();
      return res.data.campaign;
    } finally {
      actionLoading.value = false;
    }
  }

  async function deleteBroadcast(id: string) {
    actionLoading.value = true;
    try {
      await api.delete(`/group-manager/broadcasts/${id}`);
      await fetchBroadcasts();
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchBroadcastLogs(filters: GroupBroadcastLogFilter = {}) {
    loadingBroadcastLogs.value = true;
    try {
      const res = await api.get('/group-manager/broadcast-logs', { params: cleanParams(filters) });
      broadcastLogs.value = res.data.items ?? [];
      broadcastLogsTotal.value = res.data.total ?? 0;
      return res.data;
    } finally {
      loadingBroadcastLogs.value = false;
    }
  }

  async function exportBroadcastLogsExcel(filters: GroupBroadcastLogFilter = {}) {
    await downloadBlob('/group-manager/broadcast-logs/export.xlsx', filters, 'zalo-group-broadcast-logs.xlsx');
  }

  return {
    groups,
    groupsTotal,
    uniqueGroupsCount,
    accounts,
    batchJobs,
    actionLogs,
    actionLogsTotal,
    broadcasts,
    broadcastLogs,
    broadcastLogsTotal,
    statsData,
    loadingGroups,
    loadingJobs,
    loadingActionLogs,
    loadingBroadcasts,
    loadingBroadcastLogs,
    loadingStats,
    actionLoading,
    fetchGroups,
    fetchFilteredGroupIds,
    exportGroupsExcel,
    syncFromZalo,
    backfillFromCrawl,
    bulkGroupConsent,
    fetchBatchJobs,
    createBatchJob,
    controlBatchJob,
    fetchActionLogs,
    exportActionLogsExcel,
    fetchStats,
    fetchBroadcasts,
    previewBroadcast,
    createBroadcast,
    controlBroadcast,
    deleteBroadcast,
    fetchBroadcastLogs,
    exportBroadcastLogsExcel,
  };
}
