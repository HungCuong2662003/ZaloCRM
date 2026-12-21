// SPDX-License-Identifier: AGPL-3.0-or-later
import { prisma } from '../../shared/database/prisma-client.js';
import {
  normalizeSavedFiles,
  normalizeSavedImages,
  withSavedFilePaths,
  withSavedImagePaths,
  type SavedFileAttachment,
  type SavedImageAttachment,
} from '../../shared/storage/saved-image-attachments.js';
import { sanitizeErrorText } from '../interactions/interaction-sanitize.js';
import {
  computeAnnouncementHash,
  defaultGroupManagerAdapter,
  isRateLimitOrVerificationError,
  rolePriority,
  type DispatchResult,
  type GroupManagerAdapter,
} from './group-manager-types.js';

export interface GroupBroadcastInput {
  name?: string;
  accountIds?: string[];
  targetAccountGroupIds?: string[];
  messageTemplate?: string;
  imageAttachments?: SavedImageAttachment[];
  fileAttachments?: SavedFileAttachment[];
  scheduleMode?: 'immediate' | 'scheduled';
  scheduledAt?: string | null;
  delayMinSec?: number;
  delayMaxSec?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function renderGroupMessage(template: string, group: { name?: string | null; groupId: string }): string {
  const gName = (group.name || group.groupId).trim();
  return (template || '')
    .replace(/\{\{\s*group_name\s*\}\}/gi, gName)
    .replace(/\{\{\s*groupName\s*\}\}/gi, gName)
    .replace(/\{\{\s*name\s*\}\}/gi, gName)
    .replace(/\{\{\s*group_id\s*\}\}/gi, group.groupId)
    .trim();
}

export async function previewGroupBroadcast(orgId: string, input: GroupBroadcastInput) {
  const accountIds = Array.isArray(input.accountIds) ? input.accountIds.map(String).filter(Boolean) : [];
  const targetIds = Array.isArray(input.targetAccountGroupIds)
    ? Array.from(new Set(input.targetAccountGroupIds.map(String).filter(Boolean)))
    : [];

  const images = normalizeSavedImages(input.imageAttachments);
  const files = normalizeSavedFiles(input.fileAttachments);
  const message = String(input.messageTemplate ?? '').trim();
  const announcementHash = computeAnnouncementHash(message, images, files);

  const selectedAccounts = accountIds.length
    ? await prisma.zaloAccount.findMany({
        where: { orgId, archivedAt: null, id: { in: accountIds } },
        select: { id: true, displayName: true, zaloUid: true, status: true },
        orderBy: { createdAt: 'asc' },
      })
    : await prisma.zaloAccount.findMany({
        where: { orgId, archivedAt: null },
        select: { id: true, displayName: true, zaloUid: true, status: true },
        orderBy: { createdAt: 'asc' },
      });
  const allowedAccountSet = accountIds.length ? new Set(accountIds) : null;

  const candidateRows = targetIds.length
    ? await prisma.zaloAccountGroup.findMany({
        where: { orgId, id: { in: targetIds }, zaloAccount: { archivedAt: null } },
        include: {
          zaloAccount: { select: { id: true, displayName: true, zaloUid: true, status: true } },
          sourceGroup: { select: { id: true, groupId: true, name: true, totalMembers: true } },
        },
        orderBy: [{ createdAt: 'asc' }],
      })
    : await prisma.zaloAccountGroup.findMany({
        where: {
          orgId,
          membershipStatus: 'active',
          notifyConsent: 'consented',
          messagePermission: 'allowed',
          ...(accountIds.length ? { zaloAccountId: { in: accountIds } } : {}),
          zaloAccount: { archivedAt: null },
        },
        include: {
          zaloAccount: { select: { id: true, displayName: true, zaloUid: true, status: true } },
          sourceGroup: { select: { id: true, groupId: true, name: true, totalMembers: true } },
        },
        take: 2000,
      });

  const existingSuccessLogs = candidateRows.length
    ? await prisma.zaloGroupBroadcastLog.findMany({
        where: {
          orgId,
          announcementHash,
          status: 'SUCCESS',
          groupId: { in: Array.from(new Set(candidateRows.map((r) => r.groupId))) },
        },
        select: { groupId: true },
      })
    : [];
  const alreadySentGroups = new Set(existingSuccessLogs.map((l) => l.groupId));

  // Sắp xếp ưu tiên tài khoản đang online + vai trò cao (owner > deputy > member) trước để lọc trùng theo groupId
  const sorted = [...candidateRows].sort((a, b) => {
    const aOn = a.zaloAccount?.status === 'connected' ? 0 : 1;
    const bOn = b.zaloAccount?.status === 'connected' ? 0 : 1;
    if (aOn !== bOn) return aOn - bOn;
    return rolePriority(a.role) - rolePriority(b.role);
  });

  const seenGroupIds = new Set<string>();
  const eligibleItems: Array<{
    accountGroupId: string;
    zaloAccountId: string;
    accountName: string;
    groupId: string;
    groupName: string;
    sourceGroupId: string;
    role: string;
    totalMembers: number;
  }> = [];
  const excludedItems: Array<{
    accountGroupId: string;
    zaloAccountId: string;
    accountName: string;
    groupId: string;
    groupName: string;
    reasonCode: string;
    reason: string;
  }> = [];

  const counts = {
    accountNotSelected: 0,
    accountOffline: 0,
    leftGroup: 0,
    noPermission: 0,
    notConsented: 0,
    duplicateGroup: 0,
    duplicateAnnouncement: 0,
  };

  for (const row of sorted) {
    const acctName = row.zaloAccount?.displayName || row.zaloAccount?.zaloUid || row.zaloAccountId;
    const grpName = row.sourceGroup?.name || row.groupId;

    const pushExcluded = (reasonCode: string, reason: string, counterKey: keyof typeof counts) => {
      counts[counterKey] += 1;
      excludedItems.push({
        accountGroupId: row.id,
        zaloAccountId: row.zaloAccountId,
        accountName: acctName,
        groupId: row.groupId,
        groupName: grpName,
        reasonCode,
        reason,
      });
    };

    if (allowedAccountSet && !allowedAccountSet.has(row.zaloAccountId)) {
      pushExcluded('ACCOUNT_NOT_SELECTED', 'Tài khoản không nằm trong danh sách được chọn', 'accountNotSelected');
      continue;
    }
    if (row.zaloAccount?.status !== 'connected') {
      pushExcluded('ACCOUNT_OFFLINE', 'Tài khoản Zalo đang ngoại tuyến', 'accountOffline');
      continue;
    }
    if (row.membershipStatus !== 'active') {
      pushExcluded('LEFT_GROUP', 'Tài khoản đã rời hoặc bị xóa khỏi nhóm', 'leftGroup');
      continue;
    }
    if (row.messagePermission !== 'allowed') {
      pushExcluded(
        'NO_SEND_PERMISSION',
        row.messagePermission === 'restricted'
          ? 'Nhóm khóa quyền nhắn tin (chỉ QTV)'
          : 'Chưa xác định quyền nhắn tin trong nhóm',
        'noPermission',
      );
      continue;
    }
    if (row.notifyConsent !== 'consented') {
      pushExcluded(
        row.notifyConsent === 'opt_out' ? 'OPT_OUT' : 'NOT_CONSENTED',
        row.notifyConsent === 'opt_out'
          ? 'Nhóm từ chối nhận thông báo'
          : 'Nhóm chưa đồng ý nhận thông báo',
        'notConsented',
      );
      continue;
    }
    if (seenGroupIds.has(row.groupId)) {
      pushExcluded('DUPLICATE_GROUP', 'Nhóm đã được gán cho tài khoản khác trong cùng chiến dịch', 'duplicateGroup');
      continue;
    }
    if (alreadySentGroups.has(row.groupId)) {
      pushExcluded('DUPLICATE_ANNOUNCEMENT', 'Nhóm đã nhận đúng thông báo này trước đó', 'duplicateAnnouncement');
      continue;
    }

    seenGroupIds.add(row.groupId);
    eligibleItems.push({
      accountGroupId: row.id,
      zaloAccountId: row.zaloAccountId,
      accountName: acctName,
      groupId: row.groupId,
      groupName: grpName,
      sourceGroupId: row.sourceGroupId,
      role: row.role,
      totalMembers: row.sourceGroup?.totalMembers ?? 0,
    });
  }

  return {
    announcementHash,
    totalSelected: sorted.length,
    eligibleCount: eligibleItems.length,
    excludedCount: excludedItems.length,
    counts,
    selectedAccountsCount: selectedAccounts.length,
    connectedAccountsCount: selectedAccounts.filter((a) => a.status === 'connected').length,
    hasContent: Boolean(message || images.length || files.length),
    eligibleItems,
    excludedItems: excludedItems.slice(0, 100),
  };
}

export async function executeGroupBroadcast(
  campaignId: string,
  adapter: GroupManagerAdapter = defaultGroupManagerAdapter,
  options: { skipDelays?: boolean } = {},
) {
  const campaign = await prisma.zaloGroupBroadcastCampaign.findUnique({ where: { id: campaignId } });
  if (!campaign || campaign.state === 'paused' || campaign.state === 'stopped') {
    return campaign;
  }

  const orgId = campaign.orgId;
  const accountIds = Array.isArray(campaign.accountIds) ? (campaign.accountIds as unknown[]).map(String).filter(Boolean) : [];
  const targetAccountGroupIds = Array.isArray(campaign.targetAccountGroupIds)
    ? (campaign.targetAccountGroupIds as unknown[]).map(String).filter(Boolean)
    : [];
  const images = normalizeSavedImages(campaign.imageAttachments);
  const files = normalizeSavedFiles(campaign.fileAttachments);

  const preview = await previewGroupBroadcast(orgId, {
    name: campaign.name,
    accountIds,
    targetAccountGroupIds,
    messageTemplate: campaign.messageTemplate,
    imageAttachments: images,
    fileAttachments: files,
  });

  if (!preview.hasContent) {
    return prisma.zaloGroupBroadcastCampaign.update({
      where: { id: campaignId },
      data: {
        state: 'failed',
        lastError: 'Nội dung tin nhắn, ảnh và tệp đính kèm đều đang trống',
        finishedAt: new Date(),
      },
    });
  }

  // Ghi nhận các mục bị loại ban đầu vào lịch sử với trạng thái SKIPPED (chỉ ghi ở lượt khởi chạy đầu cursorIndex === 0)
  if (campaign.cursorIndex === 0 && preview.excludedItems.length) {
    await prisma.zaloGroupBroadcastLog.createMany({
      data: preview.excludedItems.map((ex) => ({
        orgId,
        campaignId,
        zaloAccountId: ex.zaloAccountId,
        accountName: ex.accountName,
        groupId: ex.groupId,
        groupName: ex.groupName,
        announcementHash: campaign.announcementHash,
        messageContent: campaign.messageTemplate,
        status: 'SKIPPED',
        actualResult: ex.reason,
        errorCode: ex.reasonCode,
        durationMs: 0,
      })),
    });
  }

  const targets = preview.eligibleItems;
  await prisma.zaloGroupBroadcastCampaign.update({
    where: { id: campaignId },
    data: {
      state: 'running',
      totalSelected: preview.totalSelected,
      eligibleCount: targets.length,
      pendingCount: Math.max(0, targets.length - campaign.cursorIndex),
      skippedCount: campaign.cursorIndex === 0 ? preview.excludedCount : campaign.skippedCount,
      startedAt: campaign.startedAt ?? new Date(),
      lastError: null,
    },
  });

  const attachmentSummaryParts: string[] = [];
  if (images.length) attachmentSummaryParts.push(`${images.length} ảnh`);
  if (files.length) attachmentSummaryParts.push(`${files.length} tệp`);
  const attachmentSummary = attachmentSummaryParts.join(' · ') || null;

  return withSavedImagePaths(orgId, images, (resolvedImagePaths) =>
    withSavedFilePaths(orgId, files, async (resolvedFilePaths) => {
      for (let idx = campaign.cursorIndex; idx < targets.length; idx += 1) {
        const latest = await prisma.zaloGroupBroadcastCampaign.findUnique({
          where: { id: campaignId },
          select: { state: true },
        });
        if (!latest || latest.state === 'paused' || latest.state === 'stopped') {
          return prisma.zaloGroupBroadcastCampaign.findUnique({ where: { id: campaignId } });
        }

        const item = targets[idx];
        const startedMs = Date.now();
        const messageText = renderGroupMessage(campaign.messageTemplate, {
          name: item.groupName,
          groupId: item.groupId,
        });

        // Re-check điều kiện ngay trước lúc gửi (tránh trạng thái vừa thay đổi hoặc gửi trùng thông báo)
        const [freshLink, freshAccount, dupLog] = await Promise.all([
          prisma.zaloAccountGroup.findUnique({
            where: { id: item.accountGroupId },
            select: { membershipStatus: true, messagePermission: true, notifyConsent: true },
          }),
          prisma.zaloAccount.findUnique({
            where: { id: item.zaloAccountId },
            select: { status: true },
          }),
          prisma.zaloGroupBroadcastLog.findFirst({
            where: {
              orgId,
              groupId: item.groupId,
              announcementHash: campaign.announcementHash,
              status: 'SUCCESS',
            },
            select: { id: true },
          }),
        ]);

        let skipReason = '';
        if (freshAccount?.status !== 'connected') skipReason = 'Tài khoản Zalo đã ngắt kết nối';
        else if (!freshLink || freshLink.membershipStatus !== 'active') skipReason = 'Tài khoản đã rời nhóm';
        else if (freshLink.messagePermission !== 'allowed') skipReason = 'Nhóm không còn cho phép gửi tin nhắn';
        else if (freshLink.notifyConsent !== 'consented') skipReason = 'Nhóm chưa đồng ý nhận thông báo';
        else if (dupLog) skipReason = 'Nhóm đã nhận thông báo này trước đó (chống gửi trùng)';

        if (skipReason) {
          await prisma.zaloGroupBroadcastLog.create({
            data: {
              orgId,
              campaignId,
              zaloAccountId: item.zaloAccountId,
              accountName: item.accountName,
              sourceGroupId: item.sourceGroupId,
              groupId: item.groupId,
              groupName: item.groupName,
              announcementHash: campaign.announcementHash,
              messageContent: messageText,
              attachmentSummary,
              status: 'SKIPPED',
              actualResult: skipReason,
              durationMs: Date.now() - startedMs,
            },
          });
          await prisma.zaloGroupBroadcastCampaign.update({
            where: { id: campaignId },
            data: {
              processedCount: { increment: 1 },
              skippedCount: { increment: 1 },
              pendingCount: Math.max(0, targets.length - (idx + 1)),
              cursorIndex: idx + 1,
            },
          });
          continue;
        }

        const logRow = await prisma.zaloGroupBroadcastLog.create({
          data: {
            orgId,
            campaignId,
            zaloAccountId: item.zaloAccountId,
            accountName: item.accountName,
            sourceGroupId: item.sourceGroupId,
            groupId: item.groupId,
            groupName: item.groupName,
            announcementHash: campaign.announcementHash,
            messageContent: messageText,
            attachmentSummary,
            status: 'PROCESSING',
            actualResult: 'Đang gửi thông báo nhóm qua API Zalo...',
            durationMs: 0,
          },
        });

        let dispatch: DispatchResult = { ok: true };
        try {
          if (resolvedImagePaths.length && resolvedFilePaths.length) {
            const imgRes = await adapter.sendImage(item.zaloAccountId, item.groupId, resolvedImagePaths, messageText);
            if (!imgRes.ok) {
              dispatch = imgRes;
            } else {
              dispatch = await adapter.sendFile(item.zaloAccountId, item.groupId, resolvedFilePaths, '');
            }
          } else if (resolvedImagePaths.length) {
            dispatch = await adapter.sendImage(item.zaloAccountId, item.groupId, resolvedImagePaths, messageText);
          } else if (resolvedFilePaths.length) {
            dispatch = await adapter.sendFile(item.zaloAccountId, item.groupId, resolvedFilePaths, messageText);
          } else {
            dispatch = await adapter.sendMessage(item.zaloAccountId, item.groupId, messageText);
          }
        } catch (err: any) {
          dispatch = {
            ok: false,
            errorCode: String(err?.code || err?.statusCode || 'ZALO_SEND_ERROR').slice(0, 64),
            errorMessage: sanitizeErrorText(err),
          };
          if (isRateLimitOrVerificationError(err)) {
            const durationMs = Date.now() - startedMs;
            await prisma.zaloGroupBroadcastLog.update({
              where: { id: logRow.id },
              data: {
                status: 'FAILED',
                actualResult: dispatch.errorMessage,
                errorCode: dispatch.errorCode,
                errorMessage: dispatch.errorMessage,
                durationMs,
              },
            });
            return prisma.zaloGroupBroadcastCampaign.update({
              where: { id: campaignId },
              data: {
                state: 'paused',
                pausedAt: new Date(),
                processedCount: { increment: 1 },
                failedCount: { increment: 1 },
                pendingCount: Math.max(0, targets.length - (idx + 1)),
                cursorIndex: idx + 1,
                lastError: `Tự động tạm dừng do cảnh báo/giới hạn gửi Zalo: ${dispatch.errorMessage}`,
              },
            });
          }
        }

        const durationMs = Date.now() - startedMs;
        if (dispatch.ok) {
          await prisma.zaloGroupBroadcastLog.update({
            where: { id: logRow.id },
            data: {
              status: 'SUCCESS',
              actualResult: dispatch.detail || 'Đã gửi thành công',
              errorCode: null,
              errorMessage: null,
              durationMs,
              sentAt: new Date(),
            },
          });
          await prisma.zaloGroupBroadcastCampaign.update({
            where: { id: campaignId },
            data: {
              processedCount: { increment: 1 },
              successCount: { increment: 1 },
              pendingCount: Math.max(0, targets.length - (idx + 1)),
              cursorIndex: idx + 1,
            },
          });
        } else {
          const safeErr = sanitizeErrorText(dispatch.errorMessage || 'Gửi thất bại');
          const safeCode = sanitizeErrorText(dispatch.errorCode || 'FAILED', 64);
          await prisma.zaloGroupBroadcastLog.update({
            where: { id: logRow.id },
            data: {
              status: 'FAILED',
              actualResult: safeErr,
              errorCode: safeCode,
              errorMessage: safeErr,
              durationMs,
            },
          });
          await prisma.zaloGroupBroadcastCampaign.update({
            where: { id: campaignId },
            data: {
              processedCount: { increment: 1 },
              failedCount: { increment: 1 },
              pendingCount: Math.max(0, targets.length - (idx + 1)),
              cursorIndex: idx + 1,
              lastError: safeErr,
            },
          });
        }

        if (!options.skipDelays && idx + 1 < targets.length) {
          const minMs = Math.max(10_000, campaign.delayMinSec * 1000);
          const maxMs = Math.max(minMs, campaign.delayMaxSec * 1000);
          const delay = minMs === maxMs ? minMs : minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
          await sleep(delay);
        }
      }

      return prisma.zaloGroupBroadcastCampaign.update({
        where: { id: campaignId },
        data: {
          state: 'completed',
          pendingCount: 0,
          finishedAt: new Date(),
        },
      });
    }),
  );
}

export async function dispatchDueScheduledBroadcasts(
  enqueueBroadcast: (campaignId: string) => Promise<void>,
): Promise<number> {
  const now = new Date();
  const due = await prisma.zaloGroupBroadcastCampaign.findMany({
    where: {
      state: 'scheduled',
      scheduledAt: { lte: now },
    },
    select: { id: true },
    take: 20,
  });
  let started = 0;
  for (const camp of due) {
    const claimed = await prisma.zaloGroupBroadcastCampaign.updateMany({
      where: { id: camp.id, state: 'scheduled' },
      data: { state: 'running', startedAt: now },
    });
    if (claimed.count > 0) {
      await enqueueBroadcast(camp.id);
      started += 1;
    }
  }
  return started;
}
