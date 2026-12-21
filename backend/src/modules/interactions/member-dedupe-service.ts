// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { prisma } from '../../shared/database/prisma-client.js';
import { logger } from '../../shared/utils/logger.js';

const BATCH_SIZE = 100;
const BACKUP_DIR = path.resolve(process.cwd(), '../data/backups');

export interface CrawlMemberInput {
  zaloUid?: string | null;
  globalId?: string | null;
  displayName?: string | null;
  zaloName?: string | null;
  avatarUrl?: string | null;
  phone?: string | null;
  isAdmin?: boolean;
  isFriend?: boolean;
  crawledAt?: Date;
}

export interface UpsertCrawlBatchInput {
  orgId: string;
  zaloAccountId?: string | null;
  groupScanId?: string | null;
  group: {
    groupId: string;
    name?: string | null;
    totalMembers?: number | null;
    isCommunity?: boolean;
  };
  members: CrawlMemberInput[];
  recordStat?: boolean;
}

export interface CrawlBatchSummary {
  totalRead: number;
  newMembers: number;
  existingMembers: number;
  updatedMembers: number;
  newMemberships: number;
  duplicateSkipped: number;
  errorRecords: number;
  uniqueMembersTotal: number;
}

function cleanText(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeValidUid(raw?: string | null): string | null {
  const uid = cleanText(raw);
  if (!uid) return null;
  const lower = uid.toLowerCase();
  if (lower === 'null' || lower === 'undefined' || lower === '0') return null;
  if (/\s/.test(uid)) return null;
  return uid;
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function pickBetter(existing: string | null, incoming: string | null): string | null {
  return existing ?? incoming;
}

function hasProfileFieldChange(
  prev: {
    globalId: string | null;
    displayName: string | null;
    zaloName: string | null;
    avatarUrl: string | null;
    phone: string | null;
    friendStatus: string;
  },
  next: {
    globalId: string | null;
    displayName: string | null;
    zaloName: string | null;
    avatarUrl: string | null;
    phone: string | null;
    isFriend: boolean;
  },
): boolean {
  if (next.globalId && next.globalId !== prev.globalId) return true;
  if (next.displayName && next.displayName !== prev.displayName) return true;
  if (next.zaloName && next.zaloName !== prev.zaloName) return true;
  if (next.avatarUrl && next.avatarUrl !== prev.avatarUrl) return true;
  if (next.phone && next.phone !== prev.phone) return true;
  if (next.isFriend && prev.friendStatus !== 'friend') return true;
  return false;
}

/**
 * Lấy danh sách UID của các tài khoản Zalo nội bộ thuộc org (chưa lưu trữ)
 * để tự động loại trừ khỏi hồ sơ khách hàng & chiến dịch tương tác.
 */
export async function getOwnZaloAccountUids(orgId: string): Promise<string[]> {
  const rows = await prisma.zaloAccount.findMany({
    where: { orgId, archivedAt: null, zaloUid: { not: null } },
    select: { zaloUid: true },
  });
  return [...new Set(
    rows
      .map((r) => normalizeValidUid(r.zaloUid))
      .filter((uid): uid is string => Boolean(uid)),
  )];
}

/**
 * Upsert danh sách thành viên vừa crawl theo batch:
 * - Định danh duy nhất bằng (org_id, zalo_uid).
 * - Chống trùng cặp (org_id, zalo_uid, group_id) ở bảng trung gian.
 * - Tự động loại bỏ các UID thuộc tài khoản Zalo nội bộ của org.
 * - Không ghi đè dữ liệu hiện có bằng null/rỗng và không xóa lịch sử tương tác.
 * - An toàn khi nhiều worker ghi đồng thời (INSERT ... ON CONFLICT + sort UID).
 */
export async function upsertCrawledMembersBatch(
  input: UpsertCrawlBatchInput,
): Promise<CrawlBatchSummary> {
  const orgId = input.orgId;
  const groupId = cleanText(input.group.groupId);
  if (!groupId) {
    throw new Error('groupId is required for crawl dedupe');
  }

  const ownUidsList = await getOwnZaloAccountUids(orgId);
  const ownUids = new Set(ownUidsList);

  const totalRead = input.members.length;
  let errorRecords = 0;
  let duplicateSkipped = 0;
  const now = new Date();

  const dedupedMap = new Map<
    string,
    {
      zaloUid: string;
      globalId: string | null;
      displayName: string | null;
      zaloName: string | null;
      avatarUrl: string | null;
      phone: string | null;
      isAdmin: boolean;
      isFriend: boolean;
      crawledAt: Date;
    }
  >();

  for (const item of input.members) {
    const uid = normalizeValidUid(item.zaloUid);
    if (!uid) {
      errorRecords += 1;
      continue;
    }
    if (ownUids.has(uid)) {
      duplicateSkipped += 1;
      continue;
    }
    const existing = dedupedMap.get(uid);
    const globalId = cleanText(item.globalId);
    const displayName = cleanText(item.displayName);
    const zaloName = cleanText(item.zaloName);
    const avatarUrl = cleanText(item.avatarUrl);
    const phone = cleanText(item.phone);
    const crawledAt = item.crawledAt ?? now;

    if (!existing) {
      dedupedMap.set(uid, {
        zaloUid: uid,
        globalId,
        displayName,
        zaloName,
        avatarUrl,
        phone,
        isAdmin: Boolean(item.isAdmin),
        isFriend: Boolean(item.isFriend),
        crawledAt,
      });
    } else {
      duplicateSkipped += 1;
      existing.globalId = pickBetter(existing.globalId, globalId);
      existing.displayName = pickBetter(existing.displayName, displayName);
      existing.zaloName = pickBetter(existing.zaloName, zaloName);
      existing.avatarUrl = pickBetter(existing.avatarUrl, avatarUrl);
      existing.phone = pickBetter(existing.phone, phone);
      existing.isAdmin = existing.isAdmin || Boolean(item.isAdmin);
      existing.isFriend = existing.isFriend || Boolean(item.isFriend);
      if (crawledAt > existing.crawledAt) existing.crawledAt = crawledAt;
    }
  }

  // Upsert nhóm nguồn (chống trùng org_id + group_id, không ghi đè tên rỗng).
  const groupName = cleanText(input.group.name);
  const totalMembers = Number.isFinite(Number(input.group.totalMembers))
    ? Math.max(0, Math.trunc(Number(input.group.totalMembers)))
    : 0;
  const isCommunity = Boolean(input.group.isCommunity);
  const sourceGroupRows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    INSERT INTO "zalo_source_groups" (
      "id", "org_id", "group_id", "name", "total_members", "is_community", "last_crawled_at", "created_at", "updated_at"
    )
    VALUES (
      ${randomUUID()}, ${orgId}, ${groupId}, ${groupName}, ${totalMembers}, ${isCommunity}, ${now}, ${now}, ${now}
    )
    ON CONFLICT ("org_id", "group_id") DO UPDATE SET
      "name" = COALESCE(NULLIF(EXCLUDED."name", ''), "zalo_source_groups"."name"),
      "total_members" = GREATEST("zalo_source_groups"."total_members", EXCLUDED."total_members"),
      "is_community" = ("zalo_source_groups"."is_community" OR EXCLUDED."is_community"),
      "last_crawled_at" = GREATEST(COALESCE("zalo_source_groups"."last_crawled_at", EXCLUDED."last_crawled_at"), EXCLUDED."last_crawled_at"),
      "updated_at" = ${now}
    RETURNING "id"
  `);
  const sourceGroupId = sourceGroupRows[0].id;

  // Sắp xếp UID tăng dần trước khi upsert theo lô để chống deadlock khi nhiều tiến trình chạy song song.
  const sortedMembers = [...dedupedMap.values()].sort((a, b) => a.zaloUid.localeCompare(b.zaloUid));

  let newMembers = 0;
  let existingMembers = 0;
  let updatedMembers = 0;
  let newMemberships = 0;

  for (const batch of chunkArray(sortedMembers, BATCH_SIZE)) {
    const uids = batch.map((m) => m.zaloUid);
    const prevRows = await prisma.zaloMemberProfile.findMany({
      where: { orgId, zaloUid: { in: uids } },
      select: {
        zaloUid: true,
        globalId: true,
        displayName: true,
        zaloName: true,
        avatarUrl: true,
        phone: true,
        friendStatus: true,
      },
    });
    const prevMap = new Map(prevRows.map((r) => [r.zaloUid, r]));

    const valuesSql = Prisma.join(
      batch.map((m) =>
        Prisma.sql`(
          ${randomUUID()},
          ${orgId},
          ${m.zaloUid},
          ${m.globalId},
          ${m.displayName},
          ${m.zaloName},
          ${m.avatarUrl},
          ${m.phone},
          ${m.crawledAt},
          ${m.crawledAt},
          'not_consented',
          ${m.isFriend ? 'friend' : 'not_friend'},
          'not_sent',
          0,
          ${now},
          ${now}
        )`,
      ),
    );

    const upsertedProfiles = await prisma.$queryRaw<
      Array<{ id: string; zalo_uid: string; inserted: boolean }>
    >(Prisma.sql`
      INSERT INTO "zalo_member_profiles" (
        "id", "org_id", "zalo_uid", "global_id", "display_name", "zalo_name",
        "avatar_url", "phone", "first_crawled_at", "last_crawled_at",
        "consent_status", "friend_status", "message_status", "interaction_count",
        "created_at", "updated_at"
      )
      VALUES ${valuesSql}
      ON CONFLICT ("org_id", "zalo_uid") DO UPDATE SET
        "global_id" = COALESCE(NULLIF(EXCLUDED."global_id", ''), "zalo_member_profiles"."global_id"),
        "display_name" = COALESCE(NULLIF(EXCLUDED."display_name", ''), "zalo_member_profiles"."display_name"),
        "zalo_name" = COALESCE(NULLIF(EXCLUDED."zalo_name", ''), "zalo_member_profiles"."zalo_name"),
        "avatar_url" = COALESCE(NULLIF(EXCLUDED."avatar_url", ''), "zalo_member_profiles"."avatar_url"),
        "phone" = COALESCE(NULLIF(EXCLUDED."phone", ''), "zalo_member_profiles"."phone"),
        "friend_status" = CASE
          WHEN EXCLUDED."friend_status" = 'friend' THEN 'friend'
          ELSE "zalo_member_profiles"."friend_status"
        END,
        "last_crawled_at" = GREATEST("zalo_member_profiles"."last_crawled_at", EXCLUDED."last_crawled_at"),
        "updated_at" = ${now}
      RETURNING "id", "zalo_uid", ("xmax" = 0) AS "inserted"
    `);

    const profileIdByUid = new Map<string, string>();
    for (const row of upsertedProfiles) {
      profileIdByUid.set(row.zalo_uid, row.id);
      if (row.inserted) {
        newMembers += 1;
      } else {
        existingMembers += 1;
        const prev = prevMap.get(row.zalo_uid);
        const incoming = dedupedMap.get(row.zalo_uid);
        if (prev && incoming && hasProfileFieldChange(prev, incoming)) {
          updatedMembers += 1;
        }
      }
    }

    const membershipValues = Prisma.join(
      batch.map((m) =>
        Prisma.sql`(
          ${randomUUID()},
          ${orgId},
          ${profileIdByUid.get(m.zaloUid)!},
          ${sourceGroupId},
          ${m.zaloUid},
          ${groupId},
          ${input.zaloAccountId ?? null},
          ${m.isAdmin},
          ${m.crawledAt},
          ${m.crawledAt}
        )`,
      ),
    );

    const upsertedMemberships = await prisma.$queryRaw<Array<{ inserted: boolean }>>(Prisma.sql`
      INSERT INTO "zalo_member_group_memberships" (
        "id", "org_id", "member_profile_id", "source_group_id",
        "zalo_uid", "group_id", "crawled_by_account_id", "is_admin",
        "first_seen_at", "last_seen_at"
      )
      VALUES ${membershipValues}
      ON CONFLICT ("org_id", "zalo_uid", "group_id") DO UPDATE SET
        "member_profile_id" = EXCLUDED."member_profile_id",
        "source_group_id" = EXCLUDED."source_group_id",
        "crawled_by_account_id" = COALESCE("zalo_member_group_memberships"."crawled_by_account_id", EXCLUDED."crawled_by_account_id"),
        "is_admin" = ("zalo_member_group_memberships"."is_admin" OR EXCLUDED."is_admin"),
        "last_seen_at" = GREATEST("zalo_member_group_memberships"."last_seen_at", EXCLUDED."last_seen_at")
      RETURNING ("xmax" = 0) AS "inserted"
    `);

    for (const row of upsertedMemberships) {
      if (row.inserted) newMemberships += 1;
    }
  }

  const uniqueMembersTotal = await prisma.zaloMemberProfile.count({
    where: ownUidsList.length ? { orgId, zaloUid: { notIn: ownUidsList } } : { orgId },
  });

  if (input.recordStat !== false) {
    await prisma.zaloCrawlStat.create({
      data: {
        orgId,
        groupScanId: input.groupScanId ?? null,
        zaloAccountId: input.zaloAccountId ?? null,
        totalRead,
        newMembers,
        existingMembers,
        updatedMembers,
        newMemberships,
        duplicateSkipped,
        errorRecords,
        uniqueMembersTotal,
      },
    });
  }

  return {
    totalRead,
    newMembers,
    existingMembers,
    updatedMembers,
    newMemberships,
    duplicateSkipped,
    errorRecords,
    uniqueMembersTotal,
  };
}

/**
 * Tái sử dụng toàn bộ dữ liệu GroupMember đã crawl trước đó (không yêu cầu crawl lại),
 * hợp nhất thành hồ sơ duy nhất + giữ đầy đủ các nhóm nguồn + bảo toàn trạng thái tương tác cũ.
 */
export async function syncLegacyGroupMembers(orgId: string): Promise<{
  legacyRowsScanned: number;
  groupsProcessed: number;
  uniqueMembersTotal: number;
  newProfiles: number;
  newMemberships: number;
  errorRecords: number;
}> {
  const ownUids = await getOwnZaloAccountUids(orgId);
  if (ownUids.length) {
    await prisma.zaloMemberProfile.deleteMany({
      where: { orgId, zaloUid: { in: ownUids } },
    });
  }

  const legacyRows = await prisma.groupMember.findMany({
    where: { orgId },
    orderBy: { lastSeenAt: 'asc' },
  });

  if (!legacyRows.length) {
    const uniqueMembersTotal = await prisma.zaloMemberProfile.count({
      where: ownUids.length ? { orgId, zaloUid: { notIn: ownUids } } : { orgId },
    });
    return {
      legacyRowsScanned: 0,
      groupsProcessed: 0,
      uniqueMembersTotal,
      newProfiles: 0,
      newMemberships: 0,
      errorRecords: 0,
    };
  }

  // Lấy tên nhóm đã biết từ zalo_group_links / conversations để làm giàu zalo_source_groups
  const knownLinks = await prisma.zaloGroupLink.findMany({
    where: { orgId, groupId: { not: null } },
    select: { groupId: true, groupName: true, memberCount: true },
  });
  const groupNameMap = new Map<string, { name: string | null; count: number }>();
  for (const link of knownLinks) {
    if (link.groupId && link.groupName) {
      groupNameMap.set(link.groupId, { name: link.groupName, count: link.memberCount ?? 0 });
    }
  }
  const convGroups = await prisma.conversation.findMany({
    where: { orgId, threadType: 'group', externalThreadId: { not: null } },
    select: { externalThreadId: true, groupName: true, groupMembersCount: true },
  });
  for (const conv of convGroups) {
    if (conv.externalThreadId && conv.groupName && !groupNameMap.has(conv.externalThreadId)) {
      groupNameMap.set(conv.externalThreadId, {
        name: conv.groupName,
        count: conv.groupMembersCount ?? 0,
      });
    }
  }

  const byGroup = new Map<string, typeof legacyRows>();
  for (const row of legacyRows) {
    const list = byGroup.get(row.groupId) ?? [];
    list.push(row);
    byGroup.set(row.groupId, list);
  }

  let newProfiles = 0;
  let newMemberships = 0;
  let errorRecords = 0;

  for (const [groupId, rows] of byGroup.entries()) {
    const meta = groupNameMap.get(groupId);
    const res = await upsertCrawledMembersBatch({
      orgId,
      zaloAccountId: rows[0]?.zaloAccountId ?? null,
      group: {
        groupId,
        name: meta?.name ?? null,
        totalMembers: Math.max(meta?.count ?? 0, rows.length),
      },
      members: rows.map((r) => ({
        zaloUid: r.memberUid,
        globalId: r.globalId,
        displayName: r.displayName,
        zaloName: r.zaloName,
        avatarUrl: r.avatarUrl,
        isAdmin: r.isAdmin,
        isFriend: r.isFriend,
        crawledAt: r.lastSeenAt ?? r.harvestedAt,
      })),
      recordStat: false,
    });
    newProfiles += res.newMembers;
    newMemberships += res.newMemberships;
    errorRecords += res.errorRecords;
  }

  // Bảo toàn lịch sử tương tác cũ (nếu có) mà không ghi đè dữ liệu mới hơn trong zalo_member_profiles
  for (const row of legacyRows) {
    const uid = normalizeValidUid(row.memberUid);
    if (!uid) continue;

    const existing = await prisma.zaloMemberProfile.findUnique({
      where: { orgId_zaloUid: { orgId, zaloUid: uid } },
    });
    if (!existing) continue;

    const patch: Record<string, any> = {};
    if (row.suppressedAt && existing.consentStatus !== 'opt_out') {
      patch.consentStatus = 'opt_out';
      patch.consentUpdatedAt = row.suppressedAt;
      await prisma.zaloExclusionEntry.upsert({
        where: { orgId_zaloUid: { orgId, zaloUid: uid } },
        create: { orgId, zaloUid: uid, reason: 'Đồng bộ từ danh sách không liên hệ cũ', source: 'opt_out' },
        update: {},
      });
    }
    if (existing.friendStatus === 'not_friend' && row.friendInviteStatus) {
      patch.friendStatus = row.friendInviteStatus === 'accepted' ? 'friend' : row.friendInviteStatus === 'sent' ? 'pending' : 'failed';
      patch.friendLastAt = row.friendInviteLastAt ?? row.updatedAt;
      patch.friendAccountId = row.zaloAccountId;
    }
    if (existing.messageStatus === 'not_sent' && row.privateMessageStatus) {
      patch.messageStatus = row.privateMessageStatus === 'sent' ? 'sent' : row.privateMessageStatus === 'failed' ? 'failed' : existing.messageStatus;
      patch.messageLastAt = row.privateMessageLastAt ?? row.updatedAt;
      patch.messageAccountId = row.zaloAccountId;
    }
    if (!existing.note && row.note) patch.note = row.note;
    if (!existing.lastErrorMessage && row.lastFailureReason) patch.lastErrorMessage = row.lastFailureReason;

    if (Object.keys(patch).length > 0) {
      await prisma.zaloMemberProfile.update({
        where: { id: existing.id },
        data: patch,
      });
    }
  }

  const finalOwnUids = await getOwnZaloAccountUids(orgId);
  const uniqueMembersTotal = await prisma.zaloMemberProfile.count({
    where: finalOwnUids.length ? { orgId, zaloUid: { notIn: finalOwnUids } } : { orgId },
  });
  return {
    legacyRowsScanned: legacyRows.length,
    groupsProcessed: byGroup.size,
    uniqueMembersTotal,
    newProfiles,
    newMemberships,
    errorRecords,
  };
}

export async function auditAndMergeDuplicates(
  orgId: string,
  options: { dryRun?: boolean } = {},
) {
  const dryRun = options.dryRun !== false;
  const legacyRows = await prisma.groupMember.findMany({
    where: { orgId },
    select: { id: true, memberUid: true, groupId: true, zaloAccountId: true },
  });

  const validUidCounts = new Map<string, number>();
  let invalidUidCount = 0;
  for (const row of legacyRows) {
    const uid = normalizeValidUid(row.memberUid);
    if (!uid) {
      invalidUidCount += 1;
      continue;
    }
    validUidCounts.set(uid, (validUidCounts.get(uid) ?? 0) + 1);
  }

  const duplicateUids = [...validUidCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([uid, count]) => ({ zaloUid: uid, occurrences: count }));
  const totalExtraDuplicateRows = duplicateUids.reduce((acc, item) => acc + (item.occurrences - 1), 0);

  const profileDupGroups = await prisma.$queryRaw<Array<{ zalo_uid: string; cnt: bigint }>>(Prisma.sql`
    SELECT "zalo_uid", COUNT(*) AS "cnt"
    FROM "zalo_member_profiles"
    WHERE "org_id" = ${orgId}
    GROUP BY "zalo_uid"
    HAVING COUNT(*) > 1
  `);

  const currentUniqueProfiles = await prisma.zaloMemberProfile.count({ where: { orgId } });

  const report = {
    dryRun,
    legacyTotalRows: legacyRows.length,
    legacyDistinctValidUids: validUidCounts.size,
    legacyDuplicateUidsCount: duplicateUids.length,
    legacyExtraDuplicateRows: totalExtraDuplicateRows,
    legacyUnidentifiedRows: invalidUidCount,
    sampleDuplicateUids: duplicateUids.slice(0, 20),
    profileTableDuplicateUids: profileDupGroups.length,
    currentUniqueProfiles,
    backupCreated: null as string | null,
    mergeResult: null as Awaited<ReturnType<typeof syncLegacyGroupMembers>> | null,
  };

  if (!dryRun) {
    const backup = await createBackupSnapshot(orgId, 'pre-dedupe-merge');
    report.backupCreated = backup.filename;
    report.mergeResult = await syncLegacyGroupMembers(orgId);
  }

  return report;
}

export async function createBackupSnapshot(orgId: string, label = 'manual') {
  await mkdir(BACKUP_DIR, { recursive: true });
  const [
    sourceGroups,
    memberProfiles,
    memberships,
    exclusions,
    campaigns,
    logs,
    crawlStats,
  ] = await Promise.all([
    prisma.zaloSourceGroup.findMany({ where: { orgId } }),
    prisma.zaloMemberProfile.findMany({ where: { orgId } }),
    prisma.zaloMemberGroupMembership.findMany({ where: { orgId } }),
    prisma.zaloExclusionEntry.findMany({ where: { orgId } }),
    prisma.zaloInteractionCampaign.findMany({ where: { orgId } }),
    prisma.zaloInteractionLog.findMany({ where: { orgId } }),
    prisma.zaloCrawlStat.findMany({ where: { orgId } }),
  ]);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'backup';
  const filename = `zalocrm-interactions-${orgId.slice(0, 8)}-${safeLabel}-${stamp}.json`;
  const filePath = path.join(BACKUP_DIR, filename);

  const snapshot = {
    version: 1,
    orgId,
    label: safeLabel,
    createdAt: new Date().toISOString(),
    counts: {
      sourceGroups: sourceGroups.length,
      memberProfiles: memberProfiles.length,
      memberships: memberships.length,
      exclusions: exclusions.length,
      campaigns: campaigns.length,
      logs: logs.length,
      crawlStats: crawlStats.length,
    },
    data: {
      sourceGroups,
      memberProfiles,
      memberships,
      exclusions,
      campaigns,
      logs,
      crawlStats,
    },
  };

  await writeFile(filePath, JSON.stringify(snapshot, null, 2), 'utf8');
  logger.info(`[interactions-backup] saved ${filename} (${memberProfiles.length} profiles, ${logs.length} logs)`);
  return { filename, filePath, createdAt: snapshot.createdAt, counts: snapshot.counts };
}

export async function listBackups(orgId: string) {
  await mkdir(BACKUP_DIR, { recursive: true });
  const files = await readdir(BACKUP_DIR);
  const prefix = `zalocrm-interactions-${orgId.slice(0, 8)}-`;
  const matched = files.filter((f) => f.startsWith(prefix) && f.endsWith('.json')).sort().reverse();
  const items = await Promise.all(
    matched.slice(0, 30).map(async (filename) => {
      try {
        const raw = await readFile(path.join(BACKUP_DIR, filename), 'utf8');
        const parsed = JSON.parse(raw);
        return {
          filename,
          createdAt: parsed.createdAt ?? null,
          label: parsed.label ?? 'manual',
          counts: parsed.counts ?? {},
        };
      } catch {
        return { filename, createdAt: null, label: 'corrupt', counts: {} };
      }
    }),
  );
  return items;
}

export async function restoreBackupSnapshot(orgId: string, filename: string) {
  const safeName = path.basename(String(filename ?? '').trim());
  const prefix = `zalocrm-interactions-${orgId.slice(0, 8)}-`;
  if (!safeName || !safeName.startsWith(prefix) || !safeName.endsWith('.json')) {
    throw new Error('Tên file backup không hợp lệ');
  }
  const filePath = path.join(BACKUP_DIR, safeName);
  const raw = await readFile(filePath, 'utf8');
  const snapshot = JSON.parse(raw);
  if (snapshot.orgId !== orgId || !snapshot.data) {
    throw new Error('Snapshot không thuộc tổ chức hiện tại');
  }

  const data = snapshot.data;
  await prisma.$transaction(async (tx) => {
    for (const g of data.sourceGroups ?? []) {
      await tx.zaloSourceGroup.upsert({
        where: { orgId_groupId: { orgId, groupId: g.groupId } },
        create: {
          id: g.id,
          orgId,
          groupId: g.groupId,
          name: g.name ?? null,
          totalMembers: Number(g.totalMembers ?? 0),
          isCommunity: Boolean(g.isCommunity),
          lastCrawledAt: g.lastCrawledAt ? new Date(g.lastCrawledAt) : null,
        },
        update: {
          name: g.name ?? undefined,
          totalMembers: Number(g.totalMembers ?? 0),
          isCommunity: Boolean(g.isCommunity),
        },
      });
    }

    for (const p of data.memberProfiles ?? []) {
      await tx.zaloMemberProfile.upsert({
        where: { orgId_zaloUid: { orgId, zaloUid: p.zaloUid } },
        create: {
          id: p.id,
          orgId,
          zaloUid: p.zaloUid,
          globalId: p.globalId ?? null,
          displayName: p.displayName ?? null,
          zaloName: p.zaloName ?? null,
          avatarUrl: p.avatarUrl ?? null,
          phone: p.phone ?? null,
          firstCrawledAt: p.firstCrawledAt ? new Date(p.firstCrawledAt) : new Date(),
          lastCrawledAt: p.lastCrawledAt ? new Date(p.lastCrawledAt) : new Date(),
          consentStatus: p.consentStatus ?? 'not_consented',
          consentUpdatedAt: p.consentUpdatedAt ? new Date(p.consentUpdatedAt) : null,
          friendStatus: p.friendStatus ?? 'not_friend',
          friendLastAt: p.friendLastAt ? new Date(p.friendLastAt) : null,
          friendAccountId: p.friendAccountId ?? null,
          messageStatus: p.messageStatus ?? 'not_sent',
          messageLastAt: p.messageLastAt ? new Date(p.messageLastAt) : null,
          messageAccountId: p.messageAccountId ?? null,
          lastInteractedAccountId: p.lastInteractedAccountId ?? null,
          lastInteractedAt: p.lastInteractedAt ? new Date(p.lastInteractedAt) : null,
          interactionCount: Number(p.interactionCount ?? 0),
          lastResult: p.lastResult ?? null,
          lastErrorCode: p.lastErrorCode ?? null,
          lastErrorMessage: p.lastErrorMessage ?? null,
          note: p.note ?? null,
        },
        update: {
          globalId: p.globalId ?? undefined,
          displayName: p.displayName ?? undefined,
          zaloName: p.zaloName ?? undefined,
          avatarUrl: p.avatarUrl ?? undefined,
          phone: p.phone ?? undefined,
          consentStatus: p.consentStatus ?? undefined,
          consentUpdatedAt: p.consentUpdatedAt ? new Date(p.consentUpdatedAt) : undefined,
          friendStatus: p.friendStatus ?? undefined,
          friendLastAt: p.friendLastAt ? new Date(p.friendLastAt) : undefined,
          friendAccountId: p.friendAccountId ?? undefined,
          messageStatus: p.messageStatus ?? undefined,
          messageLastAt: p.messageLastAt ? new Date(p.messageLastAt) : undefined,
          messageAccountId: p.messageAccountId ?? undefined,
          lastInteractedAccountId: p.lastInteractedAccountId ?? undefined,
          lastInteractedAt: p.lastInteractedAt ? new Date(p.lastInteractedAt) : undefined,
          interactionCount: Number(p.interactionCount ?? 0),
          lastResult: p.lastResult ?? undefined,
          lastErrorCode: p.lastErrorCode ?? undefined,
          lastErrorMessage: p.lastErrorMessage ?? undefined,
          note: p.note ?? undefined,
        },
      });
    }

    const profiles = await tx.zaloMemberProfile.findMany({ where: { orgId }, select: { id: true, zaloUid: true } });
    const groups = await tx.zaloSourceGroup.findMany({ where: { orgId }, select: { id: true, groupId: true } });
    const profileMap = new Map(profiles.map((p) => [p.zaloUid, p.id]));
    const groupMap = new Map(groups.map((g) => [g.groupId, g.id]));

    for (const m of data.memberships ?? []) {
      const mpId = profileMap.get(m.zaloUid);
      const sgId = groupMap.get(m.groupId);
      if (!mpId || !sgId) continue;
      await tx.zaloMemberGroupMembership.upsert({
        where: { orgId_zaloUid_groupId: { orgId, zaloUid: m.zaloUid, groupId: m.groupId } },
        create: {
          id: m.id,
          orgId,
          memberProfileId: mpId,
          sourceGroupId: sgId,
          zaloUid: m.zaloUid,
          groupId: m.groupId,
          crawledByAccountId: m.crawledByAccountId ?? null,
          isAdmin: Boolean(m.isAdmin),
          firstSeenAt: m.firstSeenAt ? new Date(m.firstSeenAt) : new Date(),
          lastSeenAt: m.lastSeenAt ? new Date(m.lastSeenAt) : new Date(),
        },
        update: {
          isAdmin: Boolean(m.isAdmin),
          lastSeenAt: m.lastSeenAt ? new Date(m.lastSeenAt) : new Date(),
        },
      });
    }

    for (const ex of data.exclusions ?? []) {
      await tx.zaloExclusionEntry.upsert({
        where: { orgId_zaloUid: { orgId, zaloUid: ex.zaloUid } },
        create: {
          id: ex.id,
          orgId,
          zaloUid: ex.zaloUid,
          reason: ex.reason ?? null,
          source: ex.source ?? 'manual',
          createdById: ex.createdById ?? null,
        },
        update: {
          reason: ex.reason ?? undefined,
        },
      });
    }
  });

  return { restoredFrom: safeName, counts: snapshot.counts ?? {} };
}
