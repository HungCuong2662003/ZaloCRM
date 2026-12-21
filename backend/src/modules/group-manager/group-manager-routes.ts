// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { authMiddleware } from '../auth/auth-middleware.js';
import { prisma } from '../../shared/database/prisma-client.js';
import {
  serializeSavedFiles,
  serializeSavedImages,
  validateSavedFiles,
  validateSavedImages,
} from '../../shared/storage/saved-image-attachments.js';
import {
  computeAnnouncementHash,
  defaultGroupManagerAdapter,
} from './group-manager-types.js';
import {
  backfillGroupsFromExistingData,
  buildAccountGroupWhere,
  listAccountGroups,
  syncAccountsGroups,
  type GroupListFilterQuery,
} from './group-sync-service.js';
import { type BatchActionType } from './group-batch-service.js';
import {
  previewGroupBroadcast,
  type GroupBroadcastInput,
} from './group-broadcast-service.js';
import {
  enqueueGroupBatchJob,
  enqueueGroupBroadcastCampaign,
} from './group-manager-queue.js';

function parseDate(value?: string, endOfDay = false): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`)
    : new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function roleLabelVi(role: string): string {
  if (role === 'owner') return 'Trưởng nhóm';
  if (role === 'deputy') return 'Phó nhóm';
  if (role === 'member') return 'Thành viên';
  return 'Chưa rõ';
}

function permLabelVi(p: string): string {
  if (p === 'allowed') return 'Được phép nhắn';
  if (p === 'restricted') return 'Không được phép';
  return 'Chưa xác định';
}

function notifLabelVi(n: string): string {
  if (n === 'enabled') return 'Đang bật thông báo';
  if (n === 'muted') return 'Đã tắt thông báo';
  return 'Chưa xác định';
}

function membershipLabelVi(m: string): string {
  if (m === 'active') return 'Đang tham gia';
  if (m === 'left') return 'Đã rời';
  if (m === 'removed') return 'Bị mời ra';
  return 'Chưa rõ';
}

function normalizeQueryFilters(q: Record<string, any>): GroupListFilterQuery {
  const rawAccounts = q.accountIds;
  const accountIds = Array.isArray(rawAccounts)
    ? rawAccounts.map(String).filter(Boolean)
    : typeof rawAccounts === 'string' && rawAccounts.trim()
      ? rawAccounts.split(',').map((s) => s.trim()).filter(Boolean)
      : undefined;
  return {
    ...q,
    accountIds,
  };
}

export async function groupManagerRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authMiddleware);

  const BASE = '/api/v1/group-manager';

  // ── 1. Danh sách nhóm & bộ lọc kết hợp ────────────────────────────────────
  app.get(`${BASE}/groups`, async (request) => {
    const orgId = request.user!.orgId;
    const q = normalizeQueryFilters((request.query ?? {}) as Record<string, any>);
    const existingCount = await prisma.zaloAccountGroup.count({ where: { orgId } });
    if (existingCount === 0) {
      await backfillGroupsFromExistingData(orgId);
    }
    return listAccountGroups(orgId, q);
  });

  // Trả toàn bộ ID theo bộ lọc hiện tại (phục vụ nút "Chọn tất cả nhóm theo bộ lọc")
  app.get(`${BASE}/groups/ids`, async (request) => {
    const orgId = request.user!.orgId;
    const q = normalizeQueryFilters((request.query ?? {}) as Record<string, any>);
    const where = buildAccountGroupWhere(orgId, q);
    const rows = await prisma.zaloAccountGroup.findMany({
      where,
      select: { id: true },
      take: 10_000,
    });
    return { ids: rows.map((r) => r.id), total: rows.length };
  });

  // Đồng bộ nhóm từ dữ liệu crawl sẵn có (non-destructive)
  app.post(`${BASE}/groups/backfill`, async (request) => {
    return backfillGroupsFromExistingData(request.user!.orgId);
  });

  // Đồng bộ trực tiếp danh sách nhóm + vai trò + quyền nhắn + trạng thái thông báo từ Zalo
  app.post<{ Body: { accountIds?: string[] } }>(`${BASE}/groups/sync`, async (request) => {
    const accountIds = Array.isArray(request.body?.accountIds)
      ? request.body.accountIds.map(String).filter(Boolean)
      : undefined;
    return syncAccountsGroups(request.user!.orgId, accountIds, defaultGroupManagerAdapter);
  });

  // Cập nhật trạng thái đồng ý nhận thông báo nhóm hàng loạt
  app.post<{
    Body: { accountGroupIds?: string[]; notifyConsent: 'consented' | 'not_consented' | 'opt_out' };
  }>(`${BASE}/groups/bulk-consent`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const ids = Array.isArray(request.body?.accountGroupIds) ? request.body.accountGroupIds : [];
    const status = request.body?.notifyConsent;
    if (!ids.length) return reply.status(400).send({ error: 'Vui lòng chọn ít nhất một nhóm' });
    if (!['consented', 'not_consented', 'opt_out'].includes(status)) {
      return reply.status(400).send({ error: 'Trạng thái đồng ý nhận thông báo không hợp lệ' });
    }
    const res = await prisma.zaloAccountGroup.updateMany({
      where: { orgId, id: { in: ids } },
      data: { notifyConsent: status },
    });
    return { updated: res.count };
  });

  // Xuất danh sách nhóm ra Excel
  app.get(`${BASE}/groups/export.xlsx`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const q = normalizeQueryFilters((request.query ?? {}) as Record<string, any>);
    const data = await listAccountGroups(orgId, { ...q, page: 1, limit: 5000 });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Danh sách nhóm Zalo');
    ws.columns = [
      { header: 'STT', key: 'stt', width: 8 },
      { header: 'ID nhóm', key: 'groupId', width: 24 },
      { header: 'Tên nhóm', key: 'groupName', width: 36 },
      { header: 'Số thành viên', key: 'totalMembers', width: 14 },
      { header: 'Tài khoản tham gia', key: 'accountName', width: 24 },
      { header: 'Vai trò', key: 'role', width: 16 },
      { header: 'Quyền nhắn tin', key: 'messagePermission', width: 20 },
      { header: 'Thông báo', key: 'notificationStatus', width: 20 },
      { header: 'Trạng thái TV', key: 'membershipStatus', width: 16 },
      { header: 'Nhận thông báo', key: 'notifyConsent', width: 18 },
      { header: 'Crawl thành viên', key: 'crawlStatus', width: 18 },
      { header: 'Đồng bộ gần nhất', key: 'lastSyncedAt', width: 22 },
    ];
    for (const item of data.items) {
      ws.addRow({
        stt: item.stt,
        groupId: item.groupId,
        groupName: item.groupName,
        totalMembers: item.totalMembers,
        accountName: item.accountName,
        role: roleLabelVi(item.role),
        messagePermission: permLabelVi(item.messagePermission),
        notificationStatus: notifLabelVi(item.notificationStatus),
        membershipStatus: membershipLabelVi(item.membershipStatus),
        notifyConsent:
          item.notifyConsent === 'consented'
            ? 'Đã đồng ý'
            : item.notifyConsent === 'opt_out'
              ? 'Từ chối'
              : 'Chưa đồng ý',
        crawlStatus: item.crawlStatus === 'crawled' ? `Đã crawl (${item.crawledMemberCount})` : 'Chưa crawl',
        lastSyncedAt: item.lastSyncedAt ? new Date(item.lastSyncedAt).toLocaleString('vi-VN') : '',
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="zalo-groups.xlsx"');
    return reply.send(Buffer.from(buf));
  });

  // ── 2. Xử lý nền thao tác hàng loạt trên nhóm chọn ───────────────────────
  app.get(`${BASE}/batch-jobs`, async (request) => {
    const jobs = await prisma.zaloGroupBatchJob.findMany({
      where: { orgId: request.user!.orgId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return { jobs };
  });

  app.post<{
    Body: { actionType: BatchActionType; accountGroupIds: string[]; confirmed?: boolean };
  }>(`${BASE}/batch-jobs`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const { actionType, accountGroupIds, confirmed } = request.body ?? {};
    const allowedActions: BatchActionType[] = ['leave', 'mute', 'unmute', 'sync_info', 'check_permission'];
    if (!allowedActions.includes(actionType)) {
      return reply.status(400).send({ error: 'Loại thao tác nhóm không hợp lệ' });
    }
    const ids = Array.isArray(accountGroupIds) ? Array.from(new Set(accountGroupIds.map(String).filter(Boolean))) : [];
    if (!ids.length) {
      return reply.status(400).send({ error: 'Vui lòng chọn ít nhất một nhóm để thực hiện' });
    }
    if (actionType === 'leave' && !confirmed) {
      return reply.status(400).send({ error: 'Cần xác nhận danh sách nhóm và tài khoản bị ảnh hưởng trước khi rời nhóm' });
    }

    // Chỉ lấy đúng các bản ghi thuộc org hiện tại
    const matched = await prisma.zaloAccountGroup.findMany({
      where: { orgId, id: { in: ids } },
      select: { id: true, zaloAccountId: true },
    });
    if (!matched.length) {
      return reply.status(404).send({ error: 'Không tìm thấy nhóm hợp lệ trong lựa chọn' });
    }

    const job = await prisma.zaloGroupBatchJob.create({
      data: {
        orgId,
        actionType,
        targetAccountGroupIds: matched.map((m) => m.id),
        accountIds: Array.from(new Set(matched.map((m) => m.zaloAccountId))),
        state: 'queued',
        totalCount: matched.length,
        createdById: request.user!.id,
      },
    });
    await enqueueGroupBatchJob(job.id);
    return reply.status(201).send({ job });
  });

  for (const action of ['pause', 'resume', 'stop'] as const) {
    app.post<{ Params: { id: string } }>(`${BASE}/batch-jobs/:id/${action}`, async (request, reply) => {
      const orgId = request.user!.orgId;
      const existing = await prisma.zaloGroupBatchJob.findFirst({ where: { id: request.params.id, orgId } });
      if (!existing) return reply.status(404).send({ error: 'job_not_found' });

      if (action === 'pause') {
        const job = await prisma.zaloGroupBatchJob.update({
          where: { id: existing.id },
          data: { state: 'paused', pausedAt: new Date() },
        });
        return { job };
      }
      if (action === 'stop') {
        const job = await prisma.zaloGroupBatchJob.update({
          where: { id: existing.id },
          data: { state: 'stopped', finishedAt: new Date() },
        });
        return { job };
      }
      const job = await prisma.zaloGroupBatchJob.update({
        where: { id: existing.id },
        data: { state: 'queued', lastError: null },
      });
      await enqueueGroupBatchJob(job.id);
      return { job };
    });
  }

  // ── 3. Nhật ký thao tác nhóm (Section VII) ──────────────────────────────
  const buildActionLogWhere = (orgId: string, q: Record<string, any>): Prisma.ZaloGroupActionLogWhereInput => {
    const where: Prisma.ZaloGroupActionLogWhereInput = { orgId };
    if (q.accountId) where.zaloAccountId = String(q.accountId);
    if (q.groupId) where.groupId = { contains: String(q.groupId).trim(), mode: 'insensitive' };
    if (q.actionType) where.actionType = String(q.actionType);
    if (q.result) where.result = String(q.result);
    if (q.q) {
      const kw = String(q.q).trim();
      where.OR = [
        { groupId: { contains: kw, mode: 'insensitive' } },
        { groupName: { contains: kw, mode: 'insensitive' } },
        { accountName: { contains: kw, mode: 'insensitive' } },
        { errorMessage: { contains: kw, mode: 'insensitive' } },
      ];
    }
    const from = parseDate(q.dateFrom, false);
    const to = parseDate(q.dateTo, true);
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }
    return where;
  };

  app.get(`${BASE}/action-logs`, async (request) => {
    const orgId = request.user!.orgId;
    const q = (request.query ?? {}) as Record<string, any>;
    const page = Math.max(1, Number(q.page ?? 1) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 25) || 25));
    const where = buildActionLogWhere(orgId, q);
    const [total, items] = await Promise.all([
      prisma.zaloGroupActionLog.count({ where }),
      prisma.zaloGroupActionLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return { items, total, page, limit };
  });

  app.get(`${BASE}/action-logs/export.xlsx`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const q = (request.query ?? {}) as Record<string, any>;
    const items = await prisma.zaloGroupActionLog.findMany({
      where: buildActionLogWhere(orgId, q),
      orderBy: { createdAt: 'desc' },
      take: 5000,
    });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Nhật ký thao tác nhóm');
    ws.columns = [
      { header: 'Thời gian', key: 'createdAt', width: 22 },
      { header: 'Tài khoản Zalo', key: 'accountName', width: 22 },
      { header: 'ID nhóm', key: 'groupId', width: 24 },
      { header: 'Tên nhóm', key: 'groupName', width: 30 },
      { header: 'Loại thao tác', key: 'actionType', width: 18 },
      { header: 'Trước', key: 'statusBefore', width: 14 },
      { header: 'Sau', key: 'statusAfter', width: 14 },
      { header: 'Kết quả', key: 'result', width: 14 },
      { header: 'Chi tiết thực tế', key: 'actualResult', width: 36 },
      { header: 'Nguyên nhân lỗi', key: 'errorMessage', width: 36 },
    ];
    for (const row of items) {
      ws.addRow({
        ...row,
        createdAt: new Date(row.createdAt).toLocaleString('vi-VN'),
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="zalo-group-action-logs.xlsx"');
    return reply.send(Buffer.from(buf));
  });

  // ── 4. Dashboard thống kê nhóm (Section VIII) ─────────────────────────────
  app.get(`${BASE}/stats`, async (request) => {
    const orgId = request.user!.orgId;
    const activeScope: Prisma.ZaloAccountGroupWhereInput = {
      orgId,
      membershipStatus: 'active',
      zaloAccount: { archivedAt: null },
    };

    const [
      uniqueGroupRows,
      totalMemberships,
      allowedCount,
      restrictedCount,
      unknownPermCount,
      notifEnabledCount,
      notifMutedCount,
      crawledCount,
      uncrawledCount,
      consentedCount,
      recentLogs,
      recentBroadcasts,
    ] = await Promise.all([
      prisma.zaloAccountGroup.findMany({
        where: activeScope,
        select: { groupId: true },
        distinct: ['groupId'],
      }),
      prisma.zaloAccountGroup.count({ where: activeScope }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, messagePermission: 'allowed' } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, messagePermission: 'restricted' } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, messagePermission: 'unknown' } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, notificationStatus: 'enabled' } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, notificationStatus: 'muted' } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, sourceGroup: { lastCrawledAt: { not: null } } } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, sourceGroup: { lastCrawledAt: null } } }),
      prisma.zaloAccountGroup.count({ where: { ...activeScope, notifyConsent: 'consented' } }),
      prisma.zaloGroupActionLog.groupBy({
        by: ['actionType', 'result'],
        where: { orgId },
        _count: { _all: true },
      }),
      prisma.zaloGroupBroadcastLog.groupBy({
        by: ['status'],
        where: { orgId },
        _count: { _all: true },
      }),
    ]);

    return {
      kpis: {
        uniqueGroups: uniqueGroupRows.length,
        totalMemberships,
        allowed: allowedCount,
        restricted: restrictedCount,
        unknownPermission: unknownPermCount,
        notificationEnabled: notifEnabledCount,
        notificationMuted: notifMutedCount,
        crawled: crawledCount,
        uncrawled: uncrawledCount,
        consented: consentedCount,
      },
      actionSummary: recentLogs.map((r) => ({
        actionType: r.actionType,
        result: r.result,
        count: r._count._all,
      })),
      broadcastSummary: recentBroadcasts.map((r) => ({
        status: r.status,
        count: r._count._all,
      })),
    };
  });

  // ── 5. Chiến dịch gửi thông báo đến nhóm (Section X) ───────────────────────
  app.post<{ Body: GroupBroadcastInput }>(`${BASE}/broadcasts/preview`, async (request) => {
    return previewGroupBroadcast(request.user!.orgId, request.body ?? {});
  });

  app.get(`${BASE}/broadcasts`, async (request) => {
    const campaigns = await prisma.zaloGroupBroadcastCampaign.findMany({
      where: { orgId: request.user!.orgId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      campaigns: campaigns.map((c) => ({
        ...c,
        imageAttachments: serializeSavedImages(c.imageAttachments),
        fileAttachments: serializeSavedFiles(c.fileAttachments),
      })),
    };
  });

  app.post<{ Body: GroupBroadcastInput & { autoStart?: boolean } }>(
    `${BASE}/broadcasts`,
    async (request, reply) => {
      const orgId = request.user!.orgId;
      const body = request.body ?? {};
      if (!body.name?.trim()) {
        return reply.status(400).send({ error: 'Vui lòng nhập tên thông báo / chiến dịch nhóm' });
      }
      let validatedImages;
      let validatedFiles;
      try {
        validatedImages = validateSavedImages(body.imageAttachments ?? []);
        validatedFiles = validateSavedFiles(body.fileAttachments ?? []);
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Tệp đính kèm không hợp lệ' });
      }
      const messageText = String(body.messageTemplate ?? '').trim();
      if (!messageText && !validatedImages.length && !validatedFiles.length) {
        return reply.status(400).send({ error: 'Vui lòng nhập nội dung tin nhắn hoặc chọn ảnh/tệp đính kèm' });
      }

      const scheduleMode = body.scheduleMode === 'scheduled' ? 'scheduled' : 'immediate';
      let scheduledAt: Date | null = null;
      if (scheduleMode === 'scheduled') {
        if (!body.scheduledAt) {
          return reply.status(400).send({ error: 'Vui lòng chọn thời gian hẹn gửi' });
        }
        scheduledAt = new Date(body.scheduledAt);
        if (Number.isNaN(scheduledAt.getTime())) {
          return reply.status(400).send({ error: 'Thời gian hẹn gửi không hợp lệ' });
        }
      }

      const preview = await previewGroupBroadcast(orgId, {
        ...body,
        imageAttachments: validatedImages,
        fileAttachments: validatedFiles,
      });

      const delayMin = Math.max(10, Math.round(Number(body.delayMinSec ?? 15)));
      const delayMax = Math.max(delayMin, Math.round(Number(body.delayMaxSec ?? 30)));
      const announcementHash = computeAnnouncementHash(messageText, validatedImages, validatedFiles);

      const initialState =
        scheduleMode === 'scheduled'
          ? 'scheduled'
          : body.autoStart
            ? 'running'
            : 'draft';

      const campaign = await prisma.zaloGroupBroadcastCampaign.create({
        data: {
          orgId,
          name: body.name.trim(),
          accountIds: (body.accountIds ?? []) as Prisma.InputJsonValue,
          targetAccountGroupIds: (body.targetAccountGroupIds ?? []) as Prisma.InputJsonValue,
          messageTemplate: body.messageTemplate ?? '',
          imageAttachments: validatedImages as unknown as Prisma.InputJsonValue,
          fileAttachments: validatedFiles as unknown as Prisma.InputJsonValue,
          announcementHash,
          scheduleMode,
          scheduledAt,
          delayMinSec: delayMin,
          delayMaxSec: delayMax,
          state: initialState,
          totalSelected: preview.totalSelected,
          eligibleCount: preview.eligibleCount,
          pendingCount: preview.eligibleCount,
          createdById: request.user!.id,
        },
      });

      if (initialState === 'running') {
        await enqueueGroupBroadcastCampaign(campaign.id);
      }

      return reply.status(201).send({
        campaign: {
          ...campaign,
          imageAttachments: serializeSavedImages(campaign.imageAttachments),
          fileAttachments: serializeSavedFiles(campaign.fileAttachments),
        },
        preview,
      });
    },
  );

  for (const action of ['start', 'pause', 'resume', 'stop'] as const) {
    app.post<{ Params: { id: string } }>(`${BASE}/broadcasts/:id/${action}`, async (request, reply) => {
      const orgId = request.user!.orgId;
      const existing = await prisma.zaloGroupBroadcastCampaign.findFirst({ where: { id: request.params.id, orgId } });
      if (!existing) return reply.status(404).send({ error: 'broadcast_not_found' });

      if (action === 'pause') {
        const updated = await prisma.zaloGroupBroadcastCampaign.update({
          where: { id: existing.id },
          data: { state: 'paused', pausedAt: new Date() },
        });
        return { campaign: updated };
      }
      if (action === 'stop') {
        const updated = await prisma.zaloGroupBroadcastCampaign.update({
          where: { id: existing.id },
          data: { state: 'stopped', finishedAt: new Date() },
        });
        return { campaign: updated };
      }

      const resetCursor =
        action === 'start' && ['completed', 'stopped', 'failed'].includes(existing.state)
          ? { cursorIndex: 0, processedCount: 0, successCount: 0, failedCount: 0, skippedCount: 0, finishedAt: null }
          : {};
      const updated = await prisma.zaloGroupBroadcastCampaign.update({
        where: { id: existing.id },
        data: { state: 'running', lastError: null, ...resetCursor },
      });
      await enqueueGroupBroadcastCampaign(updated.id);
      return { campaign: updated };
    });
  }

  app.delete<{ Params: { id: string } }>(`${BASE}/broadcasts/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloGroupBroadcastCampaign.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'broadcast_not_found' });
    if (existing.state === 'running') {
      return reply.status(400).send({ error: 'Hãy tạm dừng chiến dịch trước khi xóa' });
    }
    await prisma.zaloGroupBroadcastCampaign.delete({ where: { id: existing.id } });
    return { ok: true };
  });

  // ── 6. Lịch sử gửi tin nhóm & Xuất Excel ──────────────────────────────────
  const buildBroadcastLogWhere = (orgId: string, q: Record<string, any>): Prisma.ZaloGroupBroadcastLogWhereInput => {
    const where: Prisma.ZaloGroupBroadcastLogWhereInput = { orgId };
    if (q.campaignId) where.campaignId = String(q.campaignId);
    if (q.accountId) where.zaloAccountId = String(q.accountId);
    if (q.status) where.status = String(q.status);
    if (q.groupId) where.groupId = { contains: String(q.groupId).trim(), mode: 'insensitive' };
    if (q.q) {
      const kw = String(q.q).trim();
      where.OR = [
        { groupId: { contains: kw, mode: 'insensitive' } },
        { groupName: { contains: kw, mode: 'insensitive' } },
        { accountName: { contains: kw, mode: 'insensitive' } },
        { messageContent: { contains: kw, mode: 'insensitive' } },
        { errorMessage: { contains: kw, mode: 'insensitive' } },
      ];
    }
    const from = parseDate(q.dateFrom, false);
    const to = parseDate(q.dateTo, true);
    if (from || to) {
      where.createdAt = {
        ...(from ? { gte: from } : {}),
        ...(to ? { lte: to } : {}),
      };
    }
    return where;
  };

  app.get(`${BASE}/broadcast-logs`, async (request) => {
    const orgId = request.user!.orgId;
    const q = (request.query ?? {}) as Record<string, any>;
    const page = Math.max(1, Number(q.page ?? 1) || 1);
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 25) || 25));
    const where = buildBroadcastLogWhere(orgId, q);
    const [total, items] = await Promise.all([
      prisma.zaloGroupBroadcastLog.count({ where }),
      prisma.zaloGroupBroadcastLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { campaign: { select: { name: true } } },
      }),
    ]);
    return {
      items: items.map((row) => ({ ...row, campaignName: row.campaign?.name ?? null })),
      total,
      page,
      limit,
    };
  });

  app.get(`${BASE}/broadcast-logs/export.xlsx`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const q = (request.query ?? {}) as Record<string, any>;
    const items = await prisma.zaloGroupBroadcastLog.findMany({
      where: buildBroadcastLogWhere(orgId, q),
      orderBy: { createdAt: 'desc' },
      take: 5000,
      include: { campaign: { select: { name: true } } },
    });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Lịch sử gửi tin nhóm');
    ws.columns = [
      { header: 'Thời gian', key: 'createdAt', width: 22 },
      { header: 'Chiến dịch', key: 'campaignName', width: 26 },
      { header: 'Tài khoản Zalo', key: 'accountName', width: 22 },
      { header: 'ID nhóm', key: 'groupId', width: 24 },
      { header: 'Tên nhóm', key: 'groupName', width: 30 },
      { header: 'Nội dung gửi', key: 'messageContent', width: 42 },
      { header: 'Đính kèm', key: 'attachmentSummary', width: 18 },
      { header: 'Trạng thái', key: 'status', width: 14 },
      { header: 'Chi tiết', key: 'actualResult', width: 32 },
      { header: 'Nguyên nhân lỗi', key: 'errorMessage', width: 32 },
    ];
    for (const row of items) {
      ws.addRow({
        ...row,
        campaignName: row.campaign?.name ?? '',
        createdAt: new Date(row.sentAt ?? row.createdAt).toLocaleString('vi-VN'),
      });
    }
    const buf = await wb.xlsx.writeBuffer();
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', 'attachment; filename="zalo-group-broadcast-logs.xlsx"');
    return reply.send(Buffer.from(buf));
  });
}
