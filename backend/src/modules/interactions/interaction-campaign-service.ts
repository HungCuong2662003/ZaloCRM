// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Prisma } from '@prisma/client';
import { prisma } from '../../shared/database/prisma-client.js';
import { zaloOps } from '../../shared/zalo-operations.js';
import { logger } from '../../shared/utils/logger.js';
import {
  isWithinScheduleWindow,
  sanitizeErrorText,
  type BreakWindow,
} from './interaction-sanitize.js';
import { getOwnZaloAccountUids } from './member-dedupe-service.js';
import {
  normalizeSavedImages,
  withSavedImagePaths,
  type SavedImageAttachment,
} from '../../shared/storage/saved-image-attachments.js';

export type InteractionStatusCode =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCESS'
  | 'FAILED'
  | 'SKIPPED'
  | 'MANUAL_REQUIRED'
  | 'NOT_CONSENTED'
  | 'OPT_OUT';

export interface MemberFilterQuery {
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
}

export interface CampaignConfigInput {
  name: string;
  actionType: 'message' | 'friend_request' | 'both';
  sourceGroupIds?: string[];
  accountIds?: string[];
  targetFilters?: MemberFilterQuery;
  messageTemplate?: string;
  imageAttachments?: SavedImageAttachment[];
  maxContacts?: number;
  delayMinSec?: number;
  delayMaxSec?: number;
  startTime?: string | null;
  breakWindows?: BreakWindow[];
  endTime?: string | null;
  requireManualFriendConfirm?: boolean;
  allowAutoFriendApi?: boolean;
}

export interface ZaloDispatchResult {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  detail?: string;
}

export interface ZaloActionAdapter {
  sendMessage: (accountId: string, recipientUid: string, message: string, imagePaths?: string[]) => Promise<ZaloDispatchResult>;
  sendFriendRequest: (accountId: string, recipientUid: string, message: string) => Promise<ZaloDispatchResult>;
}

export const defaultZaloActionAdapter: ZaloActionAdapter = {
  async sendMessage(accountId, recipientUid, message, imagePaths = []) {
    const res = imagePaths.length
      ? await zaloOps.sendImage(accountId, recipientUid, 0, imagePaths, null, message)
      : await zaloOps.sendMessage(accountId, recipientUid, 0, { msg: message });
    if (!res) {
      return { ok: false, errorCode: 'NO_CONFIRMATION', errorMessage: 'Zalo API không trả về xác nhận gửi tin' };
    }
    return {
      ok: true,
      detail: imagePaths.length
        ? `Đã gửi tin kèm ${imagePaths.length} ảnh qua API Zalo được cấp phép`
        : 'Đã gửi tin qua API Zalo được cấp phép',
    };
  },
  async sendFriendRequest(accountId, recipientUid, message) {
    await zaloOps.sendFriendRequest(accountId, recipientUid, message);
    return { ok: true, detail: 'Đã gửi lời mời kết bạn qua API Zalo' };
  },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function parseDateBoundary(value?: string, endOfDay = false): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+07:00`)
    : new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function buildMemberWhere(
  orgId: string,
  query: MemberFilterQuery = {},
  extraSourceGroupIds?: string[],
  excludeUids?: string[],
): Prisma.ZaloMemberProfileWhereInput {
  const andConditions: Prisma.ZaloMemberProfileWhereInput[] = [{ orgId }];
  if (excludeUids?.length) {
    andConditions.push({ zaloUid: { notIn: excludeUids } });
  }

  const q = String(query.q ?? '').trim();
  if (q) {
    andConditions.push({
      OR: [
        { zaloUid: { contains: q, mode: 'insensitive' } },
        { displayName: { contains: q, mode: 'insensitive' } },
        { zaloName: { contains: q, mode: 'insensitive' } },
        { phone: { contains: q, mode: 'insensitive' } },
        { note: { contains: q, mode: 'insensitive' } },
      ],
    });
  }

  switch (query.preset) {
    case 'unprocessed':
      andConditions.push({ interactionCount: 0 });
      break;
    case 'not_friend':
      andConditions.push({ friendStatus: 'not_friend' });
      break;
    case 'friend':
      andConditions.push({ friendStatus: 'friend' });
      break;
    case 'not_messaged':
      andConditions.push({ messageStatus: 'not_sent' });
      break;
    case 'messaged':
      andConditions.push({ messageStatus: 'sent' });
      break;
    case 'pending':
      andConditions.push({
        OR: [
          { friendStatus: 'pending' },
          { messageStatus: 'pending' },
          { lastResult: { in: ['PENDING', 'PROCESSING', 'MANUAL_REQUIRED'] } },
        ],
      });
      break;
    case 'failed':
      andConditions.push({
        OR: [
          { friendStatus: 'failed' },
          { messageStatus: 'failed' },
          { lastResult: 'FAILED' },
        ],
      });
      break;
    case 'not_consented':
      andConditions.push({ consentStatus: 'not_consented' });
      break;
    case 'opt_out':
      andConditions.push({ consentStatus: 'opt_out' });
      break;
    case 'interacted':
      andConditions.push({ interactionCount: { gt: 0 } });
      break;
    case 'skipped':
      andConditions.push({ lastResult: { in: ['SKIPPED', 'NOT_CONSENTED', 'OPT_OUT'] } });
      break;
    case 'success':
      andConditions.push({ lastResult: 'SUCCESS' });
      break;
    default:
      break;
  }

  if (query.consentStatus) andConditions.push({ consentStatus: query.consentStatus });
  if (query.friendStatus) andConditions.push({ friendStatus: query.friendStatus });
  if (query.messageStatus) andConditions.push({ messageStatus: query.messageStatus });
  if (query.lastResult) andConditions.push({ lastResult: query.lastResult });

  const groupIdsFilter: string[] = [];
  if (query.sourceGroupId) groupIdsFilter.push(query.sourceGroupId);
  if (Array.isArray(extraSourceGroupIds)) {
    for (const g of extraSourceGroupIds) {
      if (g && !groupIdsFilter.includes(g)) groupIdsFilter.push(g);
    }
  }
  if (groupIdsFilter.length === 1) {
    andConditions.push({ memberships: { some: { groupId: groupIdsFilter[0] } } });
  } else if (groupIdsFilter.length > 1) {
    andConditions.push({ memberships: { some: { groupId: { in: groupIdsFilter } } } });
  }

  if (query.accountId) {
    andConditions.push({
      OR: [
        { lastInteractedAccountId: query.accountId },
        { friendAccountId: query.accountId },
        { messageAccountId: query.accountId },
      ],
    });
  }

  const fromDate = parseDateBoundary(query.dateFrom, false);
  const toDate = parseDateBoundary(query.dateTo, true);
  if (fromDate || toDate) {
    const range: Prisma.DateTimeFilter = {};
    if (fromDate) range.gte = fromDate;
    if (toDate) range.lte = toDate;
    andConditions.push({
      OR: [
        { lastInteractedAt: range },
        { lastCrawledAt: range },
      ],
    });
  }

  return andConditions.length === 1 ? andConditions[0] : { AND: andConditions };
}

function renderTemplate(template: string, member: { displayName?: string | null; zaloName?: string | null; zaloUid: string }): string {
  const name = member.displayName || member.zaloName || member.zaloUid;
  return (template || '')
    .replace(/\{\{\s*name\s*\}\}/gi, name)
    .replace(/\{\{\s*uid\s*\}\}/gi, member.zaloUid)
    .trim();
}

async function resolveSelectedAccounts(orgId: string, accountIds: string[]) {
  if (!accountIds.length) return [];
  return prisma.zaloAccount.findMany({
    where: { orgId, archivedAt: null, id: { in: accountIds } },
    select: { id: true, displayName: true, zaloUid: true, status: true },
    orderBy: { createdAt: 'asc' },
  });
}

async function isAlreadyInteractedOrgWide(
  orgId: string,
  profile: { zaloUid: string; messageStatus: string; friendStatus: string },
  stepAction: 'message' | 'friend_request',
): Promise<{ duplicated: boolean; reason?: string }> {
  if (stepAction === 'message' && profile.messageStatus === 'sent') {
    return { duplicated: true, reason: 'Thành viên đã được nhắn tin trước đó (trạng thái chung toàn hệ thống)' };
  }
  if (stepAction === 'friend_request' && (profile.friendStatus === 'friend' || profile.friendStatus === 'pending')) {
    return {
      duplicated: true,
      reason: profile.friendStatus === 'friend'
        ? 'Thành viên đã là bạn bè'
        : 'Thành viên đang chờ xác nhận kết bạn',
    };
  }

  const prevSuccess = await prisma.zaloInteractionLog.findFirst({
    where: {
      orgId,
      recipientUid: profile.zaloUid,
      actionType: stepAction,
      status: 'SUCCESS',
    },
    select: { accountName: true, zaloAccountId: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
  });
  if (prevSuccess) {
    const who = prevSuccess.accountName || prevSuccess.zaloAccountId || 'tài khoản khác';
    return {
      duplicated: true,
      reason: `Chống trùng đa tài khoản: đã ${stepAction === 'message' ? 'nhắn tin' : 'gửi kết bạn'} qua ${who}`,
    };
  }

  return { duplicated: false };
}

export async function previewCampaignTargets(
  orgId: string,
  config: CampaignConfigInput,
) {
  const sourceGroupIds = Array.isArray(config.sourceGroupIds) ? config.sourceGroupIds.filter(Boolean) : [];
  const accountIds = Array.isArray(config.accountIds) ? config.accountIds.filter(Boolean) : [];
  const maxContacts = Math.min(10_000, Math.max(1, Number(config.maxContacts ?? 50)));

  const ownUids = await getOwnZaloAccountUids(orgId);
  const where = buildMemberWhere(orgId, config.targetFilters ?? {}, sourceGroupIds, ownUids);
  const candidates = await prisma.zaloMemberProfile.findMany({
    where,
    take: maxContacts,
    orderBy: { lastCrawledAt: 'desc' },
    include: {
      memberships: {
        include: { sourceGroup: { select: { groupId: true, name: true } } },
        take: 3,
      },
    },
  });

  const exclusionRows = await prisma.zaloExclusionEntry.findMany({
    where: { orgId, zaloUid: { in: candidates.map((c) => c.zaloUid) } },
    select: { zaloUid: true },
  });
  const exclusionSet = new Set(exclusionRows.map((e) => e.zaloUid));

  const accounts = await resolveSelectedAccounts(orgId, accountIds);
  const connectedAccounts = accounts.filter((a) => a.status === 'connected');
  const schedule = isWithinScheduleWindow(new Date(), config.startTime, config.endTime, config.breakWindows);

  let eligibleCount = 0;
  let notConsentedCount = 0;
  let optOutCount = 0;
  let alreadyInteractedCount = 0;
  let manualRequiredCount = 0;

  const sampleEligible: Array<{ id: string; zaloUid: string; name: string; sourceGroups: string[] }> = [];

  for (const member of candidates) {
    if (exclusionSet.has(member.zaloUid) || member.consentStatus === 'opt_out') {
      optOutCount += 1;
      continue;
    }
    if (member.consentStatus !== 'consented') {
      notConsentedCount += 1;
      continue;
    }

    const actions: Array<'message' | 'friend_request'> =
      config.actionType === 'both'
        ? ['friend_request', 'message']
        : [config.actionType];

    let anyEligibleForMember = false;
    let blockedByDup = false;
    let needsManual = false;

    for (const stepAction of actions) {
      const dupCheck = await isAlreadyInteractedOrgWide(orgId, member, stepAction);
      if (dupCheck.duplicated) {
        blockedByDup = true;
        continue;
      }
      if (
        stepAction === 'friend_request' &&
        (config.requireManualFriendConfirm !== false || !config.allowAutoFriendApi)
      ) {
        needsManual = true;
        continue;
      }
      anyEligibleForMember = true;
    }

    if (anyEligibleForMember) {
      eligibleCount += 1;
      if (sampleEligible.length < 10) {
        sampleEligible.push({
          id: member.id,
          zaloUid: member.zaloUid,
          name: member.displayName || member.zaloName || member.zaloUid,
          sourceGroups: member.memberships.map((m) => m.sourceGroup?.name || m.groupId),
        });
      }
    } else if (needsManual) {
      manualRequiredCount += 1;
    } else if (blockedByDup) {
      alreadyInteractedCount += 1;
    }
  }

  return {
    totalMatched: candidates.length,
    eligibleCount,
    notConsentedCount,
    optOutCount,
    alreadyInteractedCount,
    manualRequiredCount,
    selectedAccountsCount: accounts.length,
    connectedAccountsCount: connectedAccounts.length,
    disconnectedAccounts: accounts.filter((a) => a.status !== 'connected').map((a) => ({
      id: a.id,
      displayName: a.displayName || a.zaloUid || a.id,
      status: a.status,
    })),
    withinScheduleWindow: schedule.allowed,
    scheduleReason: schedule.reason ?? null,
    sampleEligible,
  };
}

export async function executeCampaignRun(
  campaignId: string,
  adapter: ZaloActionAdapter = defaultZaloActionAdapter,
  options: { skipDelays?: boolean } = {},
) {
  const campaign = await prisma.zaloInteractionCampaign.findUnique({ where: { id: campaignId } });
  if (!campaign || campaign.state === 'paused' || campaign.state === 'stopped') {
    return campaign;
  }

  const orgId = campaign.orgId;
  const sourceGroupIds = Array.isArray(campaign.sourceGroupIds)
    ? (campaign.sourceGroupIds as unknown[]).map(String).filter(Boolean)
    : [];
  const accountIds = Array.isArray(campaign.accountIds)
    ? (campaign.accountIds as unknown[]).map(String).filter(Boolean)
    : [];

  const accounts = await resolveSelectedAccounts(orgId, accountIds);
  const connectedAccounts = accounts.filter((a) => a.status === 'connected');
  if (!connectedAccounts.length) {
    return prisma.zaloInteractionCampaign.update({
      where: { id: campaignId },
      data: {
        state: 'failed',
        lastError: 'Không có tài khoản Zalo được cấp quyền nào đang kết nối (connected)',
        finishedAt: new Date(),
      },
    });
  }

  const schedule = isWithinScheduleWindow(
    new Date(),
    campaign.startTime,
    campaign.endTime,
    campaign.breakWindows as unknown as BreakWindow[],
  );
  if (!schedule.allowed) {
    return prisma.zaloInteractionCampaign.update({
      where: { id: campaignId },
      data: {
        state: 'paused',
        pausedAt: new Date(),
        lastError: schedule.reason ?? 'Ngoài khung giờ cấu hình',
      },
    });
  }

  const ownUids = await getOwnZaloAccountUids(orgId);
  const where = buildMemberWhere(orgId, (campaign.targetFilters as MemberFilterQuery) ?? {}, sourceGroupIds, ownUids);
  const targets = await prisma.zaloMemberProfile.findMany({
    where,
    take: Math.min(10_000, Math.max(1, campaign.maxContacts)),
    orderBy: [{ firstCrawledAt: 'asc' }, { zaloUid: 'asc' }],
    include: {
      memberships: {
        include: { sourceGroup: { select: { groupId: true, name: true } } },
        take: 1,
      },
    },
  });

  await prisma.zaloInteractionCampaign.update({
    where: { id: campaignId },
    data: {
      state: 'running',
      totalTargets: targets.length,
      startedAt: campaign.startedAt ?? new Date(),
      lastError: null,
    },
  });

  let rrIndex = campaign.cursorIndex % connectedAccounts.length;
  const campaignImages = normalizeSavedImages(campaign.imageAttachments);

  return withSavedImagePaths(orgId, campaignImages, async (resolvedImagePaths) => {
  for (let idx = campaign.cursorIndex; idx < targets.length; idx += 1) {
    // Re-read state trước mỗi mục tiêu để hỗ trợ Pause / Stop tức thì & kiểm tra khung giờ
    const latest = await prisma.zaloInteractionCampaign.findUnique({
      where: { id: campaignId },
      select: { state: true, startTime: true, endTime: true, breakWindows: true },
    });
    if (!latest || latest.state === 'paused' || latest.state === 'stopped') {
      return prisma.zaloInteractionCampaign.findUnique({ where: { id: campaignId } });
    }
    const sched = isWithinScheduleWindow(
      new Date(),
      latest.startTime,
      latest.endTime,
      latest.breakWindows as unknown as BreakWindow[],
    );
    if (!sched.allowed) {
      return prisma.zaloInteractionCampaign.update({
        where: { id: campaignId },
        data: {
          state: 'paused',
          pausedAt: new Date(),
          lastError: sched.reason ?? 'Đã vào khung giờ nghỉ / hết giờ chạy',
        },
      });
    }

    const member = targets[idx];
    const sourceMembership = member.memberships[0];
    const sourceGroupId = sourceMembership?.groupId ?? null;
    const sourceGroupName = sourceMembership?.sourceGroup?.name ?? sourceGroupId;
    const memberName = member.displayName || member.zaloName || member.zaloUid;

    const actions: Array<'message' | 'friend_request'> =
      campaign.actionType === 'both'
        ? ['friend_request', 'message']
        : [campaign.actionType === 'friend_request' ? 'friend_request' : 'message'];

    const account = connectedAccounts[rrIndex % connectedAccounts.length];
    rrIndex += 1;

    // 0. Guard an toàn: kiểm tra lại tài khoản nội bộ đang đăng nhập mới nhất (kể cả nick vừa đăng nhập trong lúc chạy)
    const latestOwnUids = new Set(await getOwnZaloAccountUids(orgId));
    if (latestOwnUids.has(member.zaloUid)) {
      await prisma.zaloInteractionLog.create({
        data: {
          orgId,
          campaignId,
          memberProfileId: member.id,
          zaloAccountId: account.id,
          accountName: account.displayName || account.zaloUid || account.id,
          recipientUid: member.zaloUid,
          recipientName: memberName,
          sourceGroupId,
          sourceGroupName,
          actionType: actions[0],
          statusBefore: member.consentStatus,
          statusAfter: member.consentStatus,
          status: 'SKIPPED',
          actualResult: 'Tài khoản Zalo nội bộ của hệ thống',
          durationMs: 0,
        },
      });
      await prisma.zaloInteractionCampaign.update({
        where: { id: campaignId },
        data: {
          processedCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    // 1. Check danh sách từ chối / opt-out
    const excluded = await prisma.zaloExclusionEntry.findUnique({
      where: { orgId_zaloUid: { orgId, zaloUid: member.zaloUid } },
      select: { id: true, reason: true },
    });
    if (excluded || member.consentStatus === 'opt_out') {
      await prisma.zaloInteractionLog.create({
        data: {
          orgId,
          campaignId,
          memberProfileId: member.id,
          zaloAccountId: account.id,
          accountName: account.displayName || account.zaloUid || account.id,
          recipientUid: member.zaloUid,
          recipientName: memberName,
          sourceGroupId,
          sourceGroupName,
          actionType: actions[0],
          statusBefore: member.consentStatus,
          statusAfter: 'opt_out',
          status: 'OPT_OUT',
          actualResult: excluded?.reason || 'Người dùng thuộc danh sách từ chối nhận liên hệ',
          durationMs: 0,
        },
      });
      await prisma.zaloMemberProfile.update({
        where: { id: member.id },
        data: { lastResult: 'OPT_OUT' },
      });
      await prisma.zaloInteractionCampaign.update({
        where: { id: campaignId },
        data: {
          processedCount: { increment: 1 },
          optOutCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    // 2. Check đồng ý nhận liên hệ
    if (member.consentStatus !== 'consented') {
      await prisma.zaloInteractionLog.create({
        data: {
          orgId,
          campaignId,
          memberProfileId: member.id,
          zaloAccountId: account.id,
          accountName: account.displayName || account.zaloUid || account.id,
          recipientUid: member.zaloUid,
          recipientName: memberName,
          sourceGroupId,
          sourceGroupName,
          actionType: actions[0],
          statusBefore: member.consentStatus,
          statusAfter: member.consentStatus,
          status: 'NOT_CONSENTED',
          actualResult: 'Thành viên chưa đồng ý nhận liên hệ',
          durationMs: 0,
        },
      });
      await prisma.zaloMemberProfile.update({
        where: { id: member.id },
        data: { lastResult: 'NOT_CONSENTED' },
      });
      await prisma.zaloInteractionCampaign.update({
        where: { id: campaignId },
        data: {
          processedCount: { increment: 1 },
          notConsentedCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    // 3. Thực thi từng thao tác độc lập (kết bạn & nhắn tin độc lập)
    let memberSuccessDelta = 0;
    let memberFailDelta = 0;
    let memberSkipDelta = 0;
    let memberManualDelta = 0;

    for (const stepAction of actions) {
      const startedMs = Date.now();
      const statusBefore = stepAction === 'message' ? member.messageStatus : member.friendStatus;

      // Chống trùng dùng chung giữa tất cả tài khoản
      const dupCheck = await isAlreadyInteractedOrgWide(orgId, member, stepAction);
      if (dupCheck.duplicated) {
        await prisma.zaloInteractionLog.create({
          data: {
            orgId,
            campaignId,
            memberProfileId: member.id,
            zaloAccountId: account.id,
            accountName: account.displayName || account.zaloUid || account.id,
            recipientUid: member.zaloUid,
            recipientName: memberName,
            sourceGroupId,
            sourceGroupName,
            actionType: stepAction,
            statusBefore,
            statusAfter: statusBefore,
            status: 'SKIPPED',
            actualResult: dupCheck.reason,
            durationMs: Date.now() - startedMs,
          },
        });
        memberSkipDelta += 1;
        await prisma.zaloMemberProfile.update({
          where: { id: member.id },
          data: { lastResult: 'SKIPPED' },
        });
        continue;
      }

      // Kết bạn cần xác nhận thủ công nếu chưa bật API chính thức/xác nhận
      if (
        stepAction === 'friend_request' &&
        (campaign.requireManualFriendConfirm || !campaign.allowAutoFriendApi)
      ) {
        await prisma.zaloInteractionLog.create({
          data: {
            orgId,
            campaignId,
            memberProfileId: member.id,
            zaloAccountId: account.id,
            accountName: account.displayName || account.zaloUid || account.id,
            recipientUid: member.zaloUid,
            recipientName: memberName,
            sourceGroupId,
            sourceGroupName,
            actionType: 'friend_request',
            statusBefore,
            statusAfter: 'manual_required',
            status: 'MANUAL_REQUIRED',
            actualResult: 'Cần người dùng xác nhận thao tác kết bạn',
            durationMs: Date.now() - startedMs,
          },
        });
        await prisma.zaloMemberProfile.update({
          where: { id: member.id },
          data: {
            friendStatus: 'manual_required',
            lastResult: 'MANUAL_REQUIRED',
          },
        });
        memberManualDelta += 1;
        continue;
      }

      // Tạo bản ghi PROCESSING trước (KHÔNG ghi nhận thành công nếu chưa có kết quả xác nhận)
      const logEntry = await prisma.zaloInteractionLog.create({
        data: {
          orgId,
          campaignId,
          memberProfileId: member.id,
          zaloAccountId: account.id,
          accountName: account.displayName || account.zaloUid || account.id,
          recipientUid: member.zaloUid,
          recipientName: memberName,
          sourceGroupId,
          sourceGroupName,
          actionType: stepAction,
          statusBefore,
          statusAfter: 'pending',
          status: 'PROCESSING',
          actualResult: 'Đang gửi yêu cầu tới API Zalo...',
          durationMs: 0,
        },
      });

      const content = renderTemplate(campaign.messageTemplate, member);
      let dispatch: ZaloDispatchResult;
      try {
        if (stepAction === 'message') {
          if (!content && !resolvedImagePaths.length) {
            dispatch = { ok: false, errorCode: 'EMPTY_MESSAGE', errorMessage: 'Nội dung tin nhắn và ảnh đang trống' };
          } else {
            dispatch = await adapter.sendMessage(account.id, member.zaloUid, content, resolvedImagePaths);
          }
        } else {
          dispatch = await adapter.sendFriendRequest(account.id, member.zaloUid, content || 'Xin chào, kết bạn nhé!');
        }
      } catch (err: any) {
        dispatch = {
          ok: false,
          errorCode: String(err?.code || err?.statusCode || 'ZALO_API_ERROR'),
          errorMessage: sanitizeErrorText(err),
        };
      }

      const durationMs = Date.now() - startedMs;
      const nowAt = new Date();

      if (dispatch.ok) {
        const nextStatus = stepAction === 'message' ? 'sent' : 'pending';
        await prisma.zaloInteractionLog.update({
          where: { id: logEntry.id },
          data: {
            status: 'SUCCESS',
            statusAfter: nextStatus,
            actualResult: dispatch.detail || 'Thành công',
            errorCode: null,
            errorMessage: null,
            durationMs,
          },
        });
        await prisma.zaloMemberProfile.update({
          where: { id: member.id },
          data: {
            ...(stepAction === 'message'
              ? {
                  messageStatus: 'sent',
                  messageLastAt: nowAt,
                  messageAccountId: account.id,
                }
              : {
                  friendStatus: 'pending',
                  friendLastAt: nowAt,
                  friendAccountId: account.id,
                }),
            lastInteractedAccountId: account.id,
            lastInteractedAt: nowAt,
            interactionCount: { increment: 1 },
            lastResult: 'SUCCESS',
            lastErrorCode: null,
            lastErrorMessage: null,
          },
        });
        if (stepAction === 'message') member.messageStatus = 'sent';
        else member.friendStatus = 'pending';
        memberSuccessDelta += 1;
      } else {
        const safeErrMsg = sanitizeErrorText(dispatch.errorMessage || 'Thao tác thất bại');
        const safeErrCode = sanitizeErrorText(dispatch.errorCode || 'FAILED', 64);
        await prisma.zaloInteractionLog.update({
          where: { id: logEntry.id },
          data: {
            status: 'FAILED',
            statusAfter: 'failed',
            actualResult: safeErrMsg,
            errorCode: safeErrCode,
            errorMessage: safeErrMsg,
            durationMs,
          },
        });
        await prisma.zaloMemberProfile.update({
          where: { id: member.id },
          data: {
            ...(stepAction === 'message'
              ? {
                  messageStatus: 'failed',
                  messageLastAt: nowAt,
                  messageAccountId: account.id,
                }
              : {
                  friendStatus: 'failed',
                  friendLastAt: nowAt,
                  friendAccountId: account.id,
                }),
            lastInteractedAccountId: account.id,
            lastInteractedAt: nowAt,
            interactionCount: { increment: 1 },
            lastResult: 'FAILED',
            lastErrorCode: safeErrCode,
            lastErrorMessage: safeErrMsg,
          },
        });
        memberFailDelta += 1;
      }
    }

    await prisma.zaloInteractionCampaign.update({
      where: { id: campaignId },
      data: {
        processedCount: { increment: 1 },
        successCount: { increment: memberSuccessDelta > 0 ? 1 : 0 },
        failedCount: { increment: memberSuccessDelta === 0 && memberFailDelta > 0 ? 1 : 0 },
        skippedCount: { increment: memberSuccessDelta === 0 && memberFailDelta === 0 && memberSkipDelta > 0 ? 1 : 0 },
        manualRequiredCount: { increment: memberManualDelta > 0 ? 1 : 0 },
        cursorIndex: idx + 1,
      },
    });

    if (!options.skipDelays && idx + 1 < targets.length) {
      const minMs = Math.max(1000, campaign.delayMinSec * 1000);
      const maxMs = Math.max(minMs, campaign.delayMaxSec * 1000);
      const delay = minMs === maxMs ? minMs : minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
      await sleep(delay);
    }
  }

  return prisma.zaloInteractionCampaign.update({
    where: { id: campaignId },
    data: {
      state: 'completed',
      finishedAt: new Date(),
    },
  });
  });
}

export async function runCampaignPreflight(orgId: string, campaignId: string) {
  const campaign = await prisma.zaloInteractionCampaign.findFirst({
    where: { id: campaignId, orgId },
  });
  if (!campaign) return null;

  const campaignImages = normalizeSavedImages(campaign.imageAttachments);
  const preview = await previewCampaignTargets(orgId, {
    name: campaign.name,
    actionType: campaign.actionType as any,
    sourceGroupIds: Array.isArray(campaign.sourceGroupIds) ? (campaign.sourceGroupIds as string[]) : [],
    accountIds: Array.isArray(campaign.accountIds) ? (campaign.accountIds as string[]) : [],
    targetFilters: (campaign.targetFilters as MemberFilterQuery) ?? {},
    messageTemplate: campaign.messageTemplate,
    imageAttachments: campaignImages,
    maxContacts: campaign.maxContacts,
    delayMinSec: campaign.delayMinSec,
    delayMaxSec: campaign.delayMaxSec,
    startTime: campaign.startTime,
    breakWindows: Array.isArray(campaign.breakWindows) ? (campaign.breakWindows as unknown as BreakWindow[]) : [],
    endTime: campaign.endTime,
    requireManualFriendConfirm: campaign.requireManualFriendConfirm,
    allowAutoFriendApi: campaign.allowAutoFriendApi,
  });

  const issues: string[] = [];
  if (!preview.selectedAccountsCount) issues.push('Chưa chọn tài khoản Zalo thực hiện');
  else if (!preview.connectedAccountsCount) issues.push('Các tài khoản đã chọn đều đang Offline');
  if ((campaign.actionType === 'message' || campaign.actionType === 'both') && !campaign.messageTemplate.trim() && !campaignImages.length) {
    issues.push('Chưa nhập nội dung tin nhắn hoặc chọn ảnh đính kèm');
  }
  if (!preview.withinScheduleWindow && preview.scheduleReason) {
    issues.push(preview.scheduleReason);
  }
  if (preview.eligibleCount === 0 && preview.manualRequiredCount === 0) {
    issues.push('Không có thành viên nào đủ điều kiện (hãy kiểm tra lại trạng thái Đồng ý nhận liên hệ / Bộ lọc)');
  }

  logger.info(`[interactions-preflight] campaign=${campaignId} ready=${issues.length === 0} eligible=${preview.eligibleCount}`);
  return {
    ready: issues.length === 0,
    issues,
    preview,
  };
}
