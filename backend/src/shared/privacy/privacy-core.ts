// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Nguyễn Tiến Lộc
/**
 * privacy-core.ts — Core privacy types, message redaction, and active-session check.
 *
 * Placed in `shared/privacy/` so `shared/realtime/emit-chat.ts` never imports
 * from `modules/privacy/` (eliminating the shared <-> modules circular dependency).
 */
import { prisma } from '../database/prisma-client.js';

export const BLUR_TOKEN = '▒'.repeat(8);
export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;

export interface PrivacyContext {
  /** Current user (viewer) — null = anonymous (shouldn't happen post-auth) */
  viewerUserId: string | null;
  /** Org của viewer — REQUIRED cho cross-tenant safety (codex review P2 #5) */
  orgId: string | null;
  /** True nếu viewer đã unlock PIN/OTP trong session hiện tại */
  privacyUnlocked: boolean;
}

/**
 * Decide: viewer có quyền xem content của 1 conv không?
 * - Sub-nick conv → always show.
 * - Main-nick conv → only owner + unlocked.
 */
export function canSeeConversationContent(
  conv: { zaloAccount: { privacyMode: string; ownerUserId: string } },
  ctx: PrivacyContext,
): boolean {
  if (conv.zaloAccount.privacyMode !== 'main') return true;
  const isOwner = conv.zaloAccount.ownerUserId === ctx.viewerUserId;
  return isOwner && ctx.privacyUnlocked;
}

/**
 * Redact 1 message — allowlist response, không spread.
 * Mọi field content-bearing đều replace bằng blur. Field metadata giữ.
 */
export function redactMessage(
  msg: any,
  conv: { zaloAccount: { privacyMode: string; ownerUserId: string } },
  ctx: PrivacyContext,
): any {
  if (canSeeConversationContent(conv, ctx)) return msg;
  return {
    id: msg.id,
    conversationId: msg.conversationId,
    senderType: msg.senderType,
    sentAt: msg.sentAt,
    isDeleted: msg.isDeleted ?? false,
    deletedAt: msg.deletedAt ?? null,
    zaloMsgId: msg.zaloMsgId ?? null,
    zaloMsgIdNum: msg.zaloMsgIdNum?.toString?.() ?? null,
    editedAt: msg.editedAt ?? null,
    reactions: msg.reactions ?? [],
    albumKey: msg.albumKey ?? null,
    albumIndex: msg.albumIndex ?? null,
    albumTotal: msg.albumTotal ?? null,
    content: BLUR_TOKEN,
    originalContent: msg.originalContent ? BLUR_TOKEN : null,
    contentType: 'text',
    attachments: [],
    quote: null,
    senderUid: null,
    senderName: null,
    redacted: true,
  };
}

/**
 * hasActivePrivacySession — user có phiên mở khóa Riêng tư đang hiệu lực không?
 * Cache ngắn 5s theo userId để không query DB mỗi tin nhắn đến (hot path).
 */
const activeSessionCache = new Map<string, { value: boolean; at: number }>();
const ACTIVE_SESSION_CACHE_MS = 5 * 1000;

export async function hasActivePrivacySession(userId: string): Promise<boolean> {
  const now = Date.now();
  const cached = activeSessionCache.get(userId);
  if (cached && now - cached.at < ACTIVE_SESSION_CACHE_MS) return cached.value;

  const session = await prisma.userPrivacySession.findFirst({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { lastActivityAt: true },
  });
  let active = false;
  if (session) {
    active = now - session.lastActivityAt.getTime() <= IDLE_TIMEOUT_MS;
  }
  activeSessionCache.set(userId, { value: active, at: now });
  return active;
}
