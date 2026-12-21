// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../shared/database/prisma-client.js';
import { logger } from '../../shared/utils/logger.js';
import { sanitizeErrorText } from '../interactions/interaction-sanitize.js';
import {
  defaultGroupManagerAdapter,
  deriveGroupRole,
  deriveMessagePermission,
  deriveNotificationStatus,
  isRateLimitOrVerificationError,
  type GroupInfoSnapshot,
  type GroupManagerAdapter,
  type MuteResponseSnapshot,
} from './group-manager-types.js';

export interface GroupListFilterQuery {
  q?: string;
  preset?: string;
  messagePermission?: string;
  notificationStatus?: string;
  crawlStatus?: string;
  role?: string;
  membershipStatus?: string;
  notifyConsent?: string;
  accountId?: string;
  accountIds?: string[];
  minMembers?: number | string;
  maxMembers?: number | string;
  viewMode?: 'per_account' | 'unique';
  page?: number | string;
  limit?: number | string;
  sortBy?: string;
  sortDir?: string;
}

export function buildAccountGroupWhere(
  orgId: string,
  query: GroupListFilterQuery = {},
): Prisma.ZaloAccountGroupWhereInput {
  const andConditions: Prisma.ZaloAccountGroupWhereInput[] = [
    { orgId },
    { zaloAccount: { archivedAt: null } },
  ];

  // Mặc định hiển thị nhóm còn tham gia, trừ khi người dùng lọc rõ trạng thái hoặc chọn 'all'
  const mStatus = String(query.membershipStatus ?? 'active').trim();
  if (mStatus && mStatus !== 'all') {
    andConditions.push({ membershipStatus: mStatus });
  }

  const q = String(query.q ?? '').trim();
  if (q) {
    andConditions.push({
      OR: [
        { groupId: { contains: q, mode: 'insensitive' } },
        { sourceGroup: { name: { contains: q, mode: 'insensitive' } } },
      ],
    });
  }

  switch (query.preset) {
    case 'allowed':
      andConditions.push({ messagePermission: 'allowed' });
      break;
    case 'restricted':
      andConditions.push({ messagePermission: 'restricted' });
      break;
    case 'unknown_perm':
      andConditions.push({ messagePermission: 'unknown' });
      break;
    case 'muted':
      andConditions.push({ notificationStatus: 'muted' });
      break;
    case 'unmuted':
      andConditions.push({ notificationStatus: 'enabled' });
      break;
    case 'crawled':
      andConditions.push({ sourceGroup: { lastCrawledAt: { not: null } } });
      break;
    case 'uncrawled':
      andConditions.push({ sourceGroup: { lastCrawledAt: null } });
      break;
    case 'consented':
      andConditions.push({ notifyConsent: 'consented' });
      break;
    default:
      break;
  }

  if (query.messagePermission && query.messagePermission !== 'all') {
    andConditions.push({ messagePermission: String(query.messagePermission) });
  }
  if (query.notificationStatus && query.notificationStatus !== 'all') {
    andConditions.push({ notificationStatus: String(query.notificationStatus) });
  }
  if (query.crawlStatus === 'crawled') {
    andConditions.push({ sourceGroup: { lastCrawledAt: { not: null } } });
  } else if (query.crawlStatus === 'uncrawled') {
    andConditions.push({ sourceGroup: { lastCrawledAt: null } });
  }
  if (query.role && query.role !== 'all') {
    andConditions.push({ role: String(query.role) });
  }
  if (query.notifyConsent && query.notifyConsent !== 'all') {
    andConditions.push({ notifyConsent: String(query.notifyConsent) });
  }

  const acctIds = Array.isArray(query.accountIds) && query.accountIds.length
    ? query.accountIds.map(String).filter(Boolean)
    : query.accountId
      ? [String(query.accountId)]
      : [];
  if (acctIds.length) {
    andConditions.push({ zaloAccountId: { in: acctIds } });
  }

  const minM = query.minMembers !== undefined && query.minMembers !== '' ? Number(query.minMembers) : NaN;
  const maxM = query.maxMembers !== undefined && query.maxMembers !== '' ? Number(query.maxMembers) : NaN;
  if (Number.isFinite(minM) || Number.isFinite(maxM)) {
    const memberRange: Prisma.IntFilter = {};
    if (Number.isFinite(minM) && minM >= 0) memberRange.gte = Math.floor(minM);
    if (Number.isFinite(maxM) && maxM >= 0) memberRange.lte = Math.floor(maxM);
    andConditions.push({ sourceGroup: { totalMembers: memberRange } });
  }

  return andConditions.length === 1 ? andConditions[0] : { AND: andConditions };
}

/**
 * Tái sử dụng dữ liệu nhóm đã có trong `group_scans` / `group_members` / `zalo_source_groups`
 * mà không xóa hay ghi đè dữ liệu hiện tại.
 */
export async function backfillGroupsFromExistingData(orgId: string): Promise<{ linkedCount: number }> {
  const scans = await prisma.groupScan.findMany({
    where: { zaloAccount: { orgId, archivedAt: null } },
    select: { id: true, zaloAccountId: true, groupIds: true, createdAt: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });

  const existingGroups = await prisma.zaloSourceGroup.findMany({
    where: { orgId },
    select: { id: true, groupId: true },
  });
  const sourceByGroupId = new Map(existingGroups.map((g) => [g.groupId, g.id]));

  const membershipHints = await prisma.zaloMemberGroupMembership.findMany({
    where: { orgId, crawledByAccountId: { not: null } },
    select: { groupId: true, sourceGroupId: true, crawledByAccountId: true },
    distinct: ['groupId', 'crawledByAccountId'],
  });

  const pairMap = new Map<string, { zaloAccountId: string; sourceGroupId: string; groupId: string }>();

  for (const hint of membershipHints) {
    if (!hint.crawledByAccountId) continue;
    const key = `${hint.crawledByAccountId}:${hint.groupId}`;
    pairMap.set(key, {
      zaloAccountId: hint.crawledByAccountId,
      sourceGroupId: hint.sourceGroupId,
      groupId: hint.groupId,
    });
  }

  const missingSourceIds: string[] = [];
  for (const scan of scans) {
    const ids = Array.isArray(scan.groupIds) ? (scan.groupIds as unknown[]).map(String).filter(Boolean) : [];
    for (const gid of ids) {
      if (!sourceByGroupId.has(gid) && !missingSourceIds.includes(gid)) {
        missingSourceIds.push(gid);
      }
    }
  }

  for (const gid of missingSourceIds) {
    const created = await prisma.zaloSourceGroup.upsert({
      where: { orgId_groupId: { orgId, groupId: gid } },
      create: { orgId, groupId: gid },
      update: {},
      select: { id: true, groupId: true },
    });
    sourceByGroupId.set(created.groupId, created.id);
  }

  for (const scan of scans) {
    const ids = Array.isArray(scan.groupIds) ? (scan.groupIds as unknown[]).map(String).filter(Boolean) : [];
    for (const gid of ids) {
      const sgId = sourceByGroupId.get(gid);
      if (!sgId) continue;
      const key = `${scan.zaloAccountId}:${gid}`;
      if (!pairMap.has(key)) {
        pairMap.set(key, { zaloAccountId: scan.zaloAccountId, sourceGroupId: sgId, groupId: gid });
      }
    }
  }

  const rows = Array.from(pairMap.values());
  if (!rows.length) return { linkedCount: 0 };

  const res = await prisma.zaloAccountGroup.createMany({
    data: rows.map((r) => ({
      id: randomUUID(),
      orgId,
      zaloAccountId: r.zaloAccountId,
      sourceGroupId: r.sourceGroupId,
      groupId: r.groupId,
      role: 'unknown',
      messagePermission: 'unknown',
      notificationStatus: 'unknown',
      membershipStatus: 'active',
      notifyConsent: 'not_consented',
    })),
    skipDuplicates: true,
  });

  return { linkedCount: res.count };
}

export interface SyncAccountSummary {
  accountId: string;
  accountName: string;
  groupsFound: number;
  syncedCount: number;
  markedLeftCount: number;
  error?: string;
}

export async function syncAccountsGroups(
  orgId: string,
  accountIds?: string[],
  adapter: GroupManagerAdapter = defaultGroupManagerAdapter,
): Promise<{ accounts: SyncAccountSummary[]; totalSynced: number }> {
  const accounts = await prisma.zaloAccount.findMany({
    where: {
      orgId,
      archivedAt: null,
      ...(accountIds?.length ? { id: { in: accountIds } } : {}),
    },
    select: { id: true, zaloUid: true, displayName: true, status: true },
    orderBy: { createdAt: 'asc' },
  });

  const summaries: SyncAccountSummary[] = [];
  let totalSynced = 0;

  for (const account of accounts) {
    const accountName = account.displayName || account.zaloUid || account.id;
    if (account.status !== 'connected') {
      summaries.push({
        accountId: account.id,
        accountName,
        groupsFound: 0,
        syncedCount: 0,
        markedLeftCount: 0,
        error: 'Tài khoản đang ngoại tuyến',
      });
      continue;
    }

    try {
      const rawAll = await adapter.getAllGroups(account.id);
      const verMap = rawAll?.gridVerMap ?? {};
      const infoMap: Record<string, GroupInfoSnapshot> = { ...(rawAll?.gridInfoMap ?? {}) };
      const groupIds = Array.from(
        new Set([
          ...Object.keys(verMap),
          ...Object.keys(infoMap),
        ].map(String).filter(Boolean)),
      );

      // Lấy đầy đủ metadata (avatar, totalMember, adminIds, creatorId, setting.lockSendMsg) bằng getGroupInfo batch 50
      const needInfoIds = groupIds.filter(
        (id) => !infoMap[id]?.setting || (!infoMap[id]?.name && !infoMap[id]?.avt),
      );
      for (let i = 0; i < needInfoIds.length; i += 50) {
        const chunk = needInfoIds.slice(i, i + 50);
        try {
          const batchInfo = await adapter.getGroupInfo(account.id, chunk);
          if (batchInfo?.gridInfoMap) {
            Object.assign(infoMap, batchInfo.gridInfoMap);
          }
        } catch (err) {
          if (isRateLimitOrVerificationError(err)) throw err;
          logger.warn(`[group-sync] getGroupInfo chunk lỗi account=${account.id}: ${sanitizeErrorText(err)}`);
        }
      }

      let muteRes: MuteResponseSnapshot | null = null;
      try {
        muteRes = await adapter.getMute(account.id);
      } catch (err) {
        if (isRateLimitOrVerificationError(err)) throw err;
        logger.warn(`[group-sync] getMute lỗi account=${account.id}: ${sanitizeErrorText(err)}`);
      }

      const now = new Date();
      let syncedCount = 0;

      for (const gid of groupIds) {
        const info = infoMap[gid] ?? ({ groupId: gid } as GroupInfoSnapshot);
        const name = (info.name || '').trim() || null;
        const avatarUrl = (info.fullAvt || info.avt || '').trim() || null;
        const totalMembers = Number(
          info.totalMember ?? info.memberCount ?? (Array.isArray(info.memVerList) ? info.memVerList.length : 0),
        ) || 0;
        const isCommunity = Number(info.type) === 2;
        const lockSendMsg =
          info.setting?.lockSendMsg !== undefined && info.setting?.lockSendMsg !== null
            ? Number(info.setting.lockSendMsg)
            : null;
        const role = deriveGroupRole(account.zaloUid, info);
        const messagePermission = deriveMessagePermission(role, info);
        const notificationStatus = deriveNotificationStatus(gid, muteRes);

        const existingSource = await prisma.zaloSourceGroup.findUnique({
          where: { orgId_groupId: { orgId, groupId: gid } },
          select: { id: true, name: true, avatarUrl: true, description: true, totalMembers: true },
        });

        const sourceGroup = existingSource
          ? await prisma.zaloSourceGroup.update({
              where: { id: existingSource.id },
              data: {
                name: name || existingSource.name,
                avatarUrl: avatarUrl || existingSource.avatarUrl,
                description: (info.desc ?? '').trim() || existingSource.description,
                groupType: info.type !== undefined ? Number(info.type) : undefined,
                lockSendMsg,
                settingRaw: (info.setting ?? undefined) as Prisma.InputJsonValue | undefined,
                creatorUid: info.creatorId ? String(info.creatorId) : undefined,
                totalMembers: totalMembers || existingSource.totalMembers,
                isCommunity,
                lastSyncedAt: now,
              },
              select: { id: true },
            })
          : await prisma.zaloSourceGroup.create({
              data: {
                orgId,
                groupId: gid,
                name,
                avatarUrl,
                description: (info.desc ?? '').trim() || null,
                groupType: info.type !== undefined ? Number(info.type) : null,
                lockSendMsg,
                settingRaw: (info.setting ?? undefined) as Prisma.InputJsonValue | undefined,
                creatorUid: info.creatorId ? String(info.creatorId) : null,
                totalMembers,
                isCommunity,
                lastSyncedAt: now,
              },
              select: { id: true },
            });

        await prisma.zaloAccountGroup.upsert({
          where: { orgId_zaloAccountId_groupId: { orgId, zaloAccountId: account.id, groupId: gid } },
          create: {
            orgId,
            zaloAccountId: account.id,
            sourceGroupId: sourceGroup.id,
            groupId: gid,
            role,
            messagePermission,
            notificationStatus,
            membershipStatus: 'active',
            notifyConsent: 'not_consented',
            lastSyncedAt: now,
          },
          update: {
            sourceGroupId: sourceGroup.id,
            role,
            messagePermission,
            notificationStatus,
            membershipStatus: 'active',
            leftAt: null,
            lastSyncedAt: now,
          },
        });

        syncedCount += 1;
        totalSynced += 1;
      }

      // Đánh dấu nhóm trước đây active nhưng không còn trong getAllGroups là đã rời (KHÔNG xóa ZaloSourceGroup)
      const leftRes = await prisma.zaloAccountGroup.updateMany({
        where: {
          orgId,
          zaloAccountId: account.id,
          membershipStatus: 'active',
          ...(groupIds.length ? { groupId: { notIn: groupIds } } : {}),
        },
        data: {
          membershipStatus: 'left',
          leftAt: now,
          lastSyncedAt: now,
        },
      });

      await prisma.zaloGroupActionLog.create({
        data: {
          orgId,
          zaloAccountId: account.id,
          accountName,
          groupId: '*',
          groupName: `Đồng bộ toàn bộ nhóm (${syncedCount} nhóm)`,
          actionType: 'sync_accounts',
          statusBefore: 'unknown',
          statusAfter: 'active',
          result: 'SUCCESS',
          actualResult: `Đã đồng bộ ${syncedCount} nhóm, phát hiện rời ${leftRes.count} nhóm`,
          durationMs: 0,
        },
      });

      summaries.push({
        accountId: account.id,
        accountName,
        groupsFound: groupIds.length,
        syncedCount,
        markedLeftCount: leftRes.count,
      });
    } catch (err) {
      const safeMsg = sanitizeErrorText(err);
      await prisma.zaloGroupActionLog.create({
        data: {
          orgId,
          zaloAccountId: account.id,
          accountName,
          groupId: '*',
          groupName: 'Đồng bộ nhóm tài khoản',
          actionType: 'sync_accounts',
          result: 'FAILED',
          actualResult: safeMsg,
          errorCode: isRateLimitOrVerificationError(err) ? 'RATE_LIMIT_OR_VERIFY' : 'SYNC_FAILED',
          errorMessage: safeMsg,
          durationMs: 0,
        },
      });
      summaries.push({
        accountId: account.id,
        accountName,
        groupsFound: 0,
        syncedCount: 0,
        markedLeftCount: 0,
        error: safeMsg,
      });
    }
  }

  return { accounts: summaries, totalSynced };
}

export async function listAccountGroups(orgId: string, query: GroupListFilterQuery = {}) {
  const page = Math.max(1, Number(query.page ?? 1) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit ?? 25) || 25));
  const skip = (page - 1) * limit;
  const where = buildAccountGroupWhere(orgId, query);

  const dir: Prisma.SortOrder = String(query.sortDir).toLowerCase() === 'asc' ? 'asc' : 'desc';
  let orderBy: Prisma.ZaloAccountGroupOrderByWithRelationInput[] = [
    { lastSyncedAt: { sort: 'desc', nulls: 'last' } },
    { createdAt: 'desc' },
  ];
  if (query.sortBy === 'totalMembers') orderBy = [{ sourceGroup: { totalMembers: dir } }];
  else if (query.sortBy === 'groupName') orderBy = [{ sourceGroup: { name: dir } }];
  else if (query.sortBy === 'groupId') orderBy = [{ groupId: dir }];
  else if (query.sortBy === 'lastCrawledAt') orderBy = [{ sourceGroup: { lastCrawledAt: dir } }];
  else if (query.sortBy === 'lastSyncedAt') orderBy = [{ lastSyncedAt: dir }];

  const [total, rawItems, accounts, uniqueGroupRows] = await Promise.all([
    prisma.zaloAccountGroup.count({ where }),
    prisma.zaloAccountGroup.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        zaloAccount: { select: { id: true, displayName: true, zaloUid: true, status: true, avatarUrl: true } },
        sourceGroup: {
          select: {
            id: true,
            groupId: true,
            name: true,
            avatarUrl: true,
            totalMembers: true,
            isCommunity: true,
            lockSendMsg: true,
            lastCrawledAt: true,
            lastSyncedAt: true,
          },
        },
      },
    }),
    prisma.zaloAccount.findMany({
      where: { orgId, archivedAt: null },
      select: { id: true, displayName: true, zaloUid: true, status: true, avatarUrl: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.zaloAccountGroup.findMany({
      where,
      select: { groupId: true },
      distinct: ['groupId'],
    }),
  ]);

  const pageGroupIds = Array.from(new Set(rawItems.map((it) => it.groupId)));
  const siblingLinks = pageGroupIds.length
    ? await prisma.zaloAccountGroup.findMany({
        where: { orgId, groupId: { in: pageGroupIds }, zaloAccount: { archivedAt: null } },
        select: {
          id: true,
          groupId: true,
          zaloAccountId: true,
          role: true,
          messagePermission: true,
          notificationStatus: true,
          membershipStatus: true,
          zaloAccount: { select: { displayName: true, zaloUid: true, status: true } },
        },
      })
    : [];

  const siblingsByGroup = new Map<string, typeof siblingLinks>();
  for (const link of siblingLinks) {
    const arr = siblingsByGroup.get(link.groupId) ?? [];
    arr.push(link);
    siblingsByGroup.set(link.groupId, arr);
  }

  const crawledCounts = pageGroupIds.length
    ? await prisma.zaloMemberGroupMembership.groupBy({
        by: ['groupId'],
        where: { orgId, groupId: { in: pageGroupIds } },
        _count: { _all: true },
      })
    : [];
  const crawledCountMap = new Map(crawledCounts.map((c) => [c.groupId, c._count._all]));

  const items = rawItems.map((row, idx) => {
    const groupSiblings = siblingsByGroup.get(row.groupId) ?? [];
    const crawledCount = crawledCountMap.get(row.groupId) ?? 0;
    const isCrawled = Boolean(row.sourceGroup?.lastCrawledAt || crawledCount > 0);
    return {
      id: row.id,
      stt: skip + idx + 1,
      groupId: row.groupId,
      sourceGroupId: row.sourceGroupId,
      groupName: row.sourceGroup?.name || `Nhóm ${row.groupId}`,
      avatarUrl: row.sourceGroup?.avatarUrl ?? null,
      totalMembers: row.sourceGroup?.totalMembers ?? 0,
      isCommunity: row.sourceGroup?.isCommunity ?? false,
      zaloAccountId: row.zaloAccountId,
      accountName: row.zaloAccount?.displayName || row.zaloAccount?.zaloUid || row.zaloAccountId,
      accountUid: row.zaloAccount?.zaloUid ?? null,
      accountStatus: row.zaloAccount?.status ?? 'disconnected',
      role: row.role,
      messagePermission: row.messagePermission,
      notificationStatus: row.notificationStatus,
      membershipStatus: row.membershipStatus,
      notifyConsent: row.notifyConsent,
      crawlStatus: isCrawled ? 'crawled' : 'uncrawled',
      crawledMemberCount: crawledCount,
      lastCrawledAt: row.sourceGroup?.lastCrawledAt ?? null,
      lastSyncedAt: row.lastSyncedAt ?? row.sourceGroup?.lastSyncedAt ?? null,
      leftAt: row.leftAt ?? null,
      participatingAccounts: groupSiblings.map((s) => ({
        accountGroupId: s.id,
        zaloAccountId: s.zaloAccountId,
        accountName: s.zaloAccount.displayName || s.zaloAccount.zaloUid || s.zaloAccountId,
        accountStatus: s.zaloAccount.status,
        role: s.role,
        messagePermission: s.messagePermission,
        notificationStatus: s.notificationStatus,
        membershipStatus: s.membershipStatus,
      })),
    };
  });

  return {
    items,
    total,
    uniqueGroupsCount: uniqueGroupRows.length,
    page,
    limit,
    accounts,
  };
}
