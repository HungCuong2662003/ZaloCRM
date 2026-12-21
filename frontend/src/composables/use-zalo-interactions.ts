// SPDX-License-Identifier: AGPL-3.0-or-later
import { ref } from 'vue';
import { api } from '@/api/index';

export interface InteractionMemberFilter {
  q?: string;
  preset?: string;
  consentStatus?: string;
  friendStatus?: string;
  messageStatus?: string;
  lastResult?: string;
  sourceGroupId?: string;
  accountId?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
}

export interface InteractionLogFilter {
  campaignId?: string;
  accountId?: string;
  status?: string;
  actionType?: string;
  sourceGroupId?: string;
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

function cleanParams(obj: Record<string, any>) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== '' && v !== null && v !== undefined),
  );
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

export function useZaloInteractions() {
  const members = ref<any[]>([]);
  const membersTotal = ref(0);
  const sourceGroups = ref<any[]>([]);
  const accounts = ref<any[]>([]);
  const campaigns = ref<any[]>([]);
  const logs = ref<any[]>([]);
  const logsTotal = ref(0);
  const statsData = ref<any>({
    kpis: {},
    breakdowns: { byDay: [], byGroup: [], byAccount: [], byCampaign: [], byActionType: [] },
    sourceGroups: [],
    crawlStats: [],
  });
  const backups = ref<any[]>([]);
  const loadingMembers = ref(false);
  const loadingAccounts = ref(false);
  const loadingCampaigns = ref(false);
  const loadingLogs = ref(false);
  const loadingStats = ref(false);
  const actionLoading = ref(false);

  async function fetchMembers(filters: InteractionMemberFilter = {}) {
    loadingMembers.value = true;
    try {
      const res = await api.get('/interactions/members', { params: cleanParams(filters) });
      members.value = res.data.items ?? [];
      membersTotal.value = res.data.total ?? 0;
      sourceGroups.value = res.data.sourceGroups ?? [];
      if (Array.isArray(res.data.accounts)) accounts.value = res.data.accounts;
      return res.data;
    } finally {
      loadingMembers.value = false;
    }
  }

  async function updateMember(id: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.patch(`/interactions/members/${id}`, payload);
      return res.data.item;
    } finally {
      actionLoading.value = false;
    }
  }

  async function bulkConsent(payload: {
    memberIds?: string[];
    consentStatus: 'not_consented' | 'consented' | 'opt_out';
    applyAllFiltered?: boolean;
    filters?: InteractionMemberFilter;
  }) {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/members/bulk-consent', payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function exportMembersExcel(filters: InteractionMemberFilter = {}) {
    await downloadBlob('/interactions/members/export.xlsx', filters, 'zalo-interaction-members.xlsx');
  }

  async function fetchAccounts() {
    loadingAccounts.value = true;
    try {
      const res = await api.get('/interactions/accounts');
      accounts.value = res.data.accounts ?? [];
      return accounts.value;
    } finally {
      loadingAccounts.value = false;
    }
  }

  async function fetchCampaigns() {
    loadingCampaigns.value = true;
    try {
      const res = await api.get('/interactions/campaigns');
      campaigns.value = res.data.campaigns ?? [];
      return campaigns.value;
    } finally {
      loadingCampaigns.value = false;
    }
  }

  async function previewCampaign(payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/campaigns/preview', payload);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function createCampaign(payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/campaigns', payload);
      await fetchCampaigns();
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function updateCampaign(id: string, payload: Record<string, any>) {
    actionLoading.value = true;
    try {
      const res = await api.patch(`/interactions/campaigns/${id}`, payload);
      await fetchCampaigns();
      return res.data.campaign;
    } finally {
      actionLoading.value = false;
    }
  }

  async function deleteCampaign(id: string) {
    actionLoading.value = true;
    try {
      await api.delete(`/interactions/campaigns/${id}`);
      await fetchCampaigns();
      return true;
    } finally {
      actionLoading.value = false;
    }
  }

  async function preflightCampaign(id: string) {
    actionLoading.value = true;
    try {
      const res = await api.post(`/interactions/campaigns/${id}/preflight`);
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function controlCampaign(id: string, action: 'start' | 'pause' | 'resume' | 'stop') {
    actionLoading.value = true;
    try {
      const res = await api.post(`/interactions/campaigns/${id}/${action}`);
      await fetchCampaigns();
      return res.data.campaign;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchLogs(filters: InteractionLogFilter = {}) {
    loadingLogs.value = true;
    try {
      const res = await api.get('/interactions/logs', { params: cleanParams(filters) });
      logs.value = res.data.items ?? [];
      logsTotal.value = res.data.total ?? 0;
      return res.data;
    } finally {
      loadingLogs.value = false;
    }
  }

  async function exportLogsExcel(filters: InteractionLogFilter = {}) {
    await downloadBlob('/interactions/logs/export.xlsx', filters, 'zalo-interaction-logs.xlsx');
  }

  async function fetchStats() {
    loadingStats.value = true;
    try {
      const res = await api.get('/interactions/stats');
      statsData.value = res.data;
      return res.data;
    } finally {
      loadingStats.value = false;
    }
  }

  async function syncLegacy() {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/sync-legacy');
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function auditDuplicates(dryRun = true) {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/dedupe-audit', { dryRun });
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  async function fetchBackups() {
    const res = await api.get('/interactions/backups');
    backups.value = res.data.backups ?? [];
    return backups.value;
  }

  async function createBackup() {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/backup');
      await fetchBackups();
      return res.data.backup;
    } finally {
      actionLoading.value = false;
    }
  }

  async function restoreBackup(filename: string) {
    actionLoading.value = true;
    try {
      const res = await api.post('/interactions/restore', { filename });
      return res.data;
    } finally {
      actionLoading.value = false;
    }
  }

  return {
    members,
    membersTotal,
    sourceGroups,
    accounts,
    campaigns,
    logs,
    logsTotal,
    statsData,
    backups,
    loadingMembers,
    loadingAccounts,
    loadingCampaigns,
    loadingLogs,
    loadingStats,
    actionLoading,
    fetchMembers,
    updateMember,
    bulkConsent,
    exportMembersExcel,
    fetchAccounts,
    fetchCampaigns,
    previewCampaign,
    createCampaign,
    updateCampaign,
    deleteCampaign,
    preflightCampaign,
    controlCampaign,
    fetchLogs,
    exportLogsExcel,
    fetchStats,
    syncLegacy,
    auditDuplicates,
    fetchBackups,
    createBackup,
    restoreBackup,
  };
}
