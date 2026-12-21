// SPDX-License-Identifier: AGPL-3.0-or-later
import { prisma } from '../../shared/database/prisma-client.js';
import type { OpCategory } from '../../shared/zalo-operations.js';
import { sanitizeErrorText } from '../interactions/interaction-sanitize.js';
import { getEffectiveLimit } from '../zalo/sdk-limit-service.js';
import {
  defaultGroupManagerAdapter,
  deriveGroupRole,
  deriveMessagePermission,
  deriveNotificationStatus,
  isDailySdkLimitError,
  isInternalBurstLimitError,
  isRateLimitOrVerificationError,
  type GroupManagerAdapter,
  type MuteResponseSnapshot,
} from './group-manager-types.js';

export type BatchActionType =
  | 'leave'
  | 'mute'
  | 'unmute'
  | 'sync_info'
  | 'check_permission';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function getBatchOpCategory(actionType: BatchActionType): OpCategory {
  return actionType === 'leave' || actionType === 'mute' || actionType === 'unmute'
    ? 'group_admin'
    : 'group_read';
}

async function interruptibleSleep(jobId: string, ms: number): Promise<boolean> {
  let remaining = ms;
  while (remaining > 0) {
    const slice = Math.min(1000, remaining);
    await sleep(slice);
    remaining -= slice;
    if (remaining > 0) {
      const latest = await prisma.zaloGroupBatchJob.findUnique({
        where: { id: jobId },
        select: { state: true },
      });
      if (!latest || latest.state === 'paused' || latest.state === 'stopped') {
        return false;
      }
    }
  }
  return true;
}

export async function executeGroupBatchJob(
  jobId: string,
  adapter: GroupManagerAdapter = defaultGroupManagerAdapter,
  options: { skipDelays?: boolean; retryBurstOnSkipDelays?: boolean; maxBurstRetries?: number } = {},
) {
  const job = await prisma.zaloGroupBatchJob.findUnique({ where: { id: jobId } });
  if (!job || job.state === 'paused' || job.state === 'stopped') return job;

  const orgId = job.orgId;
  const targetIds = Array.isArray(job.targetAccountGroupIds)
    ? (job.targetAccountGroupIds as unknown[]).map(String).filter(Boolean)
    : [];

  if (!targetIds.length) {
    return prisma.zaloGroupBatchJob.update({
      where: { id: jobId },
      data: { state: 'completed', finishedAt: new Date() },
    });
  }

  const rows = await prisma.zaloAccountGroup.findMany({
    where: { orgId, id: { in: targetIds } },
    include: {
      zaloAccount: { select: { id: true, zaloUid: true, displayName: true, status: true } },
      sourceGroup: { select: { id: true, groupId: true, name: true, avatarUrl: true, totalMembers: true, description: true } },
    },
  });
  const rowById = new Map(rows.map((r) => [r.id, r]));

  await prisma.zaloGroupBatchJob.update({
    where: { id: jobId },
    data: {
      state: 'running',
      totalCount: targetIds.length,
      startedAt: job.startedAt ?? new Date(),
      lastError: null,
    },
  });

  const muteCache = new Map<string, MuteResponseSnapshot | null>();

  for (let idx = job.cursorIndex; idx < targetIds.length; idx += 1) {
    const latest = await prisma.zaloGroupBatchJob.findUnique({
      where: { id: jobId },
      select: { state: true },
    });
    if (!latest || latest.state === 'paused' || latest.state === 'stopped') {
      return prisma.zaloGroupBatchJob.findUnique({ where: { id: jobId } });
    }

    const targetId = targetIds[idx];
    const row = rowById.get(targetId);
    if (!row) {
      await prisma.zaloGroupBatchJob.update({
        where: { id: jobId },
        data: {
          processedCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    const accountName = row.zaloAccount?.displayName || row.zaloAccount?.zaloUid || row.zaloAccountId;
    const groupName = row.sourceGroup?.name || row.groupId;
    const actionType = job.actionType as BatchActionType;
    const startedMs = Date.now();

    const statusBefore =
      actionType === 'mute' || actionType === 'unmute'
        ? row.notificationStatus
        : actionType === 'check_permission'
          ? row.messagePermission
          : row.membershipStatus;

    // Tài khoản offline -> bỏ qua an toàn, ghi log SKIPPED
    if (row.zaloAccount?.status !== 'connected') {
      await prisma.zaloGroupActionLog.create({
        data: {
          orgId,
          batchJobId: jobId,
          zaloAccountId: row.zaloAccountId,
          accountName,
          sourceGroupId: row.sourceGroupId,
          groupId: row.groupId,
          groupName,
          actionType,
          statusBefore,
          statusAfter: statusBefore,
          result: 'SKIPPED',
          actualResult: 'Tài khoản Zalo đang ngoại tuyến',
          errorCode: 'ACCOUNT_OFFLINE',
          durationMs: Date.now() - startedMs,
        },
      });
      await prisma.zaloGroupBatchJob.update({
        where: { id: jobId },
        data: {
          processedCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    // Rời nhóm đã rời từ trước -> bỏ qua
    if (actionType === 'leave' && row.membershipStatus !== 'active') {
      await prisma.zaloGroupActionLog.create({
        data: {
          orgId,
          batchJobId: jobId,
          zaloAccountId: row.zaloAccountId,
          accountName,
          sourceGroupId: row.sourceGroupId,
          groupId: row.groupId,
          groupName,
          actionType,
          statusBefore,
          statusAfter: row.membershipStatus,
          result: 'SKIPPED',
          actualResult: 'Tài khoản không còn tham gia nhóm này',
          durationMs: Date.now() - startedMs,
        },
      });
      await prisma.zaloGroupBatchJob.update({
        where: { id: jobId },
        data: {
          processedCount: { increment: 1 },
          skippedCount: { increment: 1 },
          cursorIndex: idx + 1,
        },
      });
      continue;
    }

    const maxBurstRetries = options.maxBurstRetries ?? 3;
    let attempt = 0;
    while (true) {
      try {
        let statusAfter = statusBefore;
        let actualResult = 'Thành công';
        const now = new Date();

        if (actionType === 'leave') {
          await adapter.leaveGroup(row.zaloAccountId, row.groupId);
          // Chỉ cập nhật quan hệ tài khoản-nhóm; KHÔNG xóa ZaloSourceGroup hay lịch sử crawl
          await prisma.zaloAccountGroup.update({
            where: { id: row.id },
            data: {
              membershipStatus: 'left',
              leftAt: now,
              lastSyncedAt: now,
            },
          });
          statusAfter = 'left';
          actualResult = `Tài khoản ${accountName} đã rời nhóm thành công`;
        } else if (actionType === 'mute' || actionType === 'unmute') {
          const wantMute = actionType === 'mute';
          await adapter.setMute(row.zaloAccountId, row.groupId, wantMute);
          const nextNotif = wantMute ? 'muted' : 'enabled';
          await prisma.zaloAccountGroup.update({
            where: { id: row.id },
            data: {
              notificationStatus: nextNotif,
              lastSyncedAt: now,
            },
          });
          statusAfter = nextNotif;
          actualResult = wantMute ? 'Đã tắt thông báo nhóm' : 'Đã bật thông báo nhóm';
        } else if (actionType === 'sync_info' || actionType === 'check_permission') {
          const infoRes = await adapter.getGroupInfo(row.zaloAccountId, row.groupId);
          const removed = Array.isArray(infoRes?.removedsGroup) ? infoRes.removedsGroup.map(String) : [];
          const info = infoRes?.gridInfoMap?.[row.groupId];

          if (removed.includes(row.groupId) || !info) {
            await prisma.zaloAccountGroup.update({
              where: { id: row.id },
              data: {
                membershipStatus: 'left',
                leftAt: row.leftAt ?? now,
                lastSyncedAt: now,
              },
            });
            statusAfter = actionType === 'check_permission' ? 'unknown' : 'left';
            actualResult = 'Tài khoản không còn trong nhóm hoặc không truy cập được thông tin nhóm';
          } else {
            const role = deriveGroupRole(row.zaloAccount?.zaloUid, info);
            const permission = deriveMessagePermission(role, info);
            let notif = row.notificationStatus;

            if (actionType === 'sync_info') {
              if (!muteCache.has(row.zaloAccountId)) {
                try {
                  muteCache.set(row.zaloAccountId, await adapter.getMute(row.zaloAccountId));
                } catch {
                  muteCache.set(row.zaloAccountId, null);
                }
              }
              const cachedMute = muteCache.get(row.zaloAccountId);
              if (cachedMute) notif = deriveNotificationStatus(row.groupId, cachedMute);
            }

            const nextName = (info.name || '').trim() || row.sourceGroup?.name || null;
            const nextAvatar = (info.fullAvt || info.avt || '').trim() || row.sourceGroup?.avatarUrl || null;
            const nextMembers =
              Number(info.totalMember ?? info.memberCount ?? (Array.isArray(info.memVerList) ? info.memVerList.length : 0)) ||
              row.sourceGroup?.totalMembers ||
              0;

            await prisma.zaloSourceGroup.update({
              where: { id: row.sourceGroupId },
              data: {
                name: nextName,
                avatarUrl: nextAvatar,
                description: (info.desc ?? '').trim() || row.sourceGroup?.description || null,
                groupType: info.type !== undefined ? Number(info.type) : undefined,
                lockSendMsg:
                  info.setting?.lockSendMsg !== undefined && info.setting?.lockSendMsg !== null
                    ? Number(info.setting.lockSendMsg)
                    : null,
                settingRaw: (info.setting ?? undefined) as any,
                creatorUid: info.creatorId ? String(info.creatorId) : undefined,
                totalMembers: nextMembers,
                isCommunity: Number(info.type) === 2,
                lastSyncedAt: now,
              },
            });

            await prisma.zaloAccountGroup.update({
              where: { id: row.id },
              data: {
                role,
                messagePermission: permission,
                notificationStatus: notif,
                membershipStatus: 'active',
                leftAt: null,
                lastSyncedAt: now,
              },
            });

            statusAfter = actionType === 'check_permission' ? permission : 'active';
            actualResult =
              actionType === 'check_permission'
                ? `Quyền nhắn tin: ${permission === 'allowed' ? 'Được phép' : permission === 'restricted' ? 'Bị khóa (chỉ QTV)' : 'Chưa xác định'}`
                : `Đã đồng bộ thông tin nhóm (${nextMembers} TV, vai trò ${role})`;
          }
        }

        await prisma.zaloGroupActionLog.create({
          data: {
            orgId,
            batchJobId: jobId,
            zaloAccountId: row.zaloAccountId,
            accountName,
            sourceGroupId: row.sourceGroupId,
            groupId: row.groupId,
            groupName,
            actionType,
            statusBefore,
            statusAfter,
            result: 'SUCCESS',
            actualResult,
            durationMs: Date.now() - startedMs,
          },
        });

        await prisma.zaloGroupBatchJob.update({
          where: { id: jobId },
          data: {
            processedCount: { increment: 1 },
            successCount: { increment: 1 },
            cursorIndex: idx + 1,
          },
        });
        break;
      } catch (err: any) {
        const burst = isInternalBurstLimitError(err);
        if (
          burst.matched &&
          attempt < maxBurstRetries &&
          (!options.skipDelays || options.retryBurstOnSkipDelays)
        ) {
          attempt += 1;
          await prisma.zaloGroupBatchJob.update({
            where: { id: jobId },
            data: {
              lastError: `Đang chờ hết chu kỳ giới hạn SDK (${Math.ceil(burst.waitMs / 1000)}s) rồi tự động chạy tiếp...`,
            },
          });
          const keepGoing = await interruptibleSleep(jobId, options.skipDelays ? 10 : burst.waitMs);
          if (!keepGoing) {
            return prisma.zaloGroupBatchJob.findUnique({ where: { id: jobId } });
          }
          await prisma.zaloGroupBatchJob.update({
            where: { id: jobId },
            data: { lastError: null },
          });
          continue;
        }

        const safeMsg = sanitizeErrorText(err);
        const errCode = String(err?.code || err?.statusCode || 'ZALO_GROUP_ERROR').slice(0, 64);
        const shouldHalt = isRateLimitOrVerificationError(err);
        const haltMessage = isDailySdkLimitError(err)
          ? `Tự động tạm dừng: ${safeMsg} (có thể tăng giới hạn 'Quản trị nhóm' trong Quản lý tài khoản Zalo → Giới hạn SDK)`
          : `Tự động tạm dừng do giới hạn/xác minh Zalo: ${safeMsg}`;

        await prisma.zaloGroupActionLog.create({
          data: {
            orgId,
            batchJobId: jobId,
            zaloAccountId: row.zaloAccountId,
            accountName,
            sourceGroupId: row.sourceGroupId,
            groupId: row.groupId,
            groupName,
            actionType,
            statusBefore,
            statusAfter: statusBefore,
            result: 'FAILED',
            actualResult: safeMsg,
            errorCode: errCode,
            errorMessage: safeMsg,
            durationMs: Date.now() - startedMs,
          },
        });

        await prisma.zaloGroupBatchJob.update({
          where: { id: jobId },
          data: {
            processedCount: { increment: 1 },
            failedCount: { increment: 1 },
            cursorIndex: idx + 1,
            ...(shouldHalt
              ? {
                  state: 'paused',
                  pausedAt: new Date(),
                  lastError: haltMessage,
                }
              : { lastError: safeMsg }),
          },
        });

        if (shouldHalt) {
          return prisma.zaloGroupBatchJob.findUnique({ where: { id: jobId } });
        }
        break;
      }
    }

    if (!options.skipDelays && idx + 1 < targetIds.length) {
      const nextRow = rowById.get(targetIds[idx + 1]);
      let delayMs = 700;
      if (nextRow && nextRow.zaloAccountId === row.zaloAccountId) {
        const eff = await getEffectiveLimit(row.zaloAccountId, getBatchOpCategory(actionType));
        delayMs = Math.max(700, Math.ceil(eff.burstWindowMs / Math.max(1, eff.burst)) + 300);
      }
      const keepGoing = await interruptibleSleep(jobId, delayMs);
      if (!keepGoing) {
        return prisma.zaloGroupBatchJob.findUnique({ where: { id: jobId } });
      }
    }
  }

  return prisma.zaloGroupBatchJob.update({
    where: { id: jobId },
    data: {
      state: 'completed',
      finishedAt: new Date(),
    },
  });
}
