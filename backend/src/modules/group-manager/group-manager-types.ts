// SPDX-License-Identifier: AGPL-3.0-or-later
import { createHash } from 'node:crypto';
import { zaloOps } from '../../shared/zalo-operations.js';
import type { SavedFileAttachment, SavedImageAttachment } from '../../shared/storage/saved-image-attachments.js';

export type GroupRole = 'owner' | 'deputy' | 'member' | 'unknown';
export type MessagePermission = 'allowed' | 'restricted' | 'unknown';
export type NotificationStatus = 'enabled' | 'muted' | 'unknown';
export type MembershipStatus = 'active' | 'left' | 'removed' | 'unknown';
export type NotifyConsent = 'consented' | 'not_consented' | 'opt_out';

export interface GroupInfoSnapshot {
  groupId: string;
  name?: string;
  desc?: string;
  avt?: string;
  fullAvt?: string;
  type?: number;
  creatorId?: string;
  adminIds?: string[];
  totalMember?: number;
  memberCount?: number;
  memVerList?: string[];
  setting?: Record<string, unknown> & { lockSendMsg?: number };
}

export interface MuteResponseSnapshot {
  groupChatEntries?: Array<{ id?: string; duration?: number; muteMode?: number }>;
  chatEntries?: Array<{ id?: string; duration?: number; muteMode?: number }>;
}

export interface DispatchResult {
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
  detail?: string;
}

export interface GroupManagerAdapter {
  getAllGroups: (accountId: string) => Promise<{
    gridVerMap?: Record<string, unknown>;
    gridInfoMap?: Record<string, GroupInfoSnapshot>;
  }>;
  getGroupInfo: (accountId: string, groupIds: string | string[]) => Promise<{
    gridInfoMap?: Record<string, GroupInfoSnapshot>;
    removedsGroup?: string[];
  }>;
  getMute: (accountId: string) => Promise<MuteResponseSnapshot>;
  setMute: (accountId: string, groupId: string, muted: boolean) => Promise<unknown>;
  leaveGroup: (accountId: string, groupId: string) => Promise<unknown>;
  sendMessage: (accountId: string, groupId: string, message: string) => Promise<DispatchResult>;
  sendImage: (accountId: string, groupId: string, imagePaths: string[], caption: string) => Promise<DispatchResult>;
  sendFile: (accountId: string, groupId: string, filePaths: string[], caption: string) => Promise<DispatchResult>;
}

export const defaultGroupManagerAdapter: GroupManagerAdapter = {
  async getAllGroups(accountId) {
    return (await zaloOps.getAllGroups(accountId)) as any;
  },
  async getGroupInfo(accountId, groupIds) {
    return (await zaloOps.getGroupInfo(accountId, groupIds)) as any;
  },
  async getMute(accountId) {
    return (await zaloOps.getMute(accountId)) as any;
  },
  async setMute(accountId, groupId, muted) {
    // action 1 = mute (-1 = vĩnh viễn), action 3 = unmute
    return zaloOps.setMute(accountId, groupId, 1, muted ? 1 : 3, -1);
  },
  async leaveGroup(accountId, groupId) {
    return zaloOps.leaveGroup(accountId, groupId);
  },
  async sendMessage(accountId, groupId, message) {
    const res = await zaloOps.sendMessage(accountId, groupId, 1, { msg: message }, null);
    if (!res) return { ok: false, errorCode: 'NO_CONFIRMATION', errorMessage: 'Zalo API không trả về xác nhận gửi tin' };
    return { ok: true, detail: 'Đã gửi tin nhắn nhóm thành công' };
  },
  async sendImage(accountId, groupId, imagePaths, caption) {
    const res = await zaloOps.sendImage(accountId, groupId, 1, imagePaths, null, caption);
    if (!res) return { ok: false, errorCode: 'NO_CONFIRMATION', errorMessage: 'Zalo API không trả về xác nhận gửi ảnh' };
    return { ok: true, detail: `Đã gửi ${imagePaths.length} ảnh vào nhóm thành công` };
  },
  async sendFile(accountId, groupId, filePaths, caption) {
    const res = await zaloOps.sendFile(accountId, groupId, 1, filePaths, null, caption);
    if (!res) return { ok: false, errorCode: 'NO_CONFIRMATION', errorMessage: 'Zalo API không trả về xác nhận gửi tệp' };
    return { ok: true, detail: `Đã gửi ${filePaths.length} tệp vào nhóm thành công` };
  },
};

export function deriveGroupRole(accountUid?: string | null, info?: GroupInfoSnapshot | null): GroupRole {
  const uid = String(accountUid ?? '').trim();
  if (!uid || !info) return 'unknown';
  if (info.creatorId && String(info.creatorId) === uid) return 'owner';
  const adminIds = Array.isArray(info.adminIds) ? info.adminIds.map(String) : [];
  if (adminIds.includes(uid)) return 'deputy';
  return 'member';
}

/**
 * Xác định quyền nhắn tin hoàn toàn từ metadata Zalo `setting.lockSendMsg` + vai trò,
 * TUYỆT ĐỐI không gửi tin thử vào nhóm.
 */
export function deriveMessagePermission(role: GroupRole, info?: GroupInfoSnapshot | null): MessagePermission {
  const lockSendMsg = info?.setting?.lockSendMsg;
  if (lockSendMsg === undefined || lockSendMsg === null) return 'unknown';
  if (Number(lockSendMsg) === 0) return 'allowed';
  if (Number(lockSendMsg) === 1) {
    if (role === 'owner' || role === 'deputy') return 'allowed';
    if (role === 'member') return 'restricted';
    return 'unknown';
  }
  return 'unknown';
}

export function deriveNotificationStatus(
  groupId: string,
  muteResponse?: MuteResponseSnapshot | null,
): NotificationStatus {
  if (!muteResponse || !Array.isArray(muteResponse.groupChatEntries)) return 'unknown';
  const hit = muteResponse.groupChatEntries.some((entry) => String(entry?.id ?? '') === groupId);
  return hit ? 'muted' : 'enabled';
}

export function rolePriority(role: string): number {
  if (role === 'owner') return 0;
  if (role === 'deputy') return 1;
  if (role === 'member') return 2;
  return 3;
}

export function computeAnnouncementHash(
  message: string,
  images: SavedImageAttachment[] = [],
  files: SavedFileAttachment[] = [],
): string {
  const payload = JSON.stringify({
    message: String(message ?? '').trim(),
    images: images.map((i) => i.assetId || i.path || i.name).sort(),
    files: files.map((f) => f.assetId || f.path || f.name).sort(),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function isRateLimitOrVerificationError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '').toLowerCase();
  const code = String((err as any)?.code ?? (err as any)?.statusCode ?? '');
  if (['221', '429', '403', '401', '2020', '2027', 'RATE_LIMITED'].includes(code)) return true;
  return (
    msg.includes('vượt quá') ||
    msg.includes('rate limit') ||
    msg.includes('too many request') ||
    msg.includes('quá nhiều') ||
    msg.includes('quá nhanh') ||
    msg.includes('đã đạt giới hạn') ||
    msg.includes('captcha') ||
    msg.includes('xác minh') ||
    msg.includes('verify') ||
    msg.includes('checkpoint')
  );
}

export function isInternalBurstLimitError(err: unknown): { matched: boolean; waitMs: number } {
  const msg = String((err as any)?.message ?? err ?? '');
  const match = /quá nhanh\s*\(>\s*\d+\s+\w+\s*\/\s*(\d+)s\)/i.exec(msg);
  if (!match) return { matched: false, waitMs: 0 };
  const windowSec = Number(match[1]) || 60;
  return { matched: true, waitMs: Math.min(Math.max(5_000, windowSec * 1000 + 1500), 65_000) };
}

export function isDailySdkLimitError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '');
  return /đã đạt giới hạn\s+\d+\s+\w+\/ngày/i.test(msg);
}
