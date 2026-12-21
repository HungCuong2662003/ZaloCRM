// SPDX-License-Identifier: AGPL-3.0-or-later
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import ExcelJS from 'exceljs';
import { authMiddleware } from '../auth/auth-middleware.js';
import { prisma } from '../../shared/database/prisma-client.js';
import { logger } from '../../shared/utils/logger.js';
import {
  auditAndMergeDuplicates,
  createBackupSnapshot,
  getOwnZaloAccountUids,
  listBackups,
  restoreBackupSnapshot,
  syncLegacyGroupMembers,
} from './member-dedupe-service.js';
import {
  buildMemberWhere,
  defaultZaloActionAdapter,
  previewCampaignTargets,
  runCampaignPreflight,
  type CampaignConfigInput,
  type MemberFilterQuery,
} from './interaction-campaign-service.js';
import { enqueueInteractionCampaign } from './interaction-campaign-queue.js';
import { sanitizeErrorText } from './interaction-sanitize.js';
import { serializeSavedImages, validateSavedImages } from '../../shared/storage/saved-image-attachments.js';

function parseDate(value?: string, endOfDay = false): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`)
    : new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

function buildLogWhere(orgId: string, query: any): Prisma.ZaloInteractionLogWhereInput {
  const where: Prisma.ZaloInteractionLogWhereInput = { orgId };
  if (query.campaignId) where.campaignId = String(query.campaignId);
  if (query.accountId) where.zaloAccountId = String(query.accountId);
  if (query.status) where.status = String(query.status);
  if (query.actionType) where.actionType = String(query.actionType);
  if (query.sourceGroupId) where.sourceGroupId = String(query.sourceGroupId);
  const q = String(query.q ?? '').trim();
  if (q) {
    where.OR = [
      { recipientUid: { contains: q, mode: 'insensitive' } },
      { recipientName: { contains: q, mode: 'insensitive' } },
      { accountName: { contains: q, mode: 'insensitive' } },
      { sourceGroupName: { contains: q, mode: 'insensitive' } },
      { errorMessage: { contains: q, mode: 'insensitive' } },
    ];
  }
  const fromDate = parseDate(query.dateFrom, false);
  const toDate = parseDate(query.dateTo, true);
  if (fromDate || toDate) {
    where.createdAt = {
      ...(fromDate ? { gte: fromDate } : {}),
      ...(toDate ? { lte: toDate } : {}),
    };
  }
  return where;
}

export async function interactionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', authMiddleware);
  const BASE = '/api/v1/interactions';

  // ── 1. Danh sách thành viên (đủ 15 cột + 13 bộ lọc + tổng số) ──────────
  app.get<{
    Querystring: MemberFilterQuery & { page?: string; limit?: string; sortBy?: string; sortDir?: string };
  }>(`${BASE}/members`, async (request, reply) => {
    const orgId = request.user!.orgId;
    try {
      // Tự đồng bộ dữ liệu cũ lần đầu nếu hồ sơ mới đang trống nhưng group_members đã có dữ liệu
      const existingCount = await prisma.zaloMemberProfile.count({ where: { orgId } });
      if (existingCount === 0) {
        const legacyCount = await prisma.groupMember.count({ where: { orgId } });
        if (legacyCount > 0) {
          await syncLegacyGroupMembers(orgId);
        }
      }

      const page = Math.max(1, parseInt(request.query.page ?? '1', 10) || 1);
      const limit = Math.min(200, Math.max(1, parseInt(request.query.limit ?? '25', 10) || 25));
      const sortBy = String(request.query.sortBy ?? 'lastCrawledAt');
      const sortDir: 'asc' | 'desc' = request.query.sortDir === 'asc' ? 'asc' : 'desc';

      const ALLOWED_SORT = new Set([
        'zaloUid',
        'displayName',
        'firstCrawledAt',
        'lastCrawledAt',
        'consentStatus',
        'friendStatus',
        'messageStatus',
        'lastInteractedAt',
        'interactionCount',
        'lastResult',
      ]);
      const orderBy = ALLOWED_SORT.has(sortBy) ? { [sortBy]: sortDir } : { lastCrawledAt: 'desc' as const };

      const ownUids = await getOwnZaloAccountUids(orgId);
      const where = buildMemberWhere(orgId, request.query, undefined, ownUids);
      const [rows, total, sourceGroups, accounts] = await Promise.all([
        prisma.zaloMemberProfile.findMany({
          where,
          orderBy,
          skip: (page - 1) * limit,
          take: limit,
          include: {
            memberships: {
              include: { sourceGroup: { select: { groupId: true, name: true, totalMembers: true } } },
              orderBy: { lastSeenAt: 'desc' },
            },
          },
        }),
        prisma.zaloMemberProfile.count({ where }),
        prisma.zaloSourceGroup.findMany({
          where: { orgId },
          orderBy: [{ name: 'asc' }, { lastCrawledAt: 'desc' }],
          select: { groupId: true, name: true, totalMembers: true, lastCrawledAt: true },
        }),
        prisma.zaloAccount.findMany({
          where: { orgId, archivedAt: null },
          select: { id: true, displayName: true, zaloUid: true, status: true },
        }),
      ]);

      const accountMap = new Map(accounts.map((a) => [a.id, a]));
      const items = rows.map((row, idx) => ({
        stt: (page - 1) * limit + idx + 1,
        ...row,
        fullName: row.displayName || row.zaloName || row.zaloUid,
        sourceGroups: row.memberships.map((m) => ({
          groupId: m.groupId,
          name: m.sourceGroup?.name || m.groupId,
          isAdmin: m.isAdmin,
          lastSeenAt: m.lastSeenAt,
        })),
        lastInteractedAccountName: row.lastInteractedAccountId
          ? accountMap.get(row.lastInteractedAccountId)?.displayName || row.lastInteractedAccountId
          : null,
      }));

      return {
        items,
        total,
        page,
        limit,
        sourceGroups,
        accounts,
        excludedOwnAccountsCount: ownUids.length,
      };
    } catch (err) {
      logger.error({ err }, '[interactions] GET /members failed');
      return reply.status(500).send({ error: sanitizeErrorText(err) });
    }
  });

  app.patch<{
    Params: { id: string };
    Body: {
      consentStatus?: 'not_consented' | 'consented' | 'opt_out';
      friendStatus?: 'not_friend' | 'pending' | 'friend' | 'failed' | 'manual_required';
      messageStatus?: 'not_sent' | 'pending' | 'sent' | 'failed' | 'skipped';
      note?: string | null;
      confirmManualFriendAccountId?: string;
    };
  }>(`${BASE}/members/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const { id } = request.params;
    const body = request.body ?? {};
    const existing = await prisma.zaloMemberProfile.findFirst({ where: { id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'member_not_found' });

    const data: Prisma.ZaloMemberProfileUpdateInput = {};
    if (body.consentStatus && ['not_consented', 'consented', 'opt_out'].includes(body.consentStatus)) {
      data.consentStatus = body.consentStatus;
      data.consentUpdatedAt = new Date();
      if (body.consentStatus === 'opt_out') {
        await prisma.zaloExclusionEntry.upsert({
          where: { orgId_zaloUid: { orgId, zaloUid: existing.zaloUid } },
          create: {
            orgId,
            zaloUid: existing.zaloUid,
            reason: 'Người nhận từ chối nhận liên hệ',
            source: 'opt_out',
            createdById: request.user!.id,
          },
          update: { source: 'opt_out' },
        });
      } else {
        await prisma.zaloExclusionEntry.deleteMany({
          where: { orgId, zaloUid: existing.zaloUid },
        });
      }
    }
    if (body.friendStatus) data.friendStatus = body.friendStatus;
    if (body.messageStatus) data.messageStatus = body.messageStatus;
    if (body.note !== undefined) data.note = body.note;

    // Xác nhận thủ công gửi kết bạn theo yêu cầu người dùng
    if (body.confirmManualFriendAccountId) {
      const acct = await prisma.zaloAccount.findFirst({
        where: { id: body.confirmManualFriendAccountId, orgId, archivedAt: null },
        select: { id: true, displayName: true, status: true },
      });
      if (!acct) return reply.status(404).send({ error: 'account_not_found' });
      if (acct.status !== 'connected') {
        return reply.status(400).send({ error: 'Tài khoản Zalo chưa kết nối' });
      }
      if (existing.consentStatus === 'opt_out') {
        return reply.status(400).send({ error: 'Thành viên nằm trong danh sách từ chối' });
      }
      const started = Date.now();
      try {
        const res = await defaultZaloActionAdapter.sendFriendRequest(
          acct.id,
          existing.zaloUid,
          'Xin chào, tôi muốn kết bạn với bạn.',
        );
        const nowAt = new Date();
        await prisma.zaloInteractionLog.create({
          data: {
            orgId,
            memberProfileId: existing.id,
            zaloAccountId: acct.id,
            accountName: acct.displayName || acct.id,
            recipientUid: existing.zaloUid,
            recipientName: existing.displayName || existing.zaloName || existing.zaloUid,
            actionType: 'friend_request',
            statusBefore: existing.friendStatus,
            statusAfter: res.ok ? 'pending' : 'failed',
            status: res.ok ? 'SUCCESS' : 'FAILED',
            actualResult: res.ok ? 'Người dùng xác nhận gửi kết bạn thành công' : sanitizeErrorText(res.errorMessage),
            errorCode: res.ok ? null : res.errorCode ?? 'FAILED',
            errorMessage: res.ok ? null : sanitizeErrorText(res.errorMessage),
            durationMs: Date.now() - started,
          },
        });
        data.friendStatus = res.ok ? 'pending' : 'failed';
        data.friendLastAt = nowAt;
        data.friendAccountId = acct.id;
        data.lastInteractedAccountId = acct.id;
        data.lastInteractedAt = nowAt;
        data.interactionCount = { increment: 1 };
        data.lastResult = res.ok ? 'SUCCESS' : 'FAILED';
      } catch (err) {
        const safeErr = sanitizeErrorText(err);
        await prisma.zaloInteractionLog.create({
          data: {
            orgId,
            memberProfileId: existing.id,
            zaloAccountId: acct.id,
            accountName: acct.displayName || acct.id,
            recipientUid: existing.zaloUid,
            recipientName: existing.displayName || existing.zaloName || existing.zaloUid,
            actionType: 'friend_request',
            statusBefore: existing.friendStatus,
            statusAfter: 'failed',
            status: 'FAILED',
            actualResult: safeErr,
            errorCode: 'API_ERROR',
            errorMessage: safeErr,
            durationMs: Date.now() - started,
          },
        });
        data.friendStatus = 'failed';
        data.lastResult = 'FAILED';
        data.lastErrorMessage = safeErr;
      }
    }

    const updated = await prisma.zaloMemberProfile.update({
      where: { id: existing.id },
      data,
    });
    return { item: updated };
  });

  app.post<{
    Body: { memberIds?: string[]; consentStatus: 'not_consented' | 'consented' | 'opt_out'; applyAllFiltered?: boolean; filters?: MemberFilterQuery };
  }>(`${BASE}/members/bulk-consent`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const { memberIds, consentStatus, applyAllFiltered, filters } = request.body ?? {};
    if (!['not_consented', 'consented', 'opt_out'].includes(consentStatus)) {
      return reply.status(400).send({ error: 'invalid_consent_status' });
    }
    const ownUids = await getOwnZaloAccountUids(orgId);
    const where: Prisma.ZaloMemberProfileWhereInput = applyAllFiltered
      ? buildMemberWhere(orgId, filters ?? {}, undefined, ownUids)
      : {
          orgId,
          id: { in: Array.isArray(memberIds) ? memberIds : [] },
          ...(ownUids.length ? { zaloUid: { notIn: ownUids } } : {}),
        };

    const targets = await prisma.zaloMemberProfile.findMany({
      where,
      select: { id: true, zaloUid: true },
    });
    if (!targets.length) return { updated: 0 };

    const now = new Date();
    const result = await prisma.zaloMemberProfile.updateMany({
      where: { orgId, id: { in: targets.map((t) => t.id) } },
      data: { consentStatus, consentUpdatedAt: now },
    });

    if (consentStatus === 'opt_out') {
      for (const t of targets) {
        await prisma.zaloExclusionEntry.upsert({
          where: { orgId_zaloUid: { orgId, zaloUid: t.zaloUid } },
          create: {
            orgId,
            zaloUid: t.zaloUid,
            reason: 'Đánh dấu từ chối nhận liên hệ hàng loạt',
            source: 'opt_out',
            createdById: request.user!.id,
          },
          update: { source: 'opt_out' },
        });
      }
    } else {
      await prisma.zaloExclusionEntry.deleteMany({
        where: { orgId, zaloUid: { in: targets.map((t) => t.zaloUid) } },
      });
    }

    return { updated: result.count };
  });

  app.get<{ Querystring: MemberFilterQuery }>(`${BASE}/members/export.xlsx`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const ownUids = await getOwnZaloAccountUids(orgId);
    const where = buildMemberWhere(orgId, request.query, undefined, ownUids);
    const [rows, accounts] = await Promise.all([
      prisma.zaloMemberProfile.findMany({
        where,
        orderBy: { lastCrawledAt: 'desc' },
        take: 20_000,
        include: {
          memberships: {
            include: { sourceGroup: { select: { groupId: true, name: true } } },
          },
        },
      }),
      prisma.zaloAccount.findMany({ where: { orgId }, select: { id: true, displayName: true } }),
    ]);
    const accountMap = new Map(accounts.map((a) => [a.id, a.displayName || a.id]));

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('ThanhVienZalo');
    ws.columns = [
      { header: 'STT', key: 'stt', width: 8 },
      { header: 'UID Zalo', key: 'zaloUid', width: 24 },
      { header: 'Họ và tên', key: 'fullName', width: 28 },
      { header: 'Số điện thoại', key: 'phone', width: 16 },
      { header: 'Nhóm nguồn', key: 'sourceGroups', width: 38 },
      { header: 'Ngày thu thập', key: 'crawledAt', width: 22 },
      { header: 'Đồng ý nhận liên hệ', key: 'consentStatus', width: 20 },
      { header: 'Trạng thái kết bạn', key: 'friendStatus', width: 18 },
      { header: 'Trạng thái nhắn tin', key: 'messageStatus', width: 18 },
      { header: 'Tài khoản đã tương tác', key: 'accountName', width: 24 },
      { header: 'Tương tác gần nhất', key: 'lastInteractedAt', width: 22 },
      { header: 'Số lần tương tác', key: 'interactionCount', width: 16 },
      { header: 'Kết quả', key: 'lastResult', width: 16 },
      { header: 'Nguyên nhân lỗi', key: 'lastErrorMessage', width: 32 },
      { header: 'Ghi chú', key: 'note', width: 32 },
    ];
    rows.forEach((r, idx) => {
      ws.addRow({
        stt: idx + 1,
        zaloUid: r.zaloUid,
        fullName: r.displayName || r.zaloName || '',
        phone: r.phone || '',
        sourceGroups: r.memberships.map((m) => m.sourceGroup?.name || m.groupId).join('; '),
        crawledAt: r.firstCrawledAt.toISOString(),
        consentStatus: r.consentStatus,
        friendStatus: r.friendStatus,
        messageStatus: r.messageStatus,
        accountName: r.lastInteractedAccountId ? (accountMap.get(r.lastInteractedAccountId) || r.lastInteractedAccountId) : '',
        lastInteractedAt: r.lastInteractedAt ? r.lastInteractedAt.toISOString() : '',
        interactionCount: r.interactionCount,
        lastResult: r.lastResult || '',
        lastErrorMessage: r.lastErrorMessage || '',
        note: r.note || '',
      });
    });

    const buf = await wb.xlsx.writeBuffer();
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="zalo-interaction-members.xlsx"')
      .send(Buffer.from(buf));
  });

  // ── 2. Đồng bộ dữ liệu cũ & Kiểm tra/hợp nhất trùng UID ────────────────
  app.post(`${BASE}/sync-legacy`, async (request) => {
    return syncLegacyGroupMembers(request.user!.orgId);
  });

  app.post<{ Body: { dryRun?: boolean } }>(`${BASE}/dedupe-audit`, async (request) => {
    const dryRun = request.body?.dryRun !== false;
    return auditAndMergeDuplicates(request.user!.orgId, { dryRun });
  });

  // ── 3. Quản lý tài khoản Zalo & thống kê tương tác ──────────────────────
  app.get(`${BASE}/accounts`, async (request) => {
    const orgId = request.user!.orgId;
    const [accounts, logAgg] = await Promise.all([
      prisma.zaloAccount.findMany({
        where: { orgId, archivedAt: null },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          zaloUid: true,
          displayName: true,
          avatarUrl: true,
          phone: true,
          status: true,
          lastConnectedAt: true,
        },
      }),
      prisma.zaloInteractionLog.groupBy({
        by: ['zaloAccountId', 'status'],
        where: { orgId, zaloAccountId: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const statMap = new Map<string, { total: number; success: number; failed: number; skipped: number }>();
    for (const row of logAgg) {
      if (!row.zaloAccountId) continue;
      const entry = statMap.get(row.zaloAccountId) ?? { total: 0, success: 0, failed: 0, skipped: 0 };
      const cnt = row._count._all;
      entry.total += cnt;
      if (row.status === 'SUCCESS') entry.success += cnt;
      else if (row.status === 'FAILED') entry.failed += cnt;
      else entry.skipped += cnt;
      statMap.set(row.zaloAccountId, entry);
    }

    return {
      accounts: accounts.map((a) => {
        const st = statMap.get(a.id) ?? { total: 0, success: 0, failed: 0, skipped: 0 };
        return {
          ...a,
          totalInteractions: st.total,
          successCount: st.success,
          failedCount: st.failed,
          skippedCount: st.skipped,
        };
      }),
    };
  });

  // ── 4. Chiến dịch tương tác & Tiến trình worker ─────────────────────────
  app.get(`${BASE}/campaigns`, async (request) => {
    const orgId = request.user!.orgId;
    const campaigns = await prisma.zaloInteractionCampaign.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return {
      campaigns: campaigns.map((c) => ({
        ...c,
        imageAttachments: serializeSavedImages(c.imageAttachments),
      })),
    };
  });

  app.post<{ Body: CampaignConfigInput }>(`${BASE}/campaigns/preview`, async (request) => {
    return previewCampaignTargets(request.user!.orgId, request.body);
  });

  app.post<{ Body: CampaignConfigInput }>(`${BASE}/campaigns`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const body = request.body;
    if (!body?.name?.trim()) {
      return reply.status(400).send({ error: 'Vui lòng nhập tên chiến dịch' });
    }
    let validatedImages;
    try {
      validatedImages = validateSavedImages(body.imageAttachments ?? []);
    } catch (err: any) {
      return reply.status(400).send({ error: err?.message || 'Ảnh đính kèm không hợp lệ' });
    }
    const preview = await previewCampaignTargets(orgId, { ...body, imageAttachments: validatedImages });
    const delayMin = Math.max(5, Math.round(Number(body.delayMinSec ?? 15)));
    const delayMax = Math.max(delayMin, Math.round(Number(body.delayMaxSec ?? 30)));
    const campaign = await prisma.zaloInteractionCampaign.create({
      data: {
        orgId,
        name: body.name.trim(),
        actionType: body.actionType || 'message',
        sourceGroupIds: body.sourceGroupIds ?? [],
        accountIds: body.accountIds ?? [],
        targetFilters: (body.targetFilters ?? {}) as Prisma.InputJsonValue,
        messageTemplate: body.messageTemplate ?? '',
        imageAttachments: validatedImages as unknown as Prisma.InputJsonValue,
        maxContacts: Math.min(10_000, Math.max(1, Number(body.maxContacts ?? 50))),
        delayMinSec: delayMin,
        delayMaxSec: delayMax,
        startTime: body.startTime || null,
        breakWindows: (body.breakWindows ?? []) as unknown as Prisma.InputJsonValue,
        endTime: body.endTime || null,
        requireManualFriendConfirm: body.requireManualFriendConfirm !== false,
        allowAutoFriendApi: Boolean(body.allowAutoFriendApi),
        totalTargets: preview.totalMatched,
        createdById: request.user!.id,
      },
    });
    return reply.status(201).send({
      campaign: {
        ...campaign,
        imageAttachments: serializeSavedImages(campaign.imageAttachments),
      },
      preview,
    });
  });

  app.patch<{ Params: { id: string }; Body: Partial<CampaignConfigInput> }>(`${BASE}/campaigns/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloInteractionCampaign.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    if (existing.state === 'running') {
      return reply.status(400).send({ error: 'Hãy tạm dừng chiến dịch trước khi chỉnh sửa' });
    }
    const body = request.body ?? {};
    let nextImages: Prisma.InputJsonValue = (existing.imageAttachments ?? []) as Prisma.InputJsonValue;
    if (body.imageAttachments !== undefined) {
      try {
        nextImages = validateSavedImages(body.imageAttachments) as unknown as Prisma.InputJsonValue;
      } catch (err: any) {
        return reply.status(400).send({ error: err?.message || 'Ảnh đính kèm không hợp lệ' });
      }
    }
    const delayMin = body.delayMinSec !== undefined ? Math.max(5, Math.round(Number(body.delayMinSec))) : existing.delayMinSec;
    const delayMax = body.delayMaxSec !== undefined ? Math.max(delayMin, Math.round(Number(body.delayMaxSec))) : Math.max(delayMin, existing.delayMaxSec);
    const updated = await prisma.zaloInteractionCampaign.update({
      where: { id: existing.id },
      data: {
        name: body.name !== undefined ? body.name.trim() : existing.name,
        actionType: body.actionType ?? existing.actionType,
        sourceGroupIds: (body.sourceGroupIds ?? existing.sourceGroupIds) as Prisma.InputJsonValue,
        accountIds: (body.accountIds ?? existing.accountIds) as Prisma.InputJsonValue,
        targetFilters: (body.targetFilters ?? existing.targetFilters) as Prisma.InputJsonValue,
        messageTemplate: body.messageTemplate ?? existing.messageTemplate,
        imageAttachments: nextImages as Prisma.InputJsonValue,
        maxContacts: body.maxContacts !== undefined ? Math.min(10_000, Math.max(1, Number(body.maxContacts))) : existing.maxContacts,
        delayMinSec: delayMin,
        delayMaxSec: delayMax,
        startTime: body.startTime !== undefined ? (body.startTime || null) : existing.startTime,
        breakWindows: (body.breakWindows ?? existing.breakWindows) as Prisma.InputJsonValue,
        endTime: body.endTime !== undefined ? (body.endTime || null) : existing.endTime,
        requireManualFriendConfirm:
          body.requireManualFriendConfirm !== undefined ? body.requireManualFriendConfirm : existing.requireManualFriendConfirm,
        allowAutoFriendApi:
          body.allowAutoFriendApi !== undefined ? body.allowAutoFriendApi : existing.allowAutoFriendApi,
      },
    });
    return {
      campaign: {
        ...updated,
        imageAttachments: serializeSavedImages(updated.imageAttachments),
      },
    };
  });

  app.delete<{ Params: { id: string } }>(`${BASE}/campaigns/:id`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloInteractionCampaign.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    if (existing.state === 'running') {
      return reply.status(400).send({ error: 'Không thể xóa chiến dịch đang chạy' });
    }
    await prisma.zaloInteractionCampaign.delete({ where: { id: existing.id } });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/campaigns/:id/preflight`, async (request, reply) => {
    const res = await runCampaignPreflight(request.user!.orgId, request.params.id);
    if (!res) return reply.status(404).send({ error: 'campaign_not_found' });
    return res;
  });

  app.post<{ Params: { id: string } }>(`${BASE}/campaigns/:id/start`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloInteractionCampaign.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    const pre = await runCampaignPreflight(orgId, existing.id);
    if (pre && !pre.ready) {
      return reply.status(400).send({ error: pre.issues.join(' · '), preflight: pre });
    }
    const updated = await prisma.zaloInteractionCampaign.update({
      where: { id: existing.id },
      data: {
        state: 'running',
        cursorIndex: existing.state === 'completed' || existing.state === 'stopped' ? 0 : existing.cursorIndex,
        ...(existing.state === 'completed' || existing.state === 'stopped'
          ? {
              processedCount: 0,
              successCount: 0,
              failedCount: 0,
              skippedCount: 0,
              manualRequiredCount: 0,
              notConsentedCount: 0,
              optOutCount: 0,
              finishedAt: null,
            }
          : {}),
        lastError: null,
      },
    });
    await enqueueInteractionCampaign(existing.id);
    return { campaign: updated };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/campaigns/:id/pause`, async (request, reply) => {
    const existing = await prisma.zaloInteractionCampaign.findFirst({
      where: { id: request.params.id, orgId: request.user!.orgId },
    });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    const updated = await prisma.zaloInteractionCampaign.update({
      where: { id: existing.id },
      data: { state: 'paused', pausedAt: new Date() },
    });
    return { campaign: updated };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/campaigns/:id/resume`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const existing = await prisma.zaloInteractionCampaign.findFirst({ where: { id: request.params.id, orgId } });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    const pre = await runCampaignPreflight(orgId, existing.id);
    if (pre && !pre.ready) {
      return reply.status(400).send({ error: pre.issues.join(' · '), preflight: pre });
    }
    const updated = await prisma.zaloInteractionCampaign.update({
      where: { id: existing.id },
      data: { state: 'running', pausedAt: null, lastError: null },
    });
    await enqueueInteractionCampaign(existing.id);
    return { campaign: updated };
  });

  app.post<{ Params: { id: string } }>(`${BASE}/campaigns/:id/stop`, async (request, reply) => {
    const existing = await prisma.zaloInteractionCampaign.findFirst({
      where: { id: request.params.id, orgId: request.user!.orgId },
    });
    if (!existing) return reply.status(404).send({ error: 'campaign_not_found' });
    const updated = await prisma.zaloInteractionCampaign.update({
      where: { id: existing.id },
      data: { state: 'stopped', finishedAt: new Date() },
    });
    return { campaign: updated };
  });

  // ── 5. Nhật ký tương tác & Xuất Excel ────────────────────────────────────
  app.get<{
    Querystring: {
      campaignId?: string;
      accountId?: string;
      status?: string;
      actionType?: string;
      sourceGroupId?: string;
      q?: string;
      dateFrom?: string;
      dateTo?: string;
      page?: string;
      limit?: string;
    };
  }>(`${BASE}/logs`, async (request) => {
    const orgId = request.user!.orgId;
    const page = Math.max(1, parseInt(request.query.page ?? '1', 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(request.query.limit ?? '25', 10) || 25));
    const where = buildLogWhere(orgId, request.query);

    const [items, total] = await Promise.all([
      prisma.zaloInteractionLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { campaign: { select: { name: true } } },
      }),
      prisma.zaloInteractionLog.count({ where }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        campaignName: item.campaign?.name ?? null,
      })),
      total,
      page,
      limit,
    };
  });

  app.get<{ Querystring: Record<string, string> }>(`${BASE}/logs/export.xlsx`, async (request, reply) => {
    const orgId = request.user!.orgId;
    const where = buildLogWhere(orgId, request.query);
    const rows = await prisma.zaloInteractionLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 30_000,
      include: { campaign: { select: { name: true } } },
    });

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('NhatKyTuongTac');
    ws.columns = [
      { header: 'ID chiến dịch', key: 'campaignId', width: 20 },
      { header: 'Chiến dịch', key: 'campaignName', width: 24 },
      { header: 'Thời gian', key: 'createdAt', width: 22 },
      { header: 'Tài khoản thực hiện', key: 'accountName', width: 24 },
      { header: 'UID người nhận', key: 'recipientUid', width: 24 },
      { header: 'Tên người nhận', key: 'recipientName', width: 24 },
      { header: 'Nhóm nguồn', key: 'sourceGroupName', width: 26 },
      { header: 'Loại thao tác', key: 'actionType', width: 16 },
      { header: 'Trạng thái trước', key: 'statusBefore', width: 16 },
      { header: 'Trạng thái sau', key: 'statusAfter', width: 16 },
      { header: 'Trạng thái', key: 'status', width: 18 },
      { header: 'Kết quả thực tế', key: 'actualResult', width: 32 },
      { header: 'Mã lỗi', key: 'errorCode', width: 16 },
      { header: 'Nội dung lỗi', key: 'errorMessage', width: 32 },
      { header: 'Thời gian xử lý (ms)', key: 'durationMs', width: 18 },
    ];
    for (const r of rows) {
      ws.addRow({
        campaignId: r.campaignId || '',
        campaignName: r.campaign?.name || '',
        createdAt: r.createdAt.toISOString(),
        accountName: r.accountName || r.zaloAccountId || '',
        recipientUid: r.recipientUid,
        recipientName: r.recipientName || '',
        sourceGroupName: r.sourceGroupName || r.sourceGroupId || '',
        actionType: r.actionType,
        statusBefore: r.statusBefore || '',
        statusAfter: r.statusAfter || '',
        status: r.status,
        actualResult: r.actualResult || '',
        errorCode: r.errorCode || '',
        errorMessage: r.errorMessage || '',
        durationMs: r.durationMs,
      });
    }

    const buf = await wb.xlsx.writeBuffer();
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="zalo-interaction-logs.xlsx"')
      .send(Buffer.from(buf));
  });

  // ── 6. Dashboard Thống kê (12 chỉ số + 5 nhóm phân tích + crawl stats) ─
  app.get(`${BASE}/stats`, async (request) => {
    const orgId = request.user!.orgId;
    const ownUids = await getOwnZaloAccountUids(orgId);
    const profileScope: Prisma.ZaloMemberProfileWhereInput = ownUids.length
      ? { orgId, zaloUid: { notIn: ownUids } }
      : { orgId };
    const membershipScope: Prisma.ZaloMemberGroupMembershipWhereInput = ownUids.length
      ? { orgId, zaloUid: { notIn: ownUids } }
      : { orgId };

    const [
      totalCrawledMemberships,
      uniqueMembers,
      uninteracted,
      interacted,
      notFriend,
      friend,
      notMessaged,
      messaged,
      pendingLogs,
      successLogs,
      failedLogs,
      skippedLogs,
      allLogs,
      sourceGroups,
      campaigns,
      crawlStats,
    ] = await Promise.all([
      prisma.zaloMemberGroupMembership.count({ where: membershipScope }),
      prisma.zaloMemberProfile.count({ where: profileScope }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, interactionCount: 0 } }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, interactionCount: { gt: 0 } } }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, friendStatus: 'not_friend' } }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, friendStatus: 'friend' } }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, messageStatus: 'not_sent' } }),
      prisma.zaloMemberProfile.count({ where: { ...profileScope, messageStatus: 'sent' } }),
      prisma.zaloInteractionLog.count({
        where: { orgId, status: { in: ['PENDING', 'PROCESSING', 'MANUAL_REQUIRED'] } },
      }),
      prisma.zaloInteractionLog.count({ where: { orgId, status: 'SUCCESS' } }),
      prisma.zaloInteractionLog.count({ where: { orgId, status: 'FAILED' } }),
      prisma.zaloInteractionLog.count({
        where: { orgId, status: { in: ['SKIPPED', 'NOT_CONSENTED', 'OPT_OUT'] } },
      }),
      prisma.zaloInteractionLog.findMany({
        where: { orgId },
        orderBy: { createdAt: 'desc' },
        take: 5000,
        select: {
          createdAt: true,
          sourceGroupId: true,
          sourceGroupName: true,
          zaloAccountId: true,
          accountName: true,
          campaignId: true,
          actionType: true,
          status: true,
        },
      }),
      prisma.zaloSourceGroup.findMany({
        where: { orgId },
        select: { groupId: true, name: true, totalMembers: true, _count: { select: { memberships: true } } },
      }),
      prisma.zaloInteractionCampaign.findMany({
        where: { orgId },
        select: { id: true, name: true },
      }),
      prisma.zaloCrawlStat.findMany({
        where: { orgId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    const campaignNameMap = new Map(campaigns.map((c) => [c.id, c.name]));

    const addBucket = (
      map: Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>,
      key: string,
      label: string,
      status: string,
    ) => {
      const b = map.get(key) ?? { key, label, total: 0, success: 0, failed: 0, skipped: 0 };
      b.total += 1;
      if (status === 'SUCCESS') b.success += 1;
      else if (status === 'FAILED') b.failed += 1;
      else if (['SKIPPED', 'NOT_CONSENTED', 'OPT_OUT'].includes(status)) b.skipped += 1;
      map.set(key, b);
    };

    const byDayMap = new Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>();
    const byGroupMap = new Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>();
    const byAccountMap = new Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>();
    const byCampaignMap = new Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>();
    const byActionMap = new Map<string, { key: string; label: string; total: number; success: number; failed: number; skipped: number }>();

    for (const log of allLogs) {
      const dayKey = new Date(log.createdAt.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
      addBucket(byDayMap, dayKey, dayKey, log.status);

      const gKey = log.sourceGroupId || '__none__';
      addBucket(byGroupMap, gKey, log.sourceGroupName || log.sourceGroupId || 'Chưa rõ nhóm', log.status);

      const aKey = log.zaloAccountId || '__none__';
      addBucket(byAccountMap, aKey, log.accountName || log.zaloAccountId || 'Thủ công', log.status);

      const cKey = log.campaignId || '__manual__';
      addBucket(byCampaignMap, cKey, (log.campaignId && campaignNameMap.get(log.campaignId)) || 'Thao tác lẻ', log.status);

      const actLabel = log.actionType === 'message' ? 'Nhắn tin' : 'Kết bạn';
      addBucket(byActionMap, log.actionType, actLabel, log.status);
    }

    return {
      kpis: {
        totalCrawledMemberships,
        uniqueMembers,
        uninteracted,
        interacted,
        notFriend,
        friend,
        notMessaged,
        messaged,
        pending: pendingLogs,
        success: successLogs,
        failed: failedLogs,
        skipped: skippedLogs,
      },
      breakdowns: {
        byDay: [...byDayMap.values()].sort((a, b) => b.key.localeCompare(a.key)),
        byGroup: [...byGroupMap.values()].sort((a, b) => b.total - a.total),
        byAccount: [...byAccountMap.values()].sort((a, b) => b.total - a.total),
        byCampaign: [...byCampaignMap.values()].sort((a, b) => b.total - a.total),
        byActionType: [...byActionMap.values()],
      },
      sourceGroups: sourceGroups.map((g) => ({
        groupId: g.groupId,
        name: g.name || g.groupId,
        totalMembers: g.totalMembers,
        crawledMembers: g._count.memberships,
      })),
      crawlStats,
    };
  });

  // ── 7. Sao lưu & Khôi phục dữ liệu tương tác ────────────────────────────
  app.get(`${BASE}/backups`, async (request) => {
    const items = await listBackups(request.user!.orgId);
    return { backups: items };
  });

  app.post(`${BASE}/backup`, async (request) => {
    const res = await createBackupSnapshot(request.user!.orgId, 'manual');
    return { backup: { filename: res.filename, createdAt: res.createdAt, counts: res.counts } };
  });

  app.post<{ Body: { filename: string } }>(`${BASE}/restore`, async (request, reply) => {
    const filename = request.body?.filename;
    if (!filename) return reply.status(400).send({ error: 'filename_required' });
    try {
      return await restoreBackupSnapshot(request.user!.orgId, filename);
    } catch (err) {
      return reply.status(400).send({ error: sanitizeErrorText(err) });
    }
  });
}
